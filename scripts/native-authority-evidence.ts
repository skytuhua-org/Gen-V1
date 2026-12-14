import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const COMMAND = 'pnpm exec tsx scripts/native-authority-evidence.ts --out docs/review-evidence/issue-3503/native-authority-residual-evidence.json --markdown docs/review-evidence/issue-3503/native-authority-residual-evidence.md';
const vitestEntry = join('node_modules', 'vitest', 'vitest.mjs');

type LaneStatus = 'PASS' | 'FAIL' | 'COVERAGE_GAP' | 'NOT_RUN' | 'HOLD';

interface CommandSpec {
  id: string;
  testFiles: string[];
  testNamePattern?: string;
  purpose: string;
}

interface CommandEvidence {
  id: string;
  purpose: string;
  argv: string[];
  display: string;
  cwd: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdoutTail: string;
  stderrTail: string;
  testFiles: string[];
  testNamePattern: string | null;
  summary: string[];
  passedTests: number;
}

interface LaneEvidence {
  id: string;
  requirement: string;
  status: LaneStatus;
  commandIds: string[];
  evidenceBoundary: string;
  limitations: string[];
}

export interface NativeAuthorityEvidence {
  schemaVersion: 1;
  kind: 'NATIVE_AUTHORITY_RESIDUAL_EVIDENCE_V1';
  evidenceClass: 'COMMAND_BOUND_CURRENT_SOURCE_TEST_MATRIX';
  command: string;
  generatedAt: string;
  platform: string;
  nodeVersion: string;
  gitHead: string;
  sourceInputs: { path: string; sha256: string; role: 'evidence-harness' | 'production-provenance' }[];
  commands: CommandEvidence[];
  lanes: LaneEvidence[];
  limitations: string[];
}

const specs: CommandSpec[] = [
  { id: 't02-positive-single-use-restart', testFiles: ['tests/native-authority-proof-v3.test.mjs'], testNamePattern: 'signed single-use', purpose: 'real Windows DPAPI effect-key custody signs, spends, persists and reopens one approved effect without redispatch' },
  { id: 't02-stale-forged-zero-dispatch', testFiles: ['tests/native-authority-proof-v3.test.mjs'], testNamePattern: 'forged and stale', purpose: 'forged and stale authenticated grants are denied before host dispatch' },
  { id: 't02-hard-kill-restart-counts', testFiles: ['tests/tool-effect-hard-crash-v3.test.mjs'], testNamePattern: 'actual Windows effect-key custody', purpose: 'actual hard-kill/restart effect counts at five durability boundaries with real Windows effect-key custody' },
  { id: 't02-cancel-late-publication', testFiles: ['tests/native-authority-proof-v3.test.mjs'], testNamePattern: 'live revocation prevents new admission and late publication', purpose: 'live revocation prevents post-cancel admission and late publication while retaining the known counted effect' },
  { id: 't05-native-settlement-worker', testFiles: ['tests/runtime-worker-settlement.test.ts'], purpose: 'native worker settlement authority, replacement fencing and terminal ownership behavior' },
  { id: 't05-concurrent-advisory-denial', testFiles: ['tests/plugin-advisory-composition-v3.test.ts'], purpose: 'asynchronous/concurrent advisory lookup failure, denial and source mutation cannot mutate installation authority' },
  { id: 't05-concurrent-advisory-cache-denial', testFiles: ['tests/package-screening-cache-v3.test.ts'], testNamePattern: 'concurrently published denial|strictly newer fresh clean|retains a stale known-bad|known-bad denial even if', purpose: 'durable advisory cache retains concurrent and stale known-bad denials without granting trust' },
  { id: 't05-live-revocation-context-read', testFiles: ['tests/context-result-host.test.ts'], testNamePattern: 'revokes an owner during an awaited context read', purpose: 'owner revocation during an awaited host read prevents late bytes and releases only after settlement' },
  { id: 't05-live-revocation-agent-work', testFiles: ['tests/agent-work-v3.test.ts'], testNamePattern: 'revokes dispatch before cancelling children', purpose: 'live parent revocation fences delegated dispatch and keeps late child results historical' },
  { id: 't05-loaded-host-identity', testFiles: ['tests/protected-effect-host-v3.test.mjs'], testNamePattern: 'actual product DPAPI custody', purpose: 'production protected-host composition loads actual Windows DPAPI effect-key custody across restart and refuses lost custody' },
  { id: 't05-appcontainer-loaded-host-identity', testFiles: ['tests/windows-appcontainer-host-wiring.test.ts'], testNamePattern: 'self-consistent fabricated|selects exactly one approved backend|worker binding whose bytes changed|revokes for good', purpose: 'operator host composition binds actual running source, launcher and worker identities and never accepts self-consistent fabricated source blobs' },
  { id: 't05-appcontainer-live-approval-fence', testFiles: ['tests/windows-appcontainer-approval-fence.test.ts'], purpose: 'approval expiry, statement/key revocation, epoch floor and unavailable trust anchor latch closed without revival' },
  { id: 't05-secret-positive-approved-delivery', testFiles: ['tests/context7-approved-operation-v3.test.mjs'], testNamePattern: 'delivers the exact configured credential once', purpose: 'positive SecretRef delivery through the real approved operation lifecycle reaches an owned child exactly once after signed approval' },
  { id: 't05-live-revocation-secret-delivery', testFiles: ['tests/context7-approved-operation-v3.test.mjs'], testNamePattern: 'drains a real pending child', purpose: 'native loss, key revocation and Stop drain a real pending secret-delivery child while preserving uncertainty' },
  {
    id: 't05-secret-delivery-coverage',
    testFiles: [
      'tests/secret-resolution-races-v3.test.ts',
      'tests/secret-approval-lifetime-v3.test.ts',
      'tests/integration-secret-reference-contract-v3.test.ts',
      'tests/integration-secret-reference-http-v3.test.ts',
    ],
    purpose: 'secret reference resolution, approval lifetime, contract and HTTP redaction/boundary coverage',
  },
];

const lanes: Omit<LaneEvidence, 'status'>[] = [
  {
    id: 'T02-SIGNED-SINGLE-USE-APPROVAL-DURABLE-RECEIPT',
    requirement: 'signed single-use approval, positive observed owned call, durable receipt and at-most-one dispatch through actual native key custody',
    commandIds: ['t02-positive-single-use-restart'],
    evidenceBoundary: 'Direct Service host-operation lane using the production Service, ToolEffectLedger and actual current-user Windows DPAPI effect-key custody.',
    limitations: ['Single Windows test host; no organizational signer custody, production HKLM trust anchor, multi-host proof or activation is claimed.'],
  },
  {
    id: 'T02-STALE-FORGED-GRANT-ZERO-DISPATCH',
    requirement: 'stale or forged grant has zero dispatch',
    commandIds: ['t02-stale-forged-zero-dispatch'],
    evidenceBoundary: 'Authenticated grant verification at the real Service operation dispatch boundary with actual Windows DPAPI custody.',
    limitations: ['The forged/stale inputs are local test mutations; they are not a production signing-key compromise drill.'],
  },
  {
    id: 'T02-HARD-KILL-RESTART-EFFECT-COUNTS',
    requirement: 'actual hard kill at durability boundaries, restart recovery and exact external effect counts',
    commandIds: ['t02-hard-kill-restart-counts'],
    evidenceBoundary: 'Separate child processes are SIGKILLed inside real Store/ledger durability pauses, then independently recovered using actual Windows DPAPI effect-key custody.',
    limitations: ['Five representative durability boundaries are native-custody evidence; the complete ten-phase matrix remains separately covered with deterministic fixture signing.'],
  },
  {
    id: 'T02-CANCEL-LATE-PUBLICATION-RETENTION',
    requirement: 'cancel prevents new admission and late publication while retaining known historical outcome',
    commandIds: ['t02-cancel-late-publication'],
    evidenceBoundary: 'Real Service runtime cancellation, owner revocation, explicit post-cancel admission refusal with zero dispatch, late executor progress suppression and durable successful effect retention with actual Windows DPAPI custody.',
    limitations: ['The external effect is a controlled fixture write; it is not production provider or operating-system process confinement evidence.'],
  },
  {
    id: 'T05-NATIVE-SETTLEMENT',
    requirement: 'native settlement residual service-boundary coverage',
    commandIds: ['t05-native-settlement-worker', 't02-hard-kill-restart-counts'],
    evidenceBoundary: 'Runtime worker settlement authority plus native-custody tool-effect settlement after hard kill and restart.',
    limitations: ['Runtime worker evidence uses controlled fake/native-worker protocol fixtures rather than production vendor credentials or an installed production model provider.'],
  },
  {
    id: 'T05-CONCURRENT-ADVISORY-DENIAL',
    requirement: 'concurrent advisory denial residual service-boundary coverage',
    commandIds: ['t05-concurrent-advisory-denial', 't05-concurrent-advisory-cache-denial'],
    evidenceBoundary: 'Asynchronous advisory lookups race package source mutation/interruption; unavailable or denied advisory results cannot mutate the installed package index or prior installation, and durable cache concurrency retains known-bad denials without granting trust.',
    limitations: ['Offline advisory database fixtures only; no live OSV/network advisory proof is claimed.'],
  },
  {
    id: 'T05-LIVE-REVOCATION',
    requirement: 'live revocation residual service-boundary coverage',
    commandIds: ['t02-cancel-late-publication', 't05-live-revocation-context-read', 't05-live-revocation-agent-work', 't05-appcontainer-live-approval-fence', 't05-appcontainer-loaded-host-identity', 't05-live-revocation-secret-delivery'],
    evidenceBoundary: 'Live owner revocation is observed across direct tool effects, awaited context reads, delegated agent work, AppContainer approval fencing/operator host composition and real pending secret-delivery child teardown.',
    limitations: ['These are service-boundary authority lanes; they do not prove external operating-system process cleanup beyond owned fixture/child behavior. AppContainer verifier/trust-anchor inputs in these tests are synthetic and do not constitute production approval or activation.'],
  },
  {
    id: 'T05-ACTUAL-LOADED-HOST-IDENTITY',
    requirement: 'actual loaded host identity residual service-boundary coverage',
    commandIds: ['t05-loaded-host-identity', 't05-appcontainer-loaded-host-identity'],
    evidenceBoundary: 'Production protected-host composition initializes/opens real current-user Windows DPAPI effect-key custody, preserves identity across restart and refuses signing after custody loss; operator AppContainer composition recomputes and binds actual running source, launcher and worker identities.',
    limitations: ['Current-user DPAPI custody and source/launcher/worker identity binding only; no organizational key custody, production HKLM trust anchor, approved installed backend, independent review or activation is claimed. AppContainer verifier and custody fixtures are synthetic.'],
  },
  {
    id: 'T05-SECRET-DELIVERY-COVERAGE',
    requirement: 'secret-delivery residual service-boundary coverage',
    commandIds: ['t05-secret-positive-approved-delivery', 't05-secret-delivery-coverage'],
    evidenceBoundary: 'Positive signed-approval SecretRef delivery through the real approved operation lifecycle plus secret resolution races, approval lifetime accounting, integration reference contract and HTTP redaction/boundary tests execute as current-source command-bound evidence.',
    limitations: ['Local integration fixtures only; no production provider credentials or live secret-backend network proof is used or claimed. The Context7 fixture substitutes only the ambient native path-guard lease while retaining real Store, signed admission, file hashes, SDK stdio and owned Node child behavior.'],
  },
];

const productionInputs = [
  'packages/core/host-effect-authenticator.ts',
  'packages/core/hash.ts',
  'packages/core/capability-flags.ts',
  'packages/core/tool-effects.ts',
  'packages/core/effect-recovery.ts',
  'packages/core/service.ts',
  'packages/core/agent-work.ts',
  'packages/core/tool-authority.ts',
  'packages/core/agent-work-authority.ts',
  'packages/core/secret-references.ts',
  'packages/core/environment-settings.ts',
  'packages/core/file-access.ts',
  'packages/core/execution-policy.ts',
  'packages/core/windows-appcontainer-host-config.ts',
  'packages/core/windows-appcontainer-approval-fence.ts',
  'packages/core/windows-appcontainer-approval-verifier.ts',
  'packages/core/windows-appcontainer-approval-host.ts',
  'packages/core/windows-appcontainer-install-custody.ts',
  'packages/core/windows-appcontainer-backend.ts',
  'packages/core/windows-appcontainer-launcher.cs',
  'packages/core/package-screening.ts',
  'packages/plugins/installation.ts',
  'packages/plugins/osv-advisory.ts',
  'packages/plugins/screening-cache.ts',
  'packages/runtime-pi/index.ts',
  'packages/runtime-pi/worker.ts',
  'packages/runtime-pi/models.ts',
  'packages/runtime-pi/process-tree.ts',
  'packages/storage/store.ts',
  'apps/server/effect-service.ts',
  'apps/server/hermes-service.ts',
  'apps/server/integration-host.ts',
  'apps/server/host.ts',
  'scripts/native-authority-evidence.ts',
  'scripts/windows-appcontainer-approval-tooling.ts',
  'scripts/prove-windows-appcontainer-backend.ts',
  'tests/fixtures/tool-effect-crash-worker.mjs',
  'tests/fixtures/approved-context7.mjs',
  'tests/fixtures/owned-context7.mjs',
  'tests/fixtures/effect-authenticator.ts',
];

function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function display(argv: readonly string[]): string {
  return argv.map(part => /\s/.test(part) ? JSON.stringify(part) : part).join(' ');
}

function tails(text: string): string {
  return text.length <= 3000 ? text : text.slice(-3000);
}

function summary(output: string): string[] {
  return output.split(/\r?\n/).filter(line => /^\s*(Test Files|Tests)\s/.test(line)).map(line => line.trim());
}

function passedTests(rows: readonly string[]): number {
  let total = 0;
  for (const row of rows) {
    const match = /^Tests\s+(\d+) passed/.exec(row);
    if (match) total += Number(match[1]);
  }
  return total;
}

async function runCommand(spec: CommandSpec): Promise<CommandEvidence> {
  const args = [vitestEntry, 'run', ...spec.testFiles];
  if (spec.testNamePattern) args.push('-t', spec.testNamePattern);
  args.push('--maxWorkers=1');
  const argv = [process.execPath, ...args];
  const startedAt = new Date();
  return await new Promise((resolveEvidence, reject) => {
    const child = spawn(process.execPath, args, { cwd: process.cwd(), env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', overflow = false;
    child.stdout.on('data', chunk => {
      if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) + chunk.length > 512 * 1024) overflow = true;
      else stdout += chunk;
    });
    child.stderr.on('data', chunk => {
      if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) + chunk.length > 512 * 1024) overflow = true;
      else stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (exitCode, signal) => {
      const endedAt = new Date();
      if (overflow) stderr += '\n[evidence output truncated by runner bound]\n';
      const rows = summary(stdout);
      resolveEvidence({
        id: spec.id,
        purpose: spec.purpose,
        argv,
        display: display(argv),
        cwd: process.cwd(),
        startedAt: startedAt.toISOString(),
        endedAt: endedAt.toISOString(),
        durationMs: endedAt.getTime() - startedAt.getTime(),
        exitCode,
        signal,
        stdoutTail: tails(stdout),
        stderrTail: tails(stderr),
        testFiles: spec.testFiles,
        testNamePattern: spec.testNamePattern ?? null,
        summary: rows,
        passedTests: passedTests(rows),
      });
    });
  });
}

async function gitHead(): Promise<string> {
  return await new Promise(resolveHead => {
    const child = spawn('git', ['rev-parse', 'HEAD'], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.once('close', code => resolveHead(code === 0 ? out.trim() : 'UNKNOWN'));
    child.once('error', () => resolveHead('UNKNOWN'));
  });
}

export async function buildNativeAuthorityEvidence(now = () => new Date()): Promise<NativeAuthorityEvidence> {
  if (process.platform !== 'win32') throw new Error('Native authority evidence generation requires Windows; skipped native lanes are not PASS evidence.');
  const commands: CommandEvidence[] = [];
  for (const spec of specs) commands.push(await runCommand(spec));
  const inputPaths = [...new Set([...specs.flatMap(spec => spec.testFiles), ...productionInputs])].sort();
  const harnessPaths = new Set([...specs.flatMap(spec => spec.testFiles), 'scripts/native-authority-evidence.ts']);
  const sourceInputs = [];
  for (const path of inputPaths) sourceInputs.push({ path, sha256: sha256(await readFile(path)), role: harnessPaths.has(path) ? 'evidence-harness' as const : 'production-provenance' as const });
  const laneEvidence: LaneEvidence[] = lanes.map(lane => {
    const failed = lane.commandIds.some(id => {
      const command = commands.find(value => value.id === id);
      return !command || command.exitCode !== 0 || command.passedTests < 1;
    });
    return { ...lane, status: failed ? 'FAIL' : 'PASS' };
  });
  return {
    schemaVersion: 1,
    kind: 'NATIVE_AUTHORITY_RESIDUAL_EVIDENCE_V1',
    evidenceClass: 'COMMAND_BOUND_CURRENT_SOURCE_TEST_MATRIX',
    command: COMMAND,
    generatedAt: now().toISOString(),
    platform: process.platform,
    nodeVersion: process.version,
    gitHead: await gitHead(),
    sourceInputs,
    commands,
    lanes: laneEvidence,
    limitations: [
      'This artifact is command-bound current-source test evidence, not milestone acceptance, independent security review, operator approval, production activation or installed multi-host proof.',
      'No production provider credentials, default-off production flags or live network advisory/provider services are used.',
      'A PASS lane is bounded by its evidenceBoundary and limitations; it is not broader native, installed, organizational custody or production-backend proof.',
      'Evidence generation is Windows-only; skipped native tests never count as PASS because every command must record at least one passed test.',
      'Production input hashes are provenance for the Windows generation tree, not a merge freeze; merge-time behavior remains gated by CI execution of the referenced tests.',
    ],
  };
}

function markdown(evidence: NativeAuthorityEvidence): string {
  const lines = [
    '# Native authority and residual T05 evidence',
    '',
    `- Generator command: \`${evidence.command}\``,
    `- Generated: ${evidence.generatedAt}`,
    `- Platform/Node: ${evidence.platform} / ${evidence.nodeVersion}`,
    `- Git HEAD at generation: \`${evidence.gitHead}\``,
    '- Evidence class: command-bound current-source test matrix. This is not milestone acceptance, independent review, operator approval, activation or production-backend proof.',
    '',
    '| Lane | Status | Commands | Boundary |',
    '|---|---|---|---|',
  ];
  for (const lane of evidence.lanes) lines.push(`| \`${lane.id}\` | ${lane.status} | ${lane.commandIds.map(id => `\`${id}\``).join('<br>')} | ${lane.evidenceBoundary} |`);
  lines.push('', '## Commands', '');
  for (const command of evidence.commands) {
    lines.push(`### \`${command.id}\``, '', `- Purpose: ${command.purpose}`, `- Command: \`${command.display}\``, `- Exit: ${command.exitCode}; duration: ${command.durationMs} ms; started: ${command.startedAt}`);
    for (const row of command.summary) lines.push(`- ${row}`);
    lines.push(`- Passed tests counted as evidence: ${command.passedTests}`);
    if (command.stderrTail.trim()) lines.push('- stderr tail: see JSON artifact');
  }
  lines.push('', '## Lane limitations', '');
  for (const lane of evidence.lanes) for (const limitation of lane.limitations) lines.push(`- \`${lane.id}\`: ${limitation}`);
  lines.push('', '## Artifact limitations', '');
  for (const limitation of evidence.limitations) lines.push(`- ${limitation}`);
  return lines.join('\n') + '\n';
}

async function writeEvidence(out: string, markdownPath: string): Promise<void> {
  const evidence = await buildNativeAuthorityEvidence();
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(evidence, null, 2) + '\n');
  await mkdir(dirname(markdownPath), { recursive: true });
  await writeFile(markdownPath, markdown(evidence));
  console.log(JSON.stringify({ lanes: evidence.lanes.map(lane => ({ id: lane.id, status: lane.status })), out, markdown: markdownPath }, null, 2));
  if (evidence.lanes.some(lane => lane.status !== 'PASS')) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out'), markdownIndex = args.indexOf('--markdown');
  const out = outIndex >= 0 ? args[outIndex + 1] : undefined;
  const markdownPath = markdownIndex >= 0 ? args[markdownIndex + 1] : undefined;
  if (!out || !markdownPath) throw new Error('Usage: tsx scripts/native-authority-evidence.ts --out JSON --markdown MD');
  await writeEvidence(out, markdownPath);
}
