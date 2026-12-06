// M01 baseline runner: executes declared commands as recorded CommandEvidence.
// Reuses the repository's Windows-capable launcher (packages/capabilities/process.ts):
// argv arrays, explicit cwd, inherited-environment allowlist, bounded output and
// a hard deadline, with owned process-tree kill on timeout/cancel. It never
// invokes a .cmd shim with shell:false — package-manager calls go through the
// real corepack executable (or a resolved JS entry under process.execPath).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HarnessError } from '../packages/contracts/index.ts';
import { runProcess } from '../packages/capabilities/process.ts';
import { createSecretRedactor, MIN_TRACKED_SECRET_LENGTH } from '../packages/core/secret-references.ts';
import type { BenchmarkRecord, CommandEvidence, CommandStatus, CommandTermination, ExpectedNegative, EvidenceIssue, SourceLockV3 } from '../packages/contracts/implementation-evidence.ts';
import { commandEvidenceSchema, sourceLockV3Schema, validateCommandEvidence } from '../packages/contracts/implementation-evidence.ts';

const OUTPUT_LIMIT = 256 * 1024;
export const COMMAND_EVIDENCE_FINAL_LOG_BYTES = 544 * 1024;
export const COMMAND_EVIDENCE_EXACT_METADATA_BYTES = 16 * 1024;
export const COMMAND_EVIDENCE_SPAWN_DIAGNOSTIC_BYTES = 8 * 1024;
export const COMMAND_EVIDENCE_ASSERTED_FAILURE_BYTES = 1024;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const EXACT_IDENTITY_DENIED = 'Evidence admission denied: exact command identity cannot be represented safely.';
const UNSUPPORTED_SENSITIVE_VALUE = 'Evidence admission denied: sensitive value is outside supported redaction scope.';
const FINAL_TRUNCATION_MARKER = '\n[evidence truncated to final byte budget]\n';
const DIAGNOSTIC_TRUNCATION_MARKER = '\n[diagnostic truncated to metadata budget]\n';
const ASSERTED_FAILURE_TRUNCATION_MARKER = '\n[assertion truncated to metadata budget]\n';
const EXPECTED_NEGATIVE_DENIED = 'Evidence admission denied: expected-negative assertion cannot be represented safely.';
const COMMAND_EVIDENCE_SECRET_FIELDS = Object.freeze([
  'api_key', 'apikey', 'api-key', 'access_token', 'access-token', 'auth_token', 'auth-token',
  'token', 'secret', 'password', 'passwd', 'private_key', 'private-key', 'authorization',
  'client_secret', 'client-secret', 'refresh_token', 'refresh-token', 'bearer_token', 'bearer-token',
  'apiKey', 'accessToken', 'authToken', 'privateKey', 'clientSecret', 'refreshToken', 'bearerToken',
]);
const SECRET_ENVIRONMENT_NAME = /(?:^|_)(?:api[-_]?key|token|secret|password|passwd|access[-_]?key|private[-_]?key|auth[-_]?token|client[-_]?secret|refresh[-_]?token|credential|authorization)(?:_|$)/i;
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const root = fileURLToPath(new URL('../', import.meta.url));

export interface ResolvedExecutable { file: string; identity: string }
// Spawn requires a real executable image: on Windows the package-manager shim
// is pnpm.cmd, which CreateProcess cannot run without a shell. Resolve the
// corepack PE executable instead; it dispatches to the declared pnpm version.
export function resolveExecutable(name: string): ResolvedExecutable {
  if (/\.(cmd|bat|ps1)$/i.test(name)) throw new HarnessError('UNSAFE_EXECUTABLE', `Refusing to spawn a shell shim without a shell: ${name}`);
  if (name.includes('/') || name.includes('\\') || isAbsolute(name)) {
    const target = resolve(name);
    const targetStat = statSync(target, { throwIfNoEntry: false });
    if (!targetStat) throw new HarnessError('SPAWN_ERROR', `Executable is missing: ${target}`);
    if (!targetStat.isFile()) throw new HarnessError('SPAWN_ERROR', `Executable path is not a file: ${target}`);
    return { file: target, identity: realpathSync(target) };
  }
  for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter(Boolean)) {
    for (const candidate of [name, `${name}.exe`, `${name}.com`]) {
      const target = join(dir, candidate);
      if (!existsSync(target) || !statSync(target).isFile()) continue;
      if (process.platform !== 'win32') {
        try { accessSync(target, constants.X_OK); }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'EACCES' || code === 'ENOENT' || code === 'ENOTDIR') continue;
          throw error;
        }
      }
      return { file: target, identity: realpathSync(target) };
    }
  }
  throw new HarnessError('SPAWN_ERROR', `Executable is not on PATH: ${name}`);
}

export interface PackageManagerResolution { file: string; prefix: string[]; declaredVersion: string | null }
interface InstalledPnpm { resolution: PackageManagerResolution; matchesDeclared: boolean }
// Resolve an installed pnpm (npm's symlink or the JavaScript entry beside its
// Windows shim) and read the version from its own package metadata. A shim is
// never returned: `shell:false` cannot run a .cmd file, and corepack shims
// resolve to corepack's dispatcher, which is handled separately.
function installedPnpm(declared: string | null): InstalledPnpm | null {
  // A corepack shim is not an installed copy: it is the dispatcher, which the
  // caller falls back to only after this search fails to produce a match.
  const shimmed = (path: string) => path.split(/[\\/]/).includes('corepack');
  let fallback: InstalledPnpm | null = null;
  const pnpmHome = process.env.PNPM_HOME;
  // pnpm/action-setup supplies PNPM_HOME even when its .CMD shim is absent
  // from PATH, but PATH order still governs: a deliberately shadowed install
  // must win. PNPM_HOME is a fallback search location only, after PATH.
  const directories = [
    ...(process.env.PATH ?? process.env.Path ?? '').split(delimiter),
    ...(pnpmHome ? [pnpmHome, join(pnpmHome, 'bin')] : []),
  ].filter(Boolean);
  for (const directory of new Set(directories)) {
    for (const name of ['pnpm', 'pnpm.exe', 'pnpm.cmd', 'pnpm.CMD']) {
      const target = join(directory, name);
      if (!existsSync(target) || !statSync(target).isFile()) continue;
      const actual = realpathSync(target);
      if (/\.exe$/i.test(actual)) {
        if (!shimmed(actual)) fallback ??= { resolution: { file: actual, prefix: [], declaredVersion: declared }, matchesDeclared: false };
        continue;
      }
      for (const entry of [actual, join(dirname(actual), 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'), join(dirname(actual), '..', 'pnpm', 'bin', 'pnpm.cjs')]) {
        if (!/\.[cm]?js$/i.test(entry) || !existsSync(entry) || !statSync(entry).isFile() || shimmed(entry)) continue;
        let version: string | null = null;
        for (const metadataPath of [join(dirname(entry), 'package.json'), join(dirname(entry), '..', 'package.json')]) {
          if (!existsSync(metadataPath)) continue;
          try {
            const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
            if (metadata?.name === 'pnpm' && typeof metadata.version === 'string') { version = metadata.version; break; }
          } catch { /* Unreadable metadata is not a version claim. */ }
        }
        const resolution = { file: process.execPath, prefix: [realpathSync(entry)], declaredVersion: declared };
        // A later PATH entry may still carry the declared version.
        if (version !== null && version === declared) return { resolution, matchesDeclared: true };
        fallback ??= { resolution, matchesDeclared: false };
      }
      // Standalone Unix installers ship a runnable pnpm with no extension.
      if (process.platform !== 'win32' && name === 'pnpm' && !shimmed(actual)) {
        try {
          accessSync(actual, constants.X_OK);
          fallback ??= { resolution: { file: actual, prefix: [], declaredVersion: declared }, matchesDeclared: false };
        } catch { /* Ignore an extensionless candidate that cannot be executed. */ }
      }
    }
  }
  return fallback;
}
export function resolvePackageManager(repoRoot: string): PackageManagerResolution {
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  const declared = typeof pkg.packageManager === 'string' ? pkg.packageManager.split('@').at(-1)! : null;
  // An installed copy that names the declared version answers `--version`
  // offline. Corepack may sit beside node and still be unable to fetch that
  // version with COREPACK_ENABLE_NETWORK=0, so it never outranks this match.
  const installed = installedPnpm(declared);
  if (installed?.matchesDeclared) return installed.resolution;
  // `corepack enable` lays down POSIX/.cmd shims, not a PE image, so the real
  // entry on Windows is node.exe plus corepack's per-manager dispatcher.
  const dispatcher = join(dirname(process.execPath), 'node_modules', 'corepack', 'dist', 'pnpm.js');
  if (existsSync(dispatcher)) return { file: process.execPath, prefix: [dispatcher], declaredVersion: declared };
  try {
    const corepack = resolveExecutable('corepack');
    return { file: corepack.file, prefix: ['pnpm'], declaredVersion: declared };
  } catch (error) {
    if (!(error instanceof HarnessError) || error.code !== 'SPAWN_ERROR') throw error;
  }
  // Corepack is optional when the declared pnpm is already installed; a
  // different installed version is still preferred over refusing to run, so
  // the caller reports the observed mismatch instead of a missing toolchain.
  if (installed) return installed.resolution;
  throw new HarnessError('SPAWN_ERROR', 'Corepack or an installed pnpm executable/JavaScript entry is required.');
}

export interface RecordedObservation {
  argv: string[]; cwdIdentity: string; executableIdentity: string;
  startedAt: string; endedAt: string; exitCode: number | null;
  termination: CommandTermination; stdout: string; stderr: string;
  truncated: boolean; pid?: number; spawnError?: string;
}
export interface RunRecordedOptions {
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  environment?: NodeJS.ProcessEnv;
  outputLimit?: number;
  sensitiveValues?: readonly string[];
}
export interface WriteCommandEvidenceOptions {
  sensitiveValues?: readonly string[];
}

const observationSensitiveValues = new WeakMap<RecordedObservation, readonly string[]>();
function secretEnvironmentValues(environment: NodeJS.ProcessEnv | undefined): string[] {
  if (!environment) return [];
  return Object.entries(environment).flatMap(([name, value]) =>
    typeof value === 'string' && value !== '' && SECRET_ENVIRONMENT_NAME.test(name) ? [value] : []);
}
function sensitiveValues(environment: NodeJS.ProcessEnv | undefined, explicit: readonly string[] = []): readonly string[] {
  return Object.freeze([...new Set([...explicit.filter(value => value !== ''), ...secretEnvironmentValues(environment)])]);
}
function unsupportedSensitiveValue(value: string): boolean {
  return value.length < MIN_TRACKED_SECRET_LENGTH || value.includes('\0') || Buffer.byteLength(value, 'utf8') > 8192;
}

export async function runRecordedCommand(file: string, args: string[], options: RunRecordedOptions): Promise<RecordedObservation> {
  const startedAt = new Date().toISOString();
  const finish = (partial: Omit<RecordedObservation, 'argv' | 'startedAt' | 'endedAt'>): RecordedObservation =>
    ({ argv: [file, ...args], startedAt, endedAt: new Date().toISOString(), ...partial });
  const admittedValues = sensitiveValues(options.environment, options.sensitiveValues);
  const finishObserved = (partial: Omit<RecordedObservation, 'argv' | 'startedAt' | 'endedAt'>): RecordedObservation => {
    const value = finish(partial);
    // Preserve unsupported registrations through publication. Filtering them
    // here would make writeCommandEvidence treat the observation as safe and
    // republish exact metadata that preflight correctly refused to execute.
    if (admittedValues.length) observationSensitiveValues.set(value, admittedValues);
    return value;
  };
  let resolved: ResolvedExecutable, cwdIdentity: string;
  try { resolved = resolveExecutable(file); } catch (error) {
    return finishObserved({ cwdIdentity: options.cwd, executableIdentity: file, exitCode: null, termination: 'SPAWN_ERROR', stdout: '', stderr: '', truncated: false, spawnError: error instanceof Error ? error.message : String(error) });
  }
  try { cwdIdentity = realpathSync(resolve(options.cwd)); } catch (error) {
    return finishObserved({ cwdIdentity: options.cwd, executableIdentity: resolved.identity, exitCode: null, termination: 'SPAWN_ERROR', stdout: '', stderr: '', truncated: false, spawnError: `Invalid working directory: ${error instanceof Error ? error.message : String(error)}` });
  }
  if (!statSync(cwdIdentity).isDirectory())
    return finishObserved({ cwdIdentity, executableIdentity: resolved.identity, exitCode: null, termination: 'SPAWN_ERROR', stdout: '', stderr: '', truncated: false, spawnError: 'Working directory is not a directory' });
  if (admittedValues.some(unsupportedSensitiveValue))
    return finishObserved({ cwdIdentity, executableIdentity: resolved.identity, exitCode: null, termination: 'SPAWN_ERROR', stdout: '', stderr: '', truncated: false, spawnError: UNSUPPORTED_SENSITIVE_VALUE });
  const admissionRedactor = createSecretRedactor(admittedValues.filter(secret => !unsupportedSensitiveValue(secret)), { fields: COMMAND_EVIDENCE_SECRET_FIELDS, structuredText: true });
  const exactIdentity = [file, ...args, cwdIdentity, resolved.identity];
  const exactMetadataBytes = Buffer.byteLength(JSON.stringify([file, ...args]), 'utf8') + Buffer.byteLength(cwdIdentity, 'utf8') + Buffer.byteLength(resolved.identity, 'utf8');
  if (exactIdentity.some(value => admissionRedactor.redact(value).redactions !== 0) || exactMetadataBytes > COMMAND_EVIDENCE_EXACT_METADATA_BYTES)
    return finishObserved({ cwdIdentity, executableIdentity: resolved.identity, exitCode: null, termination: 'SPAWN_ERROR', stdout: '', stderr: '', truncated: false, spawnError: EXACT_IDENTITY_DENIED });
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) controller.abort();
  try {
    const toolchainHome = Object.fromEntries(['COREPACK_HOME', 'PNPM_HOME']
      .flatMap(name => process.env[name] ? [[name, process.env[name]]] : []));
    const environment = options.environment?.COREPACK_ENABLE_NETWORK === '0'
      ? { ...toolchainHome, ...options.environment } : options.environment;
    const result = await runProcess(resolved.file, args, cwdIdentity, controller.signal, () => {}, options.timeoutMs ?? DEFAULT_TIMEOUT_MS, environment, options.outputLimit ?? OUTPUT_LIMIT);
    return finishObserved({ cwdIdentity, executableIdentity: resolved.identity, exitCode: result.exitCode, termination: result.cancelled ? 'CANCELLED' : result.timedOut ? 'TIMEOUT' : 'NONE', stdout: result.stdout, stderr: result.stderr, truncated: result.truncated, pid: result.pid });
  } catch (error) {
    if (error instanceof HarnessError && error.code === 'CANCELLED')
      return finishObserved({ cwdIdentity, executableIdentity: resolved.identity, exitCode: null, termination: 'CANCELLED', stdout: '', stderr: '', truncated: false, spawnError: error.message });
    return finishObserved({ cwdIdentity, executableIdentity: resolved.identity, exitCode: null, termination: 'SPAWN_ERROR', stdout: '', stderr: '', truncated: false, spawnError: error instanceof Error ? error.message : String(error) });
  } finally { options.signal?.removeEventListener('abort', onAbort); }
}

// An expected-negative fixture is PASS only when its asserted failure was
// observed (the marker in bounded output with a clean exit). A command that
// exits nonzero is FAIL, never an expected negative.
export function statusFromObservation(observation: RecordedObservation, options: { expectedNegativeMarker?: string | RegExp } = {}): CommandStatus {
  if (observation.termination !== 'NONE') return 'BLOCKED';
  if (observation.exitCode !== 0) return 'FAIL';
  const marker = options.expectedNegativeMarker;
  if (marker === undefined) return 'PASS';
  const output = `${observation.stdout}\n${observation.stderr}`;
  return (typeof marker === 'string' ? output.includes(marker) : new RegExp(marker.source, marker.flags).test(output)) ? 'EXPECTED_NEGATIVE' : 'FAIL';
}

function utf8PrefixWithin(text: string, byteBudget: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= byteBudget) return text;
  let end = byteBudget;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return new TextDecoder('utf-8').decode(bytes.subarray(0, end));
}
function capUtf8(text: string, byteBudget: number, marker: string): string {
  if (Buffer.byteLength(text, 'utf8') <= byteBudget) return text;
  const prefixBudget = Math.max(0, byteBudget - Buffer.byteLength(marker, 'utf8'));
  return utf8PrefixWithin(text, prefixBudget) + marker;
}
function evidenceRedactor(observation: RecordedObservation, explicit: readonly string[]): ReturnType<typeof createSecretRedactor> {
  const values = [...new Set([...explicit.filter(value => value !== ''), ...(observationSensitiveValues.get(observation) ?? [])])];
  if (values.some(unsupportedSensitiveValue)) throw new HarnessError('EVIDENCE_ADMISSION_DENIED', UNSUPPORTED_SENSITIVE_VALUE);
  return createSecretRedactor(values, { fields: COMMAND_EVIDENCE_SECRET_FIELDS, structuredText: true });
}
function requireExactSafeIdentity(redactor: ReturnType<typeof createSecretRedactor>, value: string): void {
  if (redactor.redact(value).redactions !== 0) throw new HarnessError('EVIDENCE_ADMISSION_DENIED', EXACT_IDENTITY_DENIED);
}

function redactPipe(redactor: ReturnType<typeof createSecretRedactor>, text: string, truncated: boolean): string {
  const redacted = redactor.redact(text).text;
  const bounded = truncated ? redactor.redactTruncatedSuffix(redacted).text : redacted;
  if (redactor.containsTracked(bounded)) throw new HarnessError('EVIDENCE_ADMISSION_DENIED', UNSUPPORTED_SENSITIVE_VALUE);
  return bounded;
}

function safeExpectedNegative(redactor: ReturnType<typeof createSecretRedactor>, observation: RecordedObservation, expectedNegative: ExpectedNegative | undefined, requireObserved: boolean): ExpectedNegative | undefined {
  if (!expectedNegative) return undefined;
  const asserted = expectedNegative.assertedFailure;
  if (requireObserved && !`${observation.stdout}\n${observation.stderr}`.includes(asserted))
    throw new HarnessError('EVIDENCE_ADMISSION_DENIED', EXPECTED_NEGATIVE_DENIED);
  const redacted = redactor.redact(asserted).text;
  if (redacted !== asserted || redactor.containsTracked(redacted))
    throw new HarnessError('EVIDENCE_ADMISSION_DENIED', EXPECTED_NEGATIVE_DENIED);
  return { ...expectedNegative, assertedFailure: capUtf8(redacted, COMMAND_EVIDENCE_ASSERTED_FAILURE_BYTES, ASSERTED_FAILURE_TRUNCATION_MARKER) };
}

export async function writeCommandEvidence(observation: RecordedObservation, outDir: string, id: string, status: CommandStatus, expectedNegative?: ExpectedNegative, options: WriteCommandEvidenceOptions = {}): Promise<CommandEvidence> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id))
    throw new HarnessError('EVIDENCE_ADMISSION_DENIED', 'Evidence admission denied: artifact identifier is unsafe.');
  const redactor = evidenceRedactor(observation, options.sensitiveValues ?? []);
  const safeNegative = safeExpectedNegative(redactor, observation, expectedNegative, status === 'EXPECTED_NEGATIVE');
  for (const value of observation.argv) requireExactSafeIdentity(redactor, value);
  requireExactSafeIdentity(redactor, observation.cwdIdentity);
  requireExactSafeIdentity(redactor, observation.executableIdentity);
  const exactMetadataBytes = Buffer.byteLength(JSON.stringify(observation.argv), 'utf8')
    + Buffer.byteLength(observation.cwdIdentity, 'utf8') + Buffer.byteLength(observation.executableIdentity, 'utf8');
  if (exactMetadataBytes > COMMAND_EVIDENCE_EXACT_METADATA_BYTES)
    throw new HarnessError('EVIDENCE_ADMISSION_DENIED', EXACT_IDENTITY_DENIED);
  const stdout = redactPipe(redactor, observation.stdout, observation.truncated);
  const stderr = redactPipe(redactor, observation.stderr, observation.truncated);
  const spawnError = observation.spawnError
    ? capUtf8(redactor.redact(observation.spawnError).text, COMMAND_EVIDENCE_SPAWN_DIAGNOSTIC_BYTES, DIAGNOSTIC_TRUNCATION_MARKER)
    : undefined;
  if (spawnError && redactor.containsTracked(spawnError)) throw new HarnessError('EVIDENCE_ADMISSION_DENIED', UNSUPPORTED_SENSITIVE_VALUE);
  const evidenceDir = resolve(outDir);
  const boundedLogRef = join(evidenceDir, `${id}.log`);
  requireExactSafeIdentity(redactor, boundedLogRef);
  const serialized = [
    `argv: ${JSON.stringify(observation.argv)}`,
    `cwd: ${observation.cwdIdentity}`,
    `executable: ${observation.executableIdentity}`,
    `status: ${status}`,
    `termination: ${observation.termination}`,
    `exitCode: ${observation.exitCode === null ? 'null' : observation.exitCode}`,
    ...(spawnError ? [`spawnError: ${spawnError}`] : []),
    ...(observation.truncated ? ['[output truncated at bound]'] : []),
    '--- stdout ---', stdout,
    '--- stderr ---', stderr,
  ].join('\n');
  const log = capUtf8(serialized, COMMAND_EVIDENCE_FINAL_LOG_BYTES, FINAL_TRUNCATION_MARKER);
  const candidate: CommandEvidence = {
    argv: observation.argv, cwdIdentity: observation.cwdIdentity, executableIdentity: observation.executableIdentity,
    startedAt: observation.startedAt, endedAt: observation.endedAt, exitCode: observation.exitCode,
    termination: observation.termination, status, boundedLogRef, logDigest: sha256(log),
    ...(safeNegative ? { expectedNegative: safeNegative } : {}),
  };
  if (!commandEvidenceSchema.safeParse(candidate).success || validateCommandEvidence(candidate).length)
    throw new HarnessError('EVIDENCE_ADMISSION_DENIED', 'Evidence admission denied: command evidence violates strict evidence semantics.');
  try {
    await mkdir(evidenceDir, { recursive: true });
    await writeFile(boundedLogRef, log, { encoding: 'utf8', flag: 'wx' });
  } catch {
    throw new HarnessError('EVIDENCE_WRITE_FAILED', 'Command evidence could not be written safely.');
  }
  return candidate;
}

// The dependency-contract checker: verifies accepted commit ancestry, contract
// version (the blob SHA of the defining source at the execution base) and the
// presence of current contract tests. Unresolved drift blocks the affected
// integration path; it never fabricates a clean baseline.
export const CONTRACT_SOURCES: Record<string, string> = {
  'runtime-adapter': 'packages/contracts/index.ts',
  'store-command': 'packages/storage/store.ts',
  'process-launcher': 'packages/capabilities/process.ts',
  'eval-runner': 'evals/runner.ts',
  'browser-suite-registry': 'scripts/browser-suites.ts',
  'preference-schema': 'packages/contracts/preferences.ts',
};

function git(rootDir: string, args: string[]): string {
  // Evidence checks inspect only the checkout. A partial clone must not
  // fetch an unknown pin implicitly or hang waiting for a promisor remote.
  return execFileSync('git', ['-C', rootDir, ...args], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  }).trim();
}

export function verifySourceLock(rootDir: string, lock: SourceLockV3): EvidenceIssue[] {
  const issues: EvidenceIssue[] = [];
  sourceLockV3Schema.parse(lock);
  try { git(rootDir, ['merge-base', '--is-ancestor', lock.auditAncestorSha, lock.executionBaseSha]); }
  catch { issues.push({ code: 'AUDIT_NOT_ANCESTOR', message: 'Audit commit ' + lock.auditAncestorSha + ' is not an ancestor of ' + lock.executionBaseSha + '.' }); }
  const approved = new Map(lock.approvedDrift.map(item => [item.path, item]));
  for (const inspected of lock.inspectedPaths) {
    if (inspected.path.split('/').includes('..') || isAbsolute(inspected.path) || inspected.path.includes('\\') || inspected.path.includes(':'))
      issues.push({ code: 'INVALID_INSPECTED_PATH', message: `Inspected path is not a repository-relative path: ${inspected.path}` });
    let actual: string | null = null;
    try { actual = git(rootDir, ['rev-parse', `${lock.executionBaseSha}:${inspected.path}`]); } catch { /* missing at base */ }
    const drift = approved.get(inspected.path);
    if (actual === inspected.blobSha) continue;
    if (drift && drift.fromBlob === inspected.blobSha && drift.toBlob === actual)
      issues.push({ code: 'APPROVED_DRIFT_PRESENT', message: `${inspected.path}: recorded approved drift to ${drift.toBlob} — ${drift.note}` });
    else issues.push({ code: 'SOURCE_DRIFT', message: `${inspected.path}: blob at base is ${actual ?? 'missing'}, expected ${inspected.blobSha}` });
  }
  for (const sha of lock.acceptedDependencyCommits) {
    try { git(rootDir, ['merge-base', '--is-ancestor', sha, lock.executionBaseSha]); }
    catch { issues.push({ code: 'DEPENDENCY_NOT_ACCEPTED', message: `Accepted dependency commit ${sha} is not an ancestor of ${lock.executionBaseSha}.` }); }
  }
  for (const contract of lock.publicContracts) {
    const source = CONTRACT_SOURCES[contract.name];
    if (!source) { issues.push({ code: 'CONTRACT_UNKNOWN', message: `No defining source registered for contract ${contract.name}.` }); continue; }
    let actual: string | null = null;
    try { actual = git(rootDir, ['rev-parse', `${lock.executionBaseSha}:${source}`]); } catch { /* missing */ }
    if (actual !== contract.version)
      issues.push({ code: 'CONTRACT_VERSION_MISMATCH', message: `Contract ${contract.name} version ${contract.version} does not match ${source} blob ${actual ?? 'missing'} at base.` });
    for (const testId of contract.testIds) {
      // A mutable checkout or untracked fixture cannot prove that a required
      // contract test existed at the source-locked execution base.
      const parts = testId.split('/');
      if (isAbsolute(testId) || testId.includes('\\') || testId.includes(':') ||
          parts.some(part => !part || part === '.' || part === '..')) {
        issues.push({ code: 'CONTRACT_TEST_INVALID_PATH', message: `Contract ${contract.name} test path must be repository-relative: ${testId}` });
        continue;
      }
      let committedBlob: string | null = null;
      try {
        const spec = `${lock.executionBaseSha}:${testId}`;
        if (git(rootDir, ['cat-file', '-t', spec]) === 'blob')
          committedBlob = git(rootDir, ['rev-parse', spec]);
      } catch { /* Missing from the locked commit, even if present locally. */ }
      let isFile = false, isPhysicalPath = false;
      try {
        const testPath = join(rootDir, testId);
        isFile = lstatSync(testPath, { throwIfNoEntry: false })?.isFile() ?? false;
        // A parent symlink or junction can redirect a byte-identical test into
        // an external tree with different, untracked relative dependencies.
        if (isFile) isPhysicalPath = realpathSync(testPath) === join(realpathSync(rootDir), ...parts);
      } catch { /* Missing, inaccessible or unresolved local test. */ }
      if (!committedBlob || !isFile) {
        issues.push({ code: 'CONTRACT_TEST_MISSING', message: `Contract ${contract.name} test is not a committed and accessible regular file: ${testId}` });
        continue;
      }
      if (!isPhysicalPath) {
        issues.push({ code: 'CONTRACT_TEST_UNSAFE_PATH', message: `Contract ${contract.name} test path resolves through an external alias: ${testId}` });
        continue;
      }
      let workingBlob: string | null = null;
      // --path applies mutable local Git attributes and clean filters, which can
      // disguise changed executable bytes as the committed blob.
      try { workingBlob = git(rootDir, ['hash-object', '--no-filters', '--', testId]); }
      catch { /* Unreadable local content cannot prove the committed test bytes. */ }
      if (workingBlob !== committedBlob)
        issues.push({ code: 'CONTRACT_TEST_DRIFT', message: `Contract ${contract.name} test does not match the source-locked blob: ${testId}` });
    }
  }
  return issues;
}

export function readSourceLock(path: string): SourceLockV3 {
  return sourceLockV3Schema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
const cell = (value: number | null, suffix = '') => `<td>${value === null ? 'unavailable' : `${value}${suffix}`}</td>`;
// Local development artifact only: distinguishes baseline, candidate,
// unavailable measurement, failed check and expected-negative reproduction.
// Byte budgets are labelled bytes, never tokens.
export function benchmarkReportHtml(records: readonly BenchmarkRecord[]): string {
  const rows = records.flatMap(record => (['baseline', 'candidate'] as const).map(role => {
    const run = record[role] ?? { role, status: 'UNAVAILABLE', measurement: {
      elapsedMs: null, coldStartMs: null, firstPublicResponseMs: null, requests: null,
      inputBytes: null, outputBytes: null, cacheInputBytes: null, cacheOutputBytes: null,
      totalCostBytes: null, backgroundCostBytes: null, completionQuality: null,
    } };
    const m = run.measurement;
    return `<tr class="${run.status.toLowerCase()}"><td>${escapeHtml(record.fixture)}</td><td>${escapeHtml(record.config)}</td><td>${record.model ? escapeHtml(record.model) : 'unavailable'}</td><td>${run.role}</td><td class="status">${run.status}</td><td>${record.seed}</td>`
      + cell(m.elapsedMs, ' ms') + cell(m.elapsedMs, ' ms') + cell(m.coldStartMs, ' ms') + cell(m.firstPublicResponseMs, ' ms') + cell(m.firstPublicResponseMs, ' ms') + cell(m.requests)
      + cell(m.inputBytes, ' B') + cell(m.outputBytes, ' B') + cell(m.cacheInputBytes, ' B') + cell(m.cacheOutputBytes, ' B')
      + cell(m.totalCostBytes, ' B') + cell(m.backgroundCostBytes, ' B') + cell(m.completionQuality)
      + `<td>${record.notes.map(escapeHtml).join('; ') || ''}</td></tr>`;
  }));
  return `<!doctype html><meta charset="utf-8"><title>Benchmark report</title>
<style>body{font:14px/1.4 system-ui;margin:2rem}table{border-collapse:collapse}td,th{border:1px solid #999;padding:4px 8px;text-align:left}.pass{background:#e7f6e7}.fail,.setup_failed{background:#fbe4e4}.unavailable{background:#f3f3f3;color:#777}.expected_negative{background:#fff3cd}</style>
<h1>Paired benchmark report</h1><p>Local development artifact. Baseline and candidate rows in each record use the same recorded fixture, model and config. All sizes and costs are byte budgets, labelled in bytes. Unmeasured fields are "unavailable", never fabricated.</p><p><strong>Exploratory small sample:</strong> the current evidence schema stores one measured execution per arm, so the elapsed and first-public-response p50/p95 columns are point estimates from that single observation rather than stable distribution percentiles.</p>
<table><thead><tr><th>fixture</th><th>config</th><th>model</th><th>role</th><th>status</th><th>seed</th><th>elapsed p50</th><th>elapsed p95</th><th>cold start</th><th>first public p50</th><th>first public p95</th><th>requests</th><th>input</th><th>output</th><th>cache read</th><th>cache write</th><th>total spend</th><th>background cost</th><th>quality</th><th>notes</th></tr></thead><tbody>
${rows.join('\n')}
</tbody></table>`;
}

interface BaselineCommand { id: string; args: string[]; required: boolean }
const baselineCommands = (pm: PackageManagerResolution): BaselineCommand[] => [
  { id: 'typecheck', args: [...pm.prefix, 'typecheck'], required: true },
  { id: 'test', args: [...pm.prefix, 'test'], required: true },
  { id: 'build', args: [...pm.prefix, 'build'], required: true },
  { id: 'test-browser', args: [...pm.prefix, 'test:browser'], required: true },
];

export interface BaselineOptions { commandTimeoutMs?: number }
function baselineCommandTimeout(value: unknown): number {
  // Node timers overflow beyond this finite signed 32-bit range.
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647)
    throw new HarnessError('INVALID_INPUT', 'Command timeout must be an integer from 1 to 2147483647 milliseconds.');
  return value;
}

export async function runBaseline(outDir: string, repoRoot = root, options: BaselineOptions = {}): Promise<{ commands: CommandEvidence[]; platform: string; nodeVersion: string; packageManagerVersion: string; commandTimeoutMs: number }> {
  const commandTimeoutMs = baselineCommandTimeout(options.commandTimeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.commandTimeoutMs);
  if (existsSync(outDir)) throw new HarnessError('INVALID_INPUT', 'Output directory must be new.');
  const pm = resolvePackageManager(repoRoot);
  // Take exclusive custody before starting a command; a concurrent run must
  // not write overlapping receipts even when both saw an absent directory.
  await mkdir(dirname(outDir), { recursive: true });
  try { await mkdir(outDir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new HarnessError('INVALID_INPUT', 'Output directory must be new.');
    throw error;
  }
  const commands: CommandEvidence[] = [];
  const environment = { COREPACK_ENABLE_NETWORK: '0' };
  const versionObs = await runRecordedCommand(pm.file, [...pm.prefix, '--version'], { cwd: repoRoot, timeoutMs: 60_000, environment });
  const observedVersion = versionObs.stdout.trim();
  const validObservedVersion = /^\d+\.\d+\.\d+$/.test(observedVersion);
  const packageManagerVersion = statusFromObservation(versionObs) !== 'PASS' || !validObservedVersion ? 'unavailable' : observedVersion;
  commands.push(await writeCommandEvidence(versionObs, outDir, '00-package-manager', statusFromObservation(versionObs)));
  if (statusFromObservation(versionObs) === 'PASS' && !validObservedVersion)
    throw new HarnessError('INCOMPATIBLE_TOOLCHAIN', 'Installed package manager version output is not an exact semantic version.');
  if (!pm.declaredVersion || packageManagerVersion !== pm.declaredVersion)
    throw new HarnessError('INCOMPATIBLE_TOOLCHAIN', `Installed pnpm ${packageManagerVersion} does not match the declared version ${pm.declaredVersion ?? 'unavailable'}.`);
  for (const item of baselineCommands(pm)) {
    const observation = await runRecordedCommand(pm.file, item.args, { cwd: repoRoot, signal: undefined, timeoutMs: commandTimeoutMs, environment });
    commands.push(await writeCommandEvidence(observation, outDir, `10-${item.id}`, statusFromObservation(observation)));
  }
  return { commands, platform: `${process.platform}-${process.arch}`, nodeVersion: process.version, packageManagerVersion, commandTimeoutMs };
}

export function baselineMain(args: string[]): Promise<number> {
  const usage = () => {
    console.error('Usage: tsx scripts/research-baseline.ts --out <NEW-directory> [--command-timeout-ms <1..2147483647>]');
    return Promise.resolve(2);
  };
  let outDir: string | undefined, commandTimeoutMs: number | undefined;
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index], value = args[index + 1];
    if (!value || value.startsWith('--')) return usage();
    if (name === '--out' && outDir === undefined) outDir = value;
    else if (name === '--command-timeout-ms' && commandTimeoutMs === undefined && /^[1-9][0-9]*$/.test(value)) {
      try { commandTimeoutMs = baselineCommandTimeout(Number(value)); }
      catch { return usage(); }
    } else return usage();
  }
  if (outDir === undefined) return usage();
  return runBaseline(resolve(outDir), root, { commandTimeoutMs }).then(result => {
    const failed = result.commands.filter(command => command.status === 'FAIL' || command.status === 'BLOCKED');
    console.log(JSON.stringify({ platform: result.platform, nodeVersion: result.nodeVersion, packageManagerVersion: result.packageManagerVersion, commandTimeoutMs: result.commandTimeoutMs, commands: result.commands.map(command => ({ status: command.status, argv: command.argv, exitCode: command.exitCode, termination: command.termination })) }, null, 2));
    return failed.length ? 1 : 0;
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  baselineMain(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
    const code = error instanceof HarnessError ? error.code : 'BASELINE_FAILED';
    console.error(code + ': baseline evidence command failed safely.');
    process.exitCode = 1;
  });
}
