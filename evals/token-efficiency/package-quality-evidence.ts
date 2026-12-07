import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { packageQualityEvidence, type QualityEvidenceCase, type QualityEvidenceRow } from './quality-evidence.ts';

const utf8 = new TextDecoder('utf8', { fatal: true, ignoreBOM: true });
const artifactByteLimit = 262_144;

const hashJson = (content: unknown) => createHash('sha256').update(JSON.stringify(content)).digest('hex');

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function validArtifactPath(path: string): boolean {
  return Boolean(path)
    && path.length <= 240
    && !path.includes(String.fromCharCode(92))
    && !path.startsWith('/')
    && path.split('/').every(part => Boolean(part) && part !== '.' && part !== '..');
}

function workspaceFor(root: string, slot: { id: string; arm: 'baseline' | 'candidate' }, harness: string): string {
  if (harness === 'gen-v1-production-host') return join(root, 'gen-v1.fixtures', slot.arm, slot.id);
  if (harness === 'pi-standalone-sdk') return join(root, 'pi-control.hosts', slot.id, 'workspace');
  throw new Error(`Unsupported harness workspace layout for ${slot.arm}: ${harness}`);
}

function secureOwnerOnly(path: string, directory: boolean): void {
  if (process.platform === 'win32') {
    const identityOutput = execFileSync('whoami', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' });
    const sid = /S-1-\d(?:-\d+)+/.exec(identityOutput)?.[0];
    if (!sid) throw new Error('Unable to determine the Windows owner SID for secure evidence output');
    const script = `
$ErrorActionPreference = 'Stop'
$path = [System.IO.Path]::GetFullPath($env:GEN_V1_ACL_PATH)
$isDirectory = [System.IO.Directory]::Exists($path)
$info = if ($isDirectory) { [System.IO.DirectoryInfo]::new($path) } else { [System.IO.FileInfo]::new($path) }
$acl = $info.GetAccessControl()
foreach ($existing in @($acl.Access)) { [void]$acl.RemoveAccessRule($existing) }
$acl.SetAccessRuleProtection($true, $false)
$identity = New-Object System.Security.Principal.SecurityIdentifier($env:GEN_V1_ACL_SID)
$inheritance = if ($env:GEN_V1_ACL_DIRECTORY -eq '1') { 'ContainerInherit,ObjectInherit' } else { 'None' }
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($identity, 'FullControl', $inheritance, 'None', 'Allow')
[void]$acl.SetAccessRule($rule)
$info.SetAccessControl($acl)
`;
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      env: { ...process.env, GEN_V1_ACL_PATH: path, GEN_V1_ACL_SID: sid, GEN_V1_ACL_DIRECTORY: directory ? '1' : '0' },
      stdio: 'pipe',
    });
    return;
  }
  chmodSync(path, directory ? 0o700 : 0o600);
}

export function collectArtifactFiles(
  root: string,
  slots: readonly { id: string; arm: 'baseline' | 'candidate' }[],
  rows: readonly QualityEvidenceRow[],
  armHarnesses: Readonly<Record<'baseline' | 'candidate', string>>,
) {
  const rowsBySlot = new Map(rows.map(row => [row.slotId, row]));
  const artifactFiles: Record<string, Record<string, string | null>> = {};
  for (const slot of slots) {
    const row = rowsBySlot.get(slot.id);
    const capture = row?.evidence?.captures.find(item => item.channel === 'filesystem' && item.key === 'changedPaths');
    if (!capture) continue;
    if (!Array.isArray(capture.value) || capture.value.some(path => typeof path !== 'string' || !validArtifactPath(path))) {
      throw new Error(`Invalid changedPaths capture for ${slot.id}`);
    }
    const workspace = workspaceFor(root, slot, armHarnesses[slot.arm]);
    if (!existsSync(workspace) || !statSync(workspace).isDirectory()) {
      throw new Error(`Missing archived workspace for ${slot.id}`);
    }
    const realWorkspace = realpathSync(workspace);
    const files: Record<string, string | null> = {};
    for (const path of capture.value as string[]) {
      const fullPath = join(workspace, ...path.split('/'));
      if (!existsSync(fullPath)) throw new Error(`Incomplete archived artifact evidence for ${slot.id}: ${path}`);
      const realFile = realpathSync(fullPath);
      const containment = relative(realWorkspace, realFile);
      if (containment === '..' || containment.startsWith(`..${sep}`) || isAbsolute(containment)) {
        throw new Error(`Changed artifact escapes the archived workspace for ${slot.id}: ${path}`);
      }
      const stat = lstatSync(fullPath);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Changed artifact is not an ordinary file for ${slot.id}: ${path}`);
      if (stat.size > artifactByteLimit) throw new Error(`Changed artifact exceeds the offline packaging byte bound for ${slot.id}: ${path}`);
      try {
        files[path] = utf8.decode(readFileSync(fullPath));
      } catch {
        throw new Error(`Changed artifact is not valid UTF-8 text for ${slot.id}: ${path}`);
      }
    }
    artifactFiles[slot.id] = files;
  }
  return artifactFiles;
}

export interface OfflineQualityPackagingOptions {
  root: string;
  outDir: string;
  largerTaskCategories: readonly string[];
  blindingKey?: string;
}

export function packageOfflineQualityEvidence(options: OfflineQualityPackagingOptions) {
  if (!options.largerTaskCategories.length) throw new Error('At least one larger-task category must be declared explicitly');
  const root = resolve(options.root);
  const outDir = resolve(options.outDir);
  if (existsSync(outDir)) throw new Error(`Output directory already exists: ${outDir}`);
  const manifest = readJson(join(root, 'manifest', 'manifest.json')) as {
    digest: string;
    casesDigest: string;
    fixturesDigest: string;
    codingInputsDigest: string;
    slots: Parameters<typeof packageQualityEvidence>[0]['slots'];
    options: { config: { arms: { baseline: { commit: string; harness?: unknown }; candidate: { commit: string; harness?: unknown } } } };
  };
  const { digest: manifestDigest, ...manifestBody } = manifest;
  if (hashJson(manifestBody) !== manifestDigest) throw new Error('Frozen manifest self-digest mismatch');
  const frozenCasesFile = readJson(join(root, 'manifest', 'cases.json')) as {
    cases: Array<Omit<QualityEvidenceCase, 'fixtures'>>;
    codingVerifierInputs: unknown;
  };
  const frozenFixtures = readJson(join(root, 'manifest', 'fixtures.json')) as Array<{ id: string; files: Record<string, string> }>;
  if (hashJson(frozenCasesFile.cases) !== manifest.casesDigest
    || hashJson(frozenCasesFile.codingVerifierInputs) !== manifest.codingInputsDigest
    || hashJson(frozenFixtures) !== manifest.fixturesDigest) {
    throw new Error('Frozen manifest sidecars do not match their recorded digests');
  }
  const frozenCases = frozenCasesFile.cases;
  const fixtureFilesByCase = new Map(frozenFixtures.map(row => [row.id, row.files]));
  const cases = frozenCases.map(row => ({ ...row, fixtures: fixtureFilesByCase.get(row.id) })) as QualityEvidenceCase[];
  if (cases.some(row => !row.fixtures)) throw new Error('Missing frozen fixture entry');
  const availableCategories = new Set(cases.map(row => row.category));
  const unknownCategories = options.largerTaskCategories.filter((category, index) =>
    !availableCategories.has(category) || options.largerTaskCategories.indexOf(category) !== index);
  if (unknownCategories.length) throw new Error(`Unknown or duplicate larger-task categories: ${unknownCategories.join(', ')}`);
  const combined = readJson(join(root, 'pi-control', 'combined-rows.json')) as { manifestDigest: string; rows: QualityEvidenceRow[] };
  if (combined.manifestDigest !== manifest.digest) throw new Error('Combined rows do not match the frozen manifest digest');
  const armHarnesses = {
    baseline: manifest.options.config.arms.baseline.harness,
    candidate: manifest.options.config.arms.candidate.harness,
  };
  if (typeof armHarnesses.baseline !== 'string' || typeof armHarnesses.candidate !== 'string') {
    throw new TypeError('Frozen manifest does not declare both arm harness identities');
  }
  const artifactFiles = collectArtifactFiles(root, manifest.slots, combined.rows, armHarnesses as Record<'baseline' | 'candidate', string>);
  const blindingKey = options.blindingKey ?? randomBytes(32).toString('hex');
  const packaged = packageQualityEvidence({
    cases,
    slots: manifest.slots,
    rows: combined.rows,
    artifactFiles,
    manifestDigest: manifest.digest,
    rowsManifestDigest: combined.manifestDigest,
    armCommits: {
      baseline: manifest.options.config.arms.baseline.commit,
      candidate: manifest.options.config.arms.candidate.commit,
    },
    blindingKey,
    largerTaskCategories: options.largerTaskCategories,
    taskRetries: 0,
  });

  mkdirSync(dirname(outDir), { recursive: true });
  mkdirSync(outDir, { mode: 0o700 });
  try {
    secureOwnerOnly(outDir, true);
    const outputs = [
      ['blinding-key.secret', blindingKey],
      ['pregrader-batch.json', `${JSON.stringify(packaged.batch, null, 2)}\n`],
      ['blind-packages.json', `${JSON.stringify(packaged.blindPackages, null, 2)}\n`],
      ['packaging-report.json', `${JSON.stringify({ summary: packaged.summary, redactions: packaged.redactions }, null, 2)}\n`],
    ] as const;
    for (const [name, content] of outputs) {
      const path = join(outDir, name);
      writeFileSync(path, content, { mode: 0o600 });
    }
  } catch (error) {
    rmSync(outDir, { recursive: true, force: true });
    throw error;
  }
  return {
    outDir,
    summary: packaged.summary,
    packages: Object.keys(packaged.blindPackages).length,
    cases: packaged.batch.cases.length,
    executions: packaged.batch.executions.length,
  };
}

function argumentValue(args: readonly string[], name: string): string | null {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] ?? null : null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const root = argumentValue(args, '--root');
  const outDir = argumentValue(args, '--out');
  const larger = argumentValue(args, '--larger-task-categories');
  if (!root || !outDir || !larger) {
    throw new Error('Usage: tsx evals/token-efficiency/package-quality-evidence.ts --root LIVE_ROOT --out NEW_DIR --larger-task-categories multi-turn,repository,coding,long-running');
  }
  const result = packageOfflineQualityEvidence({ root, outDir, largerTaskCategories: larger.split(',').map(value => value.trim()).filter(Boolean) });
  console.log(JSON.stringify(result));
}
