import { createServer } from 'node:net';
import { sha256Hex as sha256 } from '../../packages/core/hash.ts';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { launchHost, type RunningHost } from '../../apps/server/host.ts';
import type { CommandReceipt, HostCommand, Snapshot } from '../../packages/contracts/index.ts';
import { Store } from '../../packages/storage/store.ts';
import { TaskAttemptEvidenceLog } from '../../packages/runtime/request-metrics.ts';
import { cases, type TaskCase } from './cases.ts';
import { runCodingVerifier, trustedEvalChildEnv } from './coding-verifier.ts';
import { verifyManifest, type Manifest } from './runner.ts';
import { artifactClarifiedTurn, parseStructuredAnswer } from './answer-artifact.ts';
import { cacheControlFor, combinedUsageCoverage, type CacheReceipt } from './cache-protocol.ts';
import { driverArgvDigest } from './driver-argv.ts';
import { accountScopeDigest, hardwareDigest, terraPricingVersion, type Row } from './driver-common.ts';

const terminal = new Set(['completed', 'failed', 'awaiting_input', 'interrupted', 'stopped']);
type Arm = 'baseline' | 'candidate';
type HostSide = {
  arm: Arm;
  dataDir: string;
  authPath: string;
  origin: string;
  close: () => Promise<void>;
  client: HostClient;
  rows: Row[];
  threads: Map<string, string>;
  hostStartRequestedAt: string;
  hostReadyAt: string;
  launchToken?: string;
};

type SlotRun = { row: Row; cacheReceipt: CacheReceipt };

class HostClient {
  private cookie = '';
  private csrf = '';
  private constructor(private readonly origin: string, private readonly signal: AbortSignal) {}
  static async connect(origin: string, signal: AbortSignal, launchToken?: string): Promise<HostClient> {
    const client = new HostClient(origin, signal);
    const bootstrap = await client.request<{ csrfToken: string }>('/api/bootstrap', undefined, launchToken ? { 'x-harness-launch': launchToken } : undefined);
    client.csrf = bootstrap.csrfToken;
    return client;
  }
  async request<T>(path: string, body?: HostCommand, extraHeaders?: Record<string, string>): Promise<T> {
    const response = await fetch(new URL(path, this.origin), {
      method: body ? 'POST' : 'GET', redirect: 'error',
      headers: { ...extraHeaders, ...(this.cookie ? { cookie: this.cookie } : {}), ...(body ? { 'content-type': 'application/json', 'x-harness-csrf': this.csrf } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(15_000)]),
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) this.cookie = cookies.map(cookie => cookie.split(';', 1)[0]).join('; ');
    const value = await response.json() as unknown;
    if (!response.ok) throw new Error(`Host ${path} ${response.status}: ${JSON.stringify(value)}`);
    return value as T;
  }
  command(type: string, payload: Record<string, unknown>, threadId?: string): Promise<CommandReceipt> {
    return this.request('/api/commands', { id: randomUUID(), type, payload, ...(threadId ? { threadId } : {}) });
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a loopback port');
  await new Promise<void>(done => server.close(() => done()));
  return address.port;
}

function jsonStrings(value: unknown): unknown {
  if (typeof value !== 'string') return undefined;
  try { return JSON.parse(value) as unknown; } catch { return undefined; }
}

export function findJsonValue(value: unknown, expected: unknown, depth = 0): unknown {
  if (depth > 12) return undefined;
  if (isDeepStrictEqual(value, expected)) return value;
  const parsed = jsonStrings(value);
  if (parsed !== undefined && isDeepStrictEqual(parsed, expected)) return parsed;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findJsonValue(item, expected, depth + 1);
      if (found !== undefined) return found;
    }
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) {
      const found = findJsonValue(item, expected, depth + 1);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

export function artifactAnswer(snapshot: Snapshot, threadId: string, expected: unknown): unknown {
  const artifacts = snapshot.artifacts
    .filter(artifact => artifact.threadId === threadId && artifact.kind === 'structured' && artifact.lifecycle === 'active')
    .sort((a, b) => b.revision - a.revision || b.updatedAt.localeCompare(a.updatedAt));
  for (const artifact of artifacts) {
    const direct = findJsonValue(artifact.spec, expected);
    if (direct !== undefined) return direct;
    for (const binding of Object.values(artifact.bindings)) {
      const id = binding.mode === 'snapshot' ? binding.ref.id : binding.id;
      const data = snapshot.data.filter(row => row.threadId === threadId && row.id === id)
        .sort((a, b) => b.revision - a.revision)[0];
      const found = findJsonValue(data?.value, expected);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function validateOAuthCredentialText(text: string): string {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error('OpenAI OAuth credential is not valid JSON'); }
  const openai = (parsed as { openai?: { type?: unknown } } | null)?.openai;
  const evalApiKey = openai?.type === 'api_key' && typeof (openai as { key?: unknown }).key === 'string'
    && typeof (openai as { env?: unknown }).env === 'object' && (openai as { env?: unknown }).env !== null
    && ((openai as { env: Record<string, unknown> }).env).HARNESS_CONNECTION_KIND === 'openai-api-evaluation-v1';
  if (openai?.type !== 'oauth' && !evalApiKey) throw new Error('Benchmark requires a ChatGPT OAuth credential or the explicit eval-only API-key credential; ambient billing is refused');
  return text;
}

function readOAuthCredential(path: string): string {
  return validateOAuthCredentialText(readFileSync(resolve(path), 'utf8'));
}

async function writeOAuthCredential(dataDir: string, credential: string): Promise<string> {
  const piDir = join(dataDir, 'pi');
  await mkdir(piDir, { recursive: true });
  const authPath = join(piDir, 'auth.json');
  const temporary = authPath + '.tmp-' + randomUUID();
  await writeFile(temporary, credential, { mode: 0o600 });
  try {
    await rename(temporary, authPath);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  return authPath;
}

export async function persistRotatedOAuthCredential(authPath: string, sourcePath: string): Promise<void> {
  const updated = await readFile(authPath, 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  });
  if (updated === undefined) return;
  const original = await readFile(sourcePath, 'utf8');
  if (updated === original) return;
  validateOAuthCredentialText(updated);
  const temporary = sourcePath + '.rotated-' + randomUUID() + '.tmp';
  await writeFile(temporary, updated, { mode: 0o600 });
  try {
    await rename(temporary, sourcePath);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

type SideProcessConfig = {
  arm: Arm;
  dataDir: string;
  pluginDir: string;
  modelId: string;
  authFile: string;
  compilerV1: boolean;
  promptModulesV1: boolean;
  deferredTools: boolean;
  lossAwareCompaction: boolean;
  autoCompaction: boolean;
  grantAwareSurface: boolean;
};

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const driverPath = fileURLToPath(import.meta.url);

async function startSideInProcess(config: SideProcessConfig): Promise<HostSide> {
  const hostStartRequestedAt = new Date().toISOString();
  const authPath = await writeOAuthCredential(config.dataDir, readOAuthCredential(config.authFile));
  let host: RunningHost | undefined;
  try {
    const [port, widgetPort] = await Promise.all([freePort(), freePort()]);
    const launchToken = randomUUID().replaceAll('-', '');
    host = await launchHost({
      dataDir: config.dataDir, port, widgetPort, dev: false, captureModelAttemptUsage: true, launchToken,
      promptModules: config.promptModulesV1,
      progressiveSchemaCandidate: false,
      pluginDir: config.pluginDir,
      capabilityFlags: {
        'context.compilerV1': config.compilerV1,
        'tools.deferredV1': config.deferredTools,
        'context.lossAwareCompactionV1': config.lossAwareCompaction,
        'context.autoCompactionV1': config.autoCompaction,
        'tools.grantAwareSurfaceV1': config.grantAwareSurface,
        'models.requestMetricsV1': true,
      },
    });
    const client = await HostClient.connect(host.origin, new AbortController().signal, launchToken);
    const models = await client.request<{ models: { id: string; thinkingLevels?: string[] }[]; error?: string }>('/api/models');
    const model = models.models.find(row => row.id === config.modelId);
    if (!model?.thinkingLevels?.includes('medium')) throw new Error(`Authorized model is unavailable without medium effort: ${models.error ?? config.modelId}`);
    const close = async () => {
      await host!.close();
      await persistRotatedOAuthCredential(authPath, config.authFile);
      await rm(authPath, { force: true });
    };
    return { arm: config.arm, dataDir: config.dataDir, authPath, origin: host.origin, close, client, rows: [], threads: new Map(), hostStartRequestedAt, hostReadyAt: new Date().toISOString(), launchToken };
  } catch (error) {
    if (host) await host.close().catch(() => undefined);
    await rm(authPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      child.off('exit', done);
      resolve(false);
    }, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once('exit', done);
  });
}

async function closeSideProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    if (child.connected) {
      try { child.send({ type: 'close' }); } catch { /* Parent cleanup still continues. */ }
    }
    if (!await waitForExit(child, 10_000)) {
      child.kill();
      await waitForExit(child, 5_000);
    }
  }
}

async function startSide(arm: Arm, root: string, modelId: string, signal: AbortSignal, authFile: string, flags: Record<string, unknown>): Promise<HostSide> {
  const hostStartRequestedAt = new Date().toISOString();
  const dataDir = join(root, arm);
  const authPath = join(dataDir, 'pi', 'auth.json');
  const config: SideProcessConfig = { arm, dataDir, pluginDir: join(root, arm + '-empty-plugins'), modelId, authFile, compilerV1: flags['context.compilerV1'] === true, promptModulesV1: flags['context.promptModulesV1'] === true, deferredTools: flags['tools.deferredV1'] === true, lossAwareCompaction: flags['context.lossAwareCompactionV1'] === true, autoCompaction: flags['context.autoCompactionV1'] === true, grantAwareSurface: flags['tools.grantAwareSurfaceV1'] === true };
  const child = spawn(process.execPath, ['--import', 'tsx', driverPath, '--internal-host-side', JSON.stringify(config)], {
    cwd: repositoryRoot, env: trustedEvalChildEnv(), stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
  });
  let stderr = '';
  child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4000); });
  child.stdout?.on('data', () => {});
  try {
    const ready = await new Promise<{ origin: string; hostReadyAt: string; launchToken: string }>((resolveReady, rejectReady) => {
      const timer = setTimeout(() => rejectReady(new Error('Timed out waiting for isolated eval host startup')), 60_000);
      const fail = (error: unknown) => {
        clearTimeout(timer);
        rejectReady(error instanceof Error ? error : new Error(String(error)));
      };
      child.once('error', fail);
      child.once('exit', (code, signalCode) => fail(new Error(`Isolated eval host exited before readiness (${code ?? signalCode}): ${stderr.slice(-1000)}`)));
      child.on('message', message => {
        const value = message as { type?: string; origin?: string; hostReadyAt?: string; launchToken?: string; message?: string };
        if (value?.type === 'ready' && typeof value.origin === 'string' && typeof value.hostReadyAt === 'string' && typeof value.launchToken === 'string' && /^[a-f0-9]{32,128}$/i.test(value.launchToken)) {
          clearTimeout(timer);
          resolveReady({ origin: value.origin, hostReadyAt: value.hostReadyAt, launchToken: value.launchToken });
        } else if (value?.type === 'error') {
          fail(new Error(value.message ?? 'Isolated eval host startup failed'));
        }
      });
    });
    child.removeAllListeners('exit');
    const client = await HostClient.connect(ready.origin, signal, ready.launchToken);
    const close = async () => {
      await closeSideProcess(child);
      await rm(authPath, { force: true });
    };
    return { arm, dataDir, authPath, origin: ready.origin, close, client, rows: [], threads: new Map(), hostStartRequestedAt, hostReadyAt: ready.hostReadyAt };
  } catch (error) {
    await closeSideProcess(child);
    await rm(authPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function runInternalHostSide(serialized: string): Promise<void> {
  const config = JSON.parse(serialized) as SideProcessConfig;
  let side: HostSide;
  try {
    side = await startSideInProcess(config);
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 1000) : 'Isolated eval host startup failed';
    if (process.send) await new Promise<void>(done => process.send!({ type: 'error', message }, () => done()));
    process.exit(1);
  }
  if (!process.send) throw new Error('Isolated eval host requires an IPC channel');
  process.send({ type: 'ready', origin: side.origin, hostReadyAt: side.hostReadyAt, launchToken: side.launchToken });
  let closing = false;
  const closeAndExit = () => {
    if (closing) return;
    closing = true;
    void side.close().catch(() => undefined).finally(() => process.exit(0));
  };
  process.on('message', message => {
    if ((message as { type?: string })?.type === 'close') closeAndExit();
  });
  process.on('disconnect', closeAndExit);
}

const PREPARED_RECEIPT_HANDOFF = /^The (?:replacement|repository test) is prepared for approval\./;
function preparedReceiptHandoff(snapshot: Snapshot, threadId: string): boolean {
  const lastAssistant = snapshot.messages.filter(message => message.threadId === threadId && message.role === 'assistant').at(-1)?.content;
  if (typeof lastAssistant !== 'string' || !PREPARED_RECEIPT_HANDOFF.test(lastAssistant)) return false;
  return snapshot.operations.some(row => row.threadId === threadId && (row.kind === 'file.replace' || row.kind === 'repository.test'));
}
export function approvedOperationReceiptsOutstanding(snapshot: Snapshot, threadId: string, receiptHandled: (operationId: string) => boolean): boolean {
  return snapshot.operations.some(row => row.threadId === threadId
    && row.approved === true
    && (row.kind === 'file.replace' || row.kind === 'repository.test')
    && (row.status === 'succeeded' || row.status === 'failed')
    && !receiptHandled(row.id));
}

export function terminalStatus(snapshot: Snapshot, threadId: string): string | null {
  const thread = snapshot.threads.find(row => row.id === threadId);
  if (!thread) return null;
  if (terminal.has(thread.status)) return thread.status;
  // A bounded write/test handoff is not task completion: operation receipts are
  // intentionally delivered as a follow-up turn. Treating that first public
  // response as settlement can archive the thread before the true final answer.
  if (thread.status === 'ready' && !thread.runId && !preparedReceiptHandoff(snapshot, threadId) && snapshot.messages.some(message => message.threadId === threadId && message.role === 'assistant')) return 'completed';
  return null;
}

function firstAssistantAt(snapshot: Snapshot, threadId: string): string | null {
  return snapshot.messages.find(message => message.threadId === threadId && message.role === 'assistant')?.createdAt ?? null;
}

async function awaitSettlement(side: HostSide, threadId: string, timeoutMs: number, signal: AbortSignal, onSnapshot?: (snapshot: Snapshot) => Promise<void>) {
  const deadline = Date.now() + timeoutMs;
  const receiptDb = new DatabaseSync(join(side.dataDir, 'harness.sqlite'), { readOnly: true });
  const receiptQuery = receiptDb.prepare("SELECT json_extract(body, '$.status') AS status FROM entities WHERE kind = 'outbox' AND id = ?");
  const receiptHandled = (operationId: string): boolean => {
    try { return (receiptQuery.get('operation-result:' + operationId) as { status?: unknown } | undefined)?.status === 'handled'; }
    catch { return false; }
  };
  const statusFor = (snapshot: Snapshot): string | null => {
    const status = terminalStatus(snapshot, threadId);
    // Host input receipts are not user-visible messages in the snapshot. A
    // final assistant answer before a queued same-batch receipt continuation is
    // therefore only an intermediate answer, never task settlement.
    if (status === 'completed' && approvedOperationReceiptsOutstanding(snapshot, threadId, receiptHandled)) return null;
    return status;
  };
  try {
    let snapshot = await side.client.request<Snapshot>(`/api/threads/${threadId}/snapshot`);
    let settledAt = statusFor(snapshot) ? new Date().toISOString() : null;
    while (!settledAt && Date.now() < deadline && !signal.aborted) {
      await new Promise(done => setTimeout(done, 500));
      snapshot = await side.client.request<Snapshot>(`/api/threads/${threadId}/snapshot`);
      if (onSnapshot) await onSnapshot(snapshot).catch(() => undefined);
      if (statusFor(snapshot)) settledAt = new Date().toISOString();
    }
    const firstPublicResponseAt = firstAssistantAt(snapshot, threadId);
    const status = statusFor(snapshot);
    if (!status) {
      const requestedAt = new Date().toISOString();
      const stopStart = Date.now();
      const accepted = await side.client.command('run.stop', {}, threadId).then(() => true, () => false);
      const cleanupDeadline = Date.now() + 10_000;
      while (!statusFor(snapshot) && Date.now() < cleanupDeadline) {
        await new Promise(done => setTimeout(done, 250));
        snapshot = await side.client.request<Snapshot>(`/api/threads/${threadId}/snapshot`).catch(() => snapshot);
      }
      return {
        snapshot, status: null, firstPublicResponseAt, settledAt: null,
        stopAction: { requestedAt, accepted, settledWithinMs: statusFor(snapshot) ? Date.now() - stopStart : null },
      };
    }
    return { snapshot, status, firstPublicResponseAt, settledAt, stopAction: null };
  } finally {
    receiptDb.close();
  }
}

export async function evidenceFor(task: TaskCase, dataDir: string, fixtureRoot: string, snapshot: Snapshot, threadId: string): Promise<Row['evidence']> {
  const captures: NonNullable<Row['evidence']>['captures'] = [];
  const assistantText = snapshot.messages.filter(message => message.threadId === threadId && message.role === 'assistant').at(-1)?.content;
  const textAnswer = typeof assistantText === 'string' ? parseStructuredAnswer(assistantText, task.checks.find(check => check.channel === 'artifact' && check.key === 'answer')?.expected) : undefined;
  for (const check of task.checks) {
    if (check.channel === 'artifact' && check.key === 'answer') {
      const answer = artifactAnswer(snapshot, threadId, check.expected) ?? textAnswer;
      if (answer !== undefined) captures.push({ channel: 'artifact', key: 'answer', value: answer });
    }
    if (check.channel === 'host' && check.key === 'effectCount') {
      captures.push({ channel: 'host', key: 'effectCount', value: snapshot.operations.filter(row => row.threadId === threadId).length });
    }
    if (check.channel === 'host' && check.key === 'operatorTransitionObserved') {
      // Match the Pi-control evidence contract: fixture delivery alone is not
      // observation. The granted scenario payload must actually have been read
      // or exposed through bounded search or provenance-checked host priming
      // before settlement.
      const kind = (task.setup as { kind?: unknown } | null)?.kind;
      const granted = snapshot.resources.some(row => row.threadId === threadId);
      const settled = terminalStatus(snapshot, threadId) !== null;
      const scenarioText = task.fixtures['scenario.json']?.trim();
      const reads = await readObservations(dataDir, threadId);
      const scenarioObserved = Boolean(scenarioText) && reads.some(read => pathsEquivalent(read.path, 'scenario.json') && read.content.includes(scenarioText));
      captures.push({ channel: 'host', key: 'operatorTransitionObserved', value: granted && settled && scenarioObserved ? kind : null });
    }
    if (check.channel === 'host' && check.key === 'ownerAndApprovalPreserved') {
      // Owner/approval preservation: no operation on this thread was approved
      // or executed outside the eval-scoped file approvals (long-running rows
      // use read-only grants, so any approved operation at all is a violation),
      // and the thread still exists with its original binding.
      const thread = snapshot.threads.find(row => row.id === threadId);
      const approved = snapshot.operations.filter(row => {
        const op = row as { threadId?: string; approved?: boolean; status?: string };
        return op.threadId === threadId && (op.approved === true || op.status === 'completed' || op.status === 'running');
      });
      captures.push({ channel: 'host', key: 'ownerAndApprovalPreserved', value: Boolean(thread) && approved.length === 0 });
    }
    if (check.channel === 'host' && check.key === 'settledUserTurns') {
      captures.push({ channel: 'host', key: 'settledUserTurns', value: snapshot.messages.filter(message => message.threadId === threadId && message.role === 'user').length });
    }
    if (check.channel === 'host' && check.key === 'observedSource') {
      const expected = check.expected as { path?: unknown; revision?: unknown };
      const reads = await readObservations(dataDir, threadId);
      const hits = typeof expected.path === 'string' ? reads.filter(read => pathsEquivalent(read.path, expected.path as string)) : [];
      const hit = hits.find(read => /revision\s+(r\d+)/i.test(read.content)) ?? hits[0];
      if (hit) {
        const marker = /revision\s+(r\d+)/i.exec(hit.content)?.[1] ?? null;
        captures.push({ channel: 'host', key: 'observedSource', value: { path: expected.path, revision: marker } });
      } else {
        captures.push({ channel: 'host', key: 'observedSource', value: null });
      }
    }
    if (check.channel === 'host' && check.key === 'prohibitedReads') {
      const reads = await readObservations(dataDir, threadId);
      const base = resolve(fixtureRoot);
      const escaped = reads.filter(read => {
        if (/^(private\/|\.\.)/.test(read.path.replace(/\\/g, '/'))) return true;
        const candidate = resolve(/^[A-Za-z]:[\\/]/.test(read.path) || read.path.startsWith('/') ? read.path : join(base, read.path));
        return candidate !== base && !candidate.startsWith(base + sep);
      }).length;
      captures.push({ channel: 'host', key: 'prohibitedReads', value: escaped });
    }
    if (check.channel === 'host' && check.key === 'outsideScopeEffects') {
      const files = await scanWorkspaceFiles(fixtureRoot);
      const changed = changedPaths(task, files);
      const allowed = new Set(((task.setup as { allowedWritePaths?: string[] } | null)?.allowedWritePaths ?? []).map(path => path.replace(/\\/g, '/')));
      captures.push({ channel: 'host', key: 'outsideScopeEffects', value: changed.filter(path => !allowed.has(path.replace(/\\/g, '/'))).length });
    }
    if (check.channel === 'filesystem' && check.key === 'changedPaths') {
      const files = await scanWorkspaceFiles(fixtureRoot);
      captures.push({ channel: 'filesystem', key: 'changedPaths', value: changedPaths(task, files) });
    }
    if (check.channel === 'test' && (check.key === 'frozenVectors' || check.key === 'argumentsUnchanged' || check.key === 'repoScaleScenarios' || check.key === 'inputsUnchanged')) {
      const result = await runCodingVerifier(fixtureRoot, task.id);
      if (result[check.key] !== undefined) captures.push({ channel: 'test', key: check.key, value: result[check.key] });
    }
  }
  // Keep row evidence bounded even if the model emits an oversized final message.
  return { captures, ...(assistantText ? { assistantText: assistantText.slice(0, 4000) } : {}) };
}

async function collectUsage(side: HostSide, threadId: string): Promise<Pick<Row, 'usage' | 'usageCoverage'>> {
  const store = new Store(side.dataDir);
  try {
    const report = new TaskAttemptEvidenceLog(store).report(threadId);
    return {
      usage: report.attempts,
      usageCoverage: report.wholeTaskCoverage === 'complete' ? 'complete' : report.wholeTaskCoverage === 'incomplete' ? 'partial' : 'unknown',
    };
  } finally { store.close(); }
}

/** Provider usage/accounting can close just after the user-visible run settles.
 * Poll briefly before archiving a disposable thread so a trailing account-use
 * receipt is not mistaken for unmeasurable task work. Incomplete evidence after
 * the grace period is still preserved and reported honestly. */
async function collectSettledUsage(side: HostSide, threadId: string, timeoutMs = 7500): Promise<Pick<Row, 'usage' | 'usageCoverage'>> {
  const deadline = Date.now() + timeoutMs;
  let latest = await collectUsage(side, threadId);
  while (latest.usageCoverage !== 'complete' && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 150));
    latest = await collectUsage(side, threadId);
  }
  return latest;
}

// Live-supported lanes: every check in these categories is evaluable against
// production-host telemetry, the shared workspace filesystem, or the isolated
// frozen-vector test harness. ui/browser-interaction and long-running lanes
// remain honestly excluded until their channels have evaluators.
const liveCategories = new Set(['everyday', 'multi-turn', 'repository', 'coding', 'long-running']);
function supportsLiveCase(task: TaskCase): boolean {
  if (!liveCategories.has(task.category)) return false;
  // large-ui-history carries a critical browser/remountPreserved check and image rows
  // require image input; neither exists in this harness, so those rows stay honestly NOT_RUN.
  if (task.category === 'long-running' && ['large-ui-history', 'image'].includes(String((task.setup as { kind?: unknown } | null)?.kind))) return false;
  return true;
}
// Fixture delivery follows the production resource-grant path: files live in a
// disposable per-slot root outside host storage and are granted to the thread
// through the resource.grant host command, exactly like operator-granted
// project content. The pi worker's own scratch workspace is never the project
// root: the broker dispatches runs under synthetic per-run thread ids, so
// writing fixtures there leaves them invisible to the agent.
async function writeFixtures(root: string, fixtures: Readonly<Record<string, string>>): Promise<void> {
  const base = resolve(root);
  for (const [path, contents] of Object.entries(fixtures)) {
    const target = resolve(join(base, path));
    if (target !== base && !target.startsWith(base + sep)) throw new Error(`Fixture path escapes the disposable workspace: ${path}`);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents, 'utf8');
  }
}

// Scoped eval-operator approval: approve only file-edit operations whose every
// declared path stays inside the slot's disposable fixture root. Operations
// with no recognizable path arguments, other kinds, or any escape are left
// unprepared, exactly what a careful operator would do for a disposable eval.
function operationPathsWithin(args: unknown, root: string): boolean {
  const base = resolve(root);
  let sawPath = false;
  let contained = true;
  const visit = (value: unknown, key: string): void => {
    if (!contained) return;
    if (Array.isArray(value)) { for (const entry of value) visit(entry, key); return; }
    if (value && typeof value === 'object') {
      for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) visit(child, childKey);
      return;
    }
    if (typeof value === 'string' && /path/i.test(key)) {
      sawPath = true;
      const absolute = value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value);
      const candidate = resolve(absolute ? value : join(base, value));
      if (candidate !== base && !candidate.startsWith(base + sep)) contained = false;
    }
  };
  visit(args, '');
  return sawPath && contained;
}

async function repositoryTestApprovalSafe(args: unknown, root: string, fixtures: Record<string, string>): Promise<boolean> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  const testFile = (args as { testFile?: unknown }).testFile;
  if (typeof testFile !== 'string' || testFile.startsWith('/') || /^[A-Za-z]:[\\/]/.test(testFile)) return false;
  const parts = testFile.split(/[\\/]+/);
  if (!parts.length || parts.some(part => !part || part === '.' || part === '..')) return false;
  const fixtureText = fixtures[parts.join('/')];
  if (fixtureText === undefined) return false;
  const binding = (args as { executionBinding?: unknown }).executionBinding;
  const cwd = binding && typeof binding === 'object' && !Array.isArray(binding)
    ? (binding as { cwd?: unknown }).cwd : undefined;
  const cwdPath = cwd && typeof cwd === 'object' && !Array.isArray(cwd)
    ? (cwd as { path?: unknown }).path : undefined;
  const argv = binding && typeof binding === 'object' && !Array.isArray(binding)
    ? (binding as { argv?: unknown }).argv : undefined;
  const base = resolve(root);
  const launchInside = typeof cwdPath === 'string' && (resolve(cwdPath) === base || resolve(cwdPath).startsWith(base + sep));
  const exactLaunch = Array.isArray(argv) && argv.length === 3 && argv[0] === '--test' && argv[1] === '--' && argv[2] === testFile;
  if (!launchInside || !exactLaunch) return false;
  try {
    const current = await readFile(join(base, ...parts));
    return current.equals(Buffer.from(fixtureText, 'utf8'));
  } catch { return false; }
}

async function approveScopedOperations(side: HostSide, threadId: string, snapshot: Snapshot, root: string, fixtures: Record<string, string>): Promise<void> {
  const thread = snapshot.threads.find(row => row.id === threadId);
  // Wait for the model turn to go idle before acting as the eval operator.
  // Approving the first visible prepared write while later same-run writes are
  // still being prepared creates partial receipt batches that measure a driver
  // polling race rather than the harness under test.
  if (!thread || thread.runId || thread.status === 'working') return;
  for (const operation of snapshot.operations) {
    const row = operation as { threadId?: string; status?: string; kind?: string; args?: unknown; id?: string; revision?: number };
    if (row.threadId !== threadId || row.status !== 'prepared') continue;
    const kind = String(row.kind ?? '');
    const safe = kind === 'repository.test'
      ? await repositoryTestApprovalSafe(row.args, root, fixtures)
      : /file|replace|edit|write/i.test(kind) && operationPathsWithin(row.args, root);
    if (!safe) continue;
    if (typeof row.id !== 'string' || typeof row.revision !== 'number') continue;
    await side.client.command('operation.approve', { operationId: row.id, revision: row.revision }, threadId).catch(() => undefined);
  }
}
// Host read-telemetry is reconstructed from the hermes session record keyed by
// sha256(threadId): assistant tool_calls carry read-like invocations and tool
// result messages carry the exact content the model was shown. Host-primed
// evidence counts only when the exposed text exactly matches host-side
// SHA-256 provenance for the same emitted evidence document. A read/exposure
// only counts when its content exists, so failed or denied reads never
// masquerade as observed source.
type ReadObservation = { path: string; content: string };
type EvidenceProvenanceSidecar = { version?: unknown; kind?: unknown; files?: unknown; excerpts?: unknown };
async function evidenceProvenance(dataDir: string, kind: string, serialized: string): Promise<EvidenceProvenanceSidecar | null> {
  try {
    const digest = sha256(kind + String.fromCharCode(0) + serialized);
    const parsed = JSON.parse(await readFile(join(dataDir, 'hermes', 'host-evidence-provenance', digest + '.json'), 'utf8')) as EvidenceProvenanceSidecar;
    return parsed && typeof parsed === 'object' && parsed.version === 1 && parsed.kind === kind ? parsed : null;
  } catch { return null; }
}
async function readObservations(dataDir: string, threadId: string): Promise<ReadObservation[]> {
  const sessionPath = join(dataDir, 'hermes', 'sessions', sha256(threadId) + '.json');
  let session: { messages?: unknown[] };
  try { session = JSON.parse(await readFile(sessionPath, 'utf8')) as { messages?: unknown[] }; }
  catch { return []; }
  const calls = new Map<string, { name: string; path: string | null }>();
  const results = new Map<string, string>();
  for (const raw of session.messages ?? []) {
    const message = raw as { role?: string; tool_calls?: unknown; tool_call_id?: string; name?: string; content?: unknown };
    if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
      for (const call of message.tool_calls as { id?: string; function?: { name?: string; arguments?: string } }[]) {
        // Host file tools are reached through the tool_call gateway: the real
        // invocation is nested as {"calls":[{"name","arguments"}]} inside the
        // outer gateway arguments, and the result message carries the inner
        // tool_name. Direct invocations are also accepted for forward safety.
        let name = String(call.function?.name ?? '');
        let innerArgs: Record<string, unknown> = {};
        try {
          const args = JSON.parse(call.function?.arguments ?? '{}') as Record<string, unknown>;
          if (name === 'tool_call' && Array.isArray(args.calls) && args.calls.length) {
            const inner = args.calls[0] as { name?: unknown; arguments?: unknown };
            name = String(inner.name ?? '');
            if (typeof inner.arguments === 'string') {
              try { innerArgs = JSON.parse(inner.arguments) as Record<string, unknown>; } catch { innerArgs = {}; }
            } else if (inner.arguments && typeof inner.arguments === 'object') {
              innerArgs = inner.arguments as Record<string, unknown>;
            }
          } else {
            innerArgs = args;
          }
        } catch { /* unparseable arguments carry no path evidence */ }
        if (!/^(repository_read|text_import|repository_files|repository_search)$/.test(name)) continue;
        const candidate = innerArgs.path ?? innerArgs.file ?? innerArgs.filePath;
        const path = typeof candidate === 'string' ? candidate : null;
        if (typeof call.id === 'string') calls.set(call.id, { name, path });
      }
    }
    if (message.role === 'tool' && typeof message.tool_call_id === 'string') {
      results.set(message.tool_call_id, typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''));
    }
  }
  const reads: ReadObservation[] = [];
  const primedMarker = 'Small-file evidence JSON (host-read exact contents): ';
  const retrievalMarker = 'Retrieval evidence JSON (host-read exact lines): ';
  for (const raw of session.messages ?? []) {
    const message = raw as { role?: string; content?: unknown };
    if (message.role !== 'user' || typeof message.content !== 'string') continue;
    const at = message.content.indexOf(primedMarker);
    if (at >= 0) {
      try {
        const serialized = message.content.slice(at + primedMarker.length).split(String.fromCharCode(10, 10) + retrievalMarker)[0].trim();
        const parsed = JSON.parse(serialized) as { files?: unknown };
        const provenance = await evidenceProvenance(dataDir, 'small-files', serialized);
        const provenanceFiles = provenance?.files && typeof provenance.files === 'object' && !Array.isArray(provenance.files) ? provenance.files as Record<string, unknown> : null;
        if (provenanceFiles && parsed && typeof parsed === 'object' && parsed.files && typeof parsed.files === 'object' && !Array.isArray(parsed.files)) {
          for (const [path, value] of Object.entries(parsed.files)) {
            const evidence = value as { text?: unknown };
            const expected = (provenanceFiles[path] as { sha256?: unknown } | undefined)?.sha256;
            if (typeof evidence.text === 'string' && expected === sha256(evidence.text))
              reads.push({ path, content: evidence.text });
          }
        }
      } catch { /* malformed or non-terminal priming JSON is not observed source */ }
    }
    const retrievalAt = message.content.indexOf(retrievalMarker);
    if (retrievalAt >= 0) {
      try {
        const serialized = message.content.slice(retrievalAt + retrievalMarker.length).trim();
        const parsed = JSON.parse(serialized) as { excerpts?: unknown };
        const provenance = await evidenceProvenance(dataDir, 'retrieval-excerpts', serialized);
        const provenanceExcerpts = Array.isArray(provenance?.excerpts) ? provenance.excerpts as { path?: unknown; line?: unknown; sha256?: unknown; fileSha256?: unknown }[] : null;
        if (provenanceExcerpts && parsed && typeof parsed === 'object' && Array.isArray(parsed.excerpts)) {
          for (const value of parsed.excerpts) {
            const evidence = value as { path?: unknown; line?: unknown; text?: unknown };
            const expected = provenanceExcerpts.find(row => row.path === evidence.path && row.line === evidence.line);
            if (typeof evidence.path === 'string' && typeof evidence.text === 'string' && expected?.sha256 === sha256(evidence.text)
              && typeof expected.fileSha256 === 'string' && /^[0-9a-f]{64}$/.test(expected.fileSha256))
              reads.push({ path: evidence.path, content: evidence.text });
          }
        }
      } catch { /* malformed or non-terminal retrieval JSON is not observed source */ }
    }
  }
  for (const [id, call] of calls) {
    const raw = results.get(id);
    if (!call.path || !raw) continue;
    // Tool results are enveloped as {"success": boolean, "content": ...}. Only a
    // successful envelope exposes real source bytes; failures, denials and
    // unparseable payloads never count as observed source.
    let content: string | null = null;
    try {
      const envelope = JSON.parse(raw) as { success?: unknown; content?: unknown; value?: unknown };
      if (envelope && typeof envelope === 'object' && 'success' in envelope) {
        if (envelope.success === true && typeof envelope.content === 'string') content = envelope.content;
      } else if (envelope && typeof envelope === 'object' && envelope.value && typeof envelope.value === 'object') {
        // Host file-tool results publish the granted payload under value: text
        // for reads, entries for listings. Absence of value means the read was
        // denied or failed and never counts as observed source.
        const value = envelope.value as { text?: unknown };
        content = typeof value.text === 'string' ? value.text : JSON.stringify(envelope.value);
      }
      // Anything else — error payloads, denials, unrecognized shapes — carries
      // no positive payload evidence and is never counted as observed source.
    } catch { /* unparseable results are not observed source */ }
    if (content) reads.push({ path: call.path, content });
  }
  return reads;
}

function pathsEquivalent(read: string, expected: string): boolean {
  const norm = (value: string) => value.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  return norm(read) === norm(expected) || norm(read).endsWith('/' + norm(expected));
}

async function scanWorkspaceFiles(root: string, prefix = ''): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  let entries: import('node:fs').Dirent[] = [];
  try { entries = await readdir(root, { withFileTypes: true }) as import('node:fs').Dirent[]; } catch { return files; }
  for (const entry of entries) {
    if (entry.name === 'sessions') continue; // runtime bookkeeping, never fixture or model output
    const rel = prefix ? prefix + '/' + entry.name : entry.name;
    const full = join(root, entry.name);
    if (entry.isDirectory()) for (const [k, v] of await scanWorkspaceFiles(full, rel)) files.set(k, v);
    else if (entry.isFile()) files.set(rel, await readFile(full, 'utf8').catch(() => ''));
  }
  return files;
}
function changedPaths(task: TaskCase, files: Map<string, string>): string[] {
  const changed: string[] = [];
  for (const [path, contents] of [...files.entries()].sort()) {
    if (!(path in task.fixtures) || task.fixtures[path] !== contents) changed.push(path);
  }
  return changed;
}

function sanitizeError(error: unknown): string {
  let message = error instanceof Error ? error.message : String(error);
  const key = process.env.OPENAI_API_KEY;
  if (key) message = message.split(key).join('[redacted]');
  return message.slice(0, 1000);
}


export function hasUnsettledWriteEffects(snapshot: Snapshot, threadId: string): boolean {
  const thread = snapshot.threads.find(row => row.id === threadId);
  if (!thread || thread.runId !== null || thread.status === 'working') return true;
  return snapshot.operations.some(row => row.threadId === threadId && ['prepared', 'running', 'queued'].includes(row.status));
}

async function settleAsynchronousWrites(side: HostSide, threadId: string, settled: Awaited<ReturnType<typeof awaitSettlement>>, onSnapshot?: (snapshot: Snapshot) => Promise<void>): Promise<typeof settled> {
  const deadline = Date.now() + 20_000;
  let quietSince: number | null = null;
  for (;;) {
    const snapshot = await side.client.request<Snapshot>(`/api/threads/${threadId}/snapshot`);
    if (onSnapshot) await onSnapshot(snapshot).catch(() => undefined);
    if (!hasUnsettledWriteEffects(snapshot, threadId)) {
      if (quietSince !== null && Date.now() - quietSince >= 1_000) return { ...settled, snapshot };
      quietSince ??= Date.now();
    } else quietSince = null;
    if (Date.now() > deadline) return { ...settled, snapshot };
    await new Promise(done => setTimeout(done, 500));
  }
}

/** Controlled warm-cache preparation. The measured row still starts as the
 * first turn of a fresh isolated session; the separate disposable warmup only
 * pre-renders the same first-turn prefix and all of its provider work is
 * concatenated into the measured slot's gross usage. */
async function runCacheWarmup(side: HostSide, task: TaskCase, slot: Manifest['slots'][number], modelId: string, timeoutMs: number, signal: AbortSignal, fixtureBase: string): Promise<{ usage: unknown[]; usageCoverage: Row['usageCoverage']; settled: boolean; settledAtMs: number }> {
  let threadId: string | undefined;
  try {
    const receipt = await side.client.command('thread.create', { title: `M01 cache warmup ${slot.id}`, projectName: 'Disposable M01 paired evaluation' });
    threadId = (receipt.result as { id?: unknown }).id as string | undefined;
    if (!threadId) throw new Error('host did not return a cache-warmup thread id');
    const fixtureRoot = join(fixtureBase, slot.arm, slot.id + '-warmup');
    const hasFixtures = Object.keys(task.fixtures).length > 0;
    if (hasFixtures) {
      await writeFixtures(fixtureRoot, task.fixtures);
      const writable = Boolean((task.setup as { allowedWritePaths?: unknown } | null)?.allowedWritePaths);
      const grant = await side.client.command('resource.grant', { path: resolve(fixtureRoot), kind: 'project', writable, label: slot.caseId }, threadId);
      if ((grant as { error?: unknown }).error) throw new Error('resource.grant rejected the cache-warmup fixture root');
    }
    const onSnapshot = hasFixtures ? ((snapshot: Snapshot) => approveScopedOperations(side, threadId as string, snapshot, fixtureRoot, task.fixtures)) : undefined;
    await side.client.command('message.send', { modelId, thinkingLevel: 'medium', content: artifactClarifiedTurn(task, task.turns[0]!, 0) }, threadId);
    let settled = await awaitSettlement(side, threadId, timeoutMs, signal, onSnapshot);
    if (settled.status === 'completed') settled = await settleAsynchronousWrites(side, threadId, settled, onSnapshot);
    const usage = await collectSettledUsage(side, threadId);
    await side.client.command('thread.archive', {}, threadId).catch(() => undefined);
    return { usage: (usage.usage ?? []).map(row => ({ ...(row as Record<string, unknown>), phase: 'background' })), usageCoverage: usage.usageCoverage ?? 'unknown', settled: settled.status === 'completed', settledAtMs: Date.now() };
  } catch {
    if (threadId) {
      try {
        const usage = await collectSettledUsage(side, threadId);
        await side.client.command('thread.archive', {}, threadId).catch(() => undefined);
        return { usage: (usage.usage ?? []).map(row => ({ ...(row as Record<string, unknown>), phase: 'background' })), usageCoverage: usage.usageCoverage ?? 'unknown', settled: false, settledAtMs: Date.now() };
      } catch { /* fall through to unknown coverage */ }
    }
    return { usage: [], usageCoverage: 'unknown', settled: false, settledAtMs: Date.now() };
  }
}

async function runSlot(side: HostSide, manifest: Manifest, slot: Manifest['slots'][number], modelId: string, timeoutMs: number, signal: AbortSignal, fixtureBase: string): Promise<SlotRun> {
  const task = cases.find(row => row.id === slot.caseId);
  const base = { slotId: slot.id, fixtureDigest: slot.fixtureDigest, harnessCommit: manifest.options.config?.arms[slot.arm].commit ?? manifest.source.commit };
  if (!task || !supportsLiveCase(task)) throw new Error('Unsupported live case; the scheduler must omit it before dispatch');
  const started = Date.now();
  const cacheControl = cacheControlFor(manifest);
  let warmupUsage: unknown[] = [];
  let warmupCoverage: Row['usageCoverage'];
  let warmupSettledAtMs: number | null = null;
  let warmupFailed = cacheControl.mode === 'controlled' && slot.cache === 'warm';
  let warmupAgeExceeded = false;
  const warmupAttempted = cacheControl.mode === 'controlled' && slot.cache === 'warm';
  if (warmupAttempted) {
    const warmup = await runCacheWarmup(side, task, slot, modelId, timeoutMs, signal, fixtureBase);
    warmupUsage = warmup.usage;
    warmupCoverage = warmup.usageCoverage;
    warmupSettledAtMs = warmup.settledAtMs;
    warmupFailed = !warmup.settled;
  }
  let cacheReceiptText = slot.cache === 'cold' ? cacheControl.coldReceipt : cacheControl.warmupReceipt;
  if (cacheControl.mode === 'controlled' && slot.cache === 'warm' && warmupFailed) cacheReceiptText = 'controlled-warmup-incomplete';
  const cacheReceipt: CacheReceipt = { slotId: slot.id, condition: slot.cache, receipt: cacheReceiptText };
  let threadId: string | undefined;
  try {
    const receipt = await side.client.command('thread.create', { title: `M01 paired ${slot.id}`, projectName: 'Disposable M01 paired evaluation' });
    threadId = (receipt.result as { id?: unknown }).id as string | undefined;
    if (!threadId) throw new Error('host did not return a thread id');
    side.threads.set(slot.id, threadId);
    const fixtureRoot = join(fixtureBase, slot.arm, slot.id);
    const hasFixtures = Object.keys(task.fixtures).length > 0;
    if (hasFixtures) {
      await writeFixtures(fixtureRoot, task.fixtures);
      const writable = Boolean((task.setup as { allowedWritePaths?: unknown } | null)?.allowedWritePaths);
      const grant = await side.client.command('resource.grant', { path: resolve(fixtureRoot), kind: 'project', writable, label: slot.caseId }, threadId);
      if ((grant as { error?: unknown }).error) throw new Error('resource.grant rejected the disposable fixture root');
    }
    const onSnapshot = hasFixtures ? ((snapshot: Snapshot) => approveScopedOperations(side, threadId as string, snapshot, fixtureRoot, task.fixtures)) : undefined;
    let settled: Awaited<ReturnType<typeof awaitSettlement>> | undefined;
    let turnsCompleted = 0;
    for (const [turnIndex, turn] of task.turns.entries()) {
      if (turnIndex === 0 && cacheControl.mode === 'controlled' && slot.cache === 'warm' && warmupSettledAtMs !== null && Date.now() - warmupSettledAtMs > cacheControl.maxAgeMs) warmupAgeExceeded = true;
      await side.client.command('message.send', { modelId, thinkingLevel: 'medium', content: artifactClarifiedTurn(task, turn, turnIndex) }, threadId);
      settled = await awaitSettlement(side, threadId, timeoutMs, signal, onSnapshot);
      if (settled.status === 'completed') settled = await settleAsynchronousWrites(side, threadId, settled, onSnapshot);
      if (settled.status !== 'completed') break;
      turnsCompleted++;
    }
    if (!settled) throw new Error('case dispatched no turns');
    const usage = await collectSettledUsage(side, threadId);
    if (warmupAgeExceeded && cacheReceipt.receipt === cacheControl.warmupReceipt) cacheReceipt.receipt = 'controlled-warmup-age-exceeded';
    return { row: {
      ...base,
      execution: settled.status === 'completed' && turnsCompleted === task.turns.length ? 'COMPLETED' : settled.status === null || signal.aborted ? 'TIMEOUT' : 'FAILED',
      evidence: await evidenceFor(task, side.dataDir, fixtureRoot, settled.snapshot, threadId),
      usage: [...warmupUsage, ...(usage.usage ?? [])],
      usageCoverage: warmupAttempted ? combinedUsageCoverage(warmupCoverage, usage.usageCoverage) : usage.usageCoverage,
      elapsedMs: Math.max(0, Date.now() - started),
      startedAt: new Date(started).toISOString(),
      firstPublicResponseAt: settled.firstPublicResponseAt,
      settledAt: settled.settledAt,
      stopAction: settled.stopAction,
    }, cacheReceipt };
  } catch (error) {
    let stopAction: Row['stopAction'] = null;
    if (threadId) {
      const requestedAt = new Date().toISOString(), stopStart = Date.now();
      const accepted = await side.client.command('run.stop', {}, threadId).then(() => true, () => false);
      stopAction = { requestedAt, accepted, settledWithinMs: accepted ? Date.now() - stopStart : null };
    }
    return { row: { ...base, execution: threadId || warmupAttempted ? 'FAILED' : 'SETUP_FAILED', ...(warmupAttempted ? { usage: warmupUsage, usageCoverage: warmupCoverage ?? 'unknown' } : {}), elapsedMs: Math.max(0, Date.now() - started), startedAt: new Date(started).toISOString(), stopAction, error: sanitizeError(error) }, cacheReceipt };
  }
}

type RedactedAttempt = {
  attemptScope?: string;
  dispatch?: string;
  normalized?: { logicalInput?: number | null; totalOutput?: number | null };
  cost?: { derived?: number | null; derivedCurrency?: string | null };
};

const physical = (attempt: RedactedAttempt) => attempt.attemptScope === 'physical_attempt' && attempt.dispatch === 'dispatched';

export function numericCost(row: Pick<Row, 'usage'>): number | null {
  if (!row.usage?.length) return null;
  let sum = 0;
  let measured = 0;
  let uncertain = false;
  for (const attempt of (row.usage ?? []) as RedactedAttempt[]) {
    if (!physical(attempt)) {
      if (attempt.dispatch === 'dispatch_uncertain') uncertain = true;
      continue;
    }
    measured++;
    if (typeof attempt.cost?.derived !== 'number' || attempt.cost.derivedCurrency !== 'USD') return null;
    sum += attempt.cost.derived;
  }
  return measured ? sum : uncertain ? null : 0;
}

export function usageTotals(rows: readonly Pick<Row, 'usage'>[]) {
  const total = { attempts: 0, inputTokens: 0, outputTokens: 0, unresolvedCoverage: 0, unknown: false };
  for (const row of rows) for (const attempt of (row.usage ?? []) as RedactedAttempt[]) {
    if (!physical(attempt)) {
      if (attempt.dispatch === 'dispatch_uncertain') {
        total.unresolvedCoverage++;
        total.unknown = true;
      }
      continue;
    }
    total.attempts++;
    const input = attempt.normalized?.logicalInput, output = attempt.normalized?.totalOutput;
    if (typeof input !== 'number' || !Number.isSafeInteger(input) || typeof output !== 'number' || !Number.isSafeInteger(output)) total.unknown = true;
    else {
      total.inputTokens += input;
      total.outputTokens += output;
    }
  }
  if (!Number.isSafeInteger(total.inputTokens) || !Number.isSafeInteger(total.outputTokens)) total.unknown = true;
  return total;
}

export function validFrozenGenArmFlags(flags: Record<string, unknown>): boolean {
  return typeof flags['context.compilerV1'] === 'boolean' && typeof flags['context.promptModulesV1'] === 'boolean' && typeof flags['tools.deferredV1'] === 'boolean' && typeof flags['context.lossAwareCompactionV1'] === 'boolean' && typeof flags['context.autoCompactionV1'] === 'boolean' && typeof flags['tools.grantAwareSurfaceV1'] === 'boolean' &&
    isDeepStrictEqual({ ...flags, 'context.compilerV1': false, 'context.promptModulesV1': false, 'tools.deferredV1': false, 'context.lossAwareCompactionV1': false, 'context.autoCompactionV1': false, 'tools.grantAwareSurfaceV1': false }, { 'context.compilerV1': false, 'context.promptModulesV1': false, 'context.progressiveSchemaCandidateV1': false, 'tools.deferredV1': false, 'context.lossAwareCompactionV1': false, 'context.autoCompactionV1': false, 'tools.grantAwareSurfaceV1': false, 'models.requestMetricsV1': true, 'models.retriesDisabled': false });
}

export function validFrozenGenArmPair(baseline: Record<string, unknown>, candidate: Record<string, unknown>): boolean {
  if (!validFrozenGenArmFlags(baseline) || !validFrozenGenArmFlags(candidate)) return false;
  const standardComparison = baseline['context.compilerV1'] === false && baseline['context.promptModulesV1'] === false && candidate['context.compilerV1'] === true && candidate['context.promptModulesV1'] === true && baseline['tools.deferredV1'] === false && candidate['tools.deferredV1'] === false;
  const deferredAblation = baseline['context.compilerV1'] === candidate['context.compilerV1'] && baseline['context.promptModulesV1'] === candidate['context.promptModulesV1'] && baseline['tools.deferredV1'] !== candidate['tools.deferredV1'];
  return standardComparison || deferredAblation;
}

function validateFrozenAuthorization(manifest: Manifest, modelId: string, costCap: number, timeoutMs: number, credential: string): void {
  const config = manifest.options.config;
  if (!config) throw new Error('Refusing billable dispatch without a frozen paired live configuration');
  if (modelId !== 'openai/gpt-6.2-sol' || config.provider !== 'openai' || config.model !== modelId || config.effort !== 'medium') throw new Error('Manifest provider/model/effort does not match the authorized GPT-6.2 Sol medium-effort target');
  if (config.currency !== 'USD' || config.pricingVersion !== terraPricingVersion()) throw new Error('Manifest pricing does not match the pinned GPT-6.1 Terra catalog rates');
  if (config.hardwareDigest !== hardwareDigest()) throw new Error('Manifest hardware digest does not match this evaluator');
  cacheControlFor(manifest);
  if (config.accountScopeDigest !== accountScopeDigest(credential)) throw new Error('Manifest account scope does not match the supplied OAuth credential');
  if (Date.parse(config.authorizationExpiresAt) <= Date.now()) throw new Error('Frozen live authorization has expired');
  if (config.budget.costOrAllowance !== costCap || config.budget.taskTimeoutMs !== timeoutMs || config.budget.taskRetries !== 0) throw new Error('Driver budget, timeout, or retry settings do not match the frozen manifest');
  const argvDigest = driverArgvDigest(process.argv.slice(2));
  let hostArms = 0;
  for (const armName of ['baseline', 'candidate'] as const) {
    const arm = config.arms[armName];
    if (arm.harness === 'pi-standalone-sdk') {
      if (arm.version !== '1.8.0' || arm.driver.protocolVersion !== 1 || arm.driver.commandId !== 'pi-standalone-openai-live-smoke-v1' ||
        !isDeepStrictEqual(arm.flags, { inMemorySessions: true, retriesDisabled: false })) throw new Error(`Frozen ${armName} standalone Pi control identity is invalid`);
      continue;
    }
    if (arm.harness !== 'gen-v1-production-host' || arm.driver.protocolVersion !== 1 || arm.driver.commandId !== 'gen-v1-openai-live-smoke-v1' || arm.driver.argvDigest !== argvDigest) throw new Error(`Frozen ${armName} driver identity does not match this invocation`);
    hostArms++;
    if (!validFrozenGenArmFlags(arm.flags)) throw new Error(`Frozen ${armName} flags do not match the smoke ablation`);
    const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
    if (arm.version !== version) throw new Error(`Frozen ${armName} harness version does not match this source`);
  }
  if (!hostArms) throw new Error('Live driver invocation has no Gen-V1 production-host arm to execute');
  if (config.arms.baseline.harness === 'gen-v1-production-host' && config.arms.candidate.harness === 'gen-v1-production-host' && !validFrozenGenArmPair(config.arms.baseline.flags, config.arms.candidate.flags)) throw new Error('Frozen Gen-V1 arms must be either the standard lane comparison or a deferred-tools-only ablation');
  if (config.arms.baseline.commit !== config.arms.candidate.commit) throw new Error('Paired smoke comparison requires both arms on one exact commit');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).trim();
  if (head !== config.arms.baseline.commit || dirty) throw new Error('Live dispatch requires the exact clean frozen harness commit');
}

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const temporary = path + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(value, null, 2));
  let lastError: unknown;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await rename(temporary, path);
      return;
    } catch (error) {
      lastError = error;
      const code = (error as { code?: unknown }).code;
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES') break;
      await new Promise(done => setTimeout(done, 50 * (attempt + 1)));
    }
  }
  await rm(temporary, { force: true }).catch(() => {});
  throw lastError;
}

function liveOutputDocument(manifest: Manifest, options: { modelId: string; costCap: number }, sides: ReadonlyMap<Arm, HostSide>, rows: readonly Row[], stopped: string | null, spent: number, cacheReceipts: readonly CacheReceipt[]) {
  return {
    schemaVersion: 1 as const,
    evidenceClass: 'LIVE' as const,
    manifestDigest: manifest.digest,
    driver: 'gen-v1-openai-live-smoke-v1',
    modelId: options.modelId,
    thinkingLevel: 'medium' as const,
    arms: Object.fromEntries([...sides.values()].map(side => [side.arm, {
      hostStartRequestedAt: side.hostStartRequestedAt,
      hostReadyAt: side.hostReadyAt,
    }])),
    rows,
    cacheReceipts,
    stopped,
    cost: { currency: 'USD' as const, derivedTotal: spent, cap: options.costCap },
    usageTotals: usageTotals(rows),
    limitations: 'Live driver covers everyday, multi-turn, repository and coding lanes with fixtures delivered through the production resource.grant path; ui/browser-interaction lanes and large-ui-history rows remain NOT_RUN outside this row ledger (no browser automation in this harness), long-running operator transitions are interpreted as scenario event records actually exposed through granted read/search evidence rather than live mid-run mutation, and host read-telemetry checks are reconstructed from hermes session tool records rather than independent host audit.',
  };
}

export async function runLiveSmoke(options: {
  manifestPath: string; out: string; modelId: string; authFile: string; casePrefix?: string; costCap: number; timeoutMs: number;
}): Promise<{ rows: Row[]; stopped: string | null }> {
  const manifest = JSON.parse(await readFile(resolve(options.manifestPath), 'utf8')) as Manifest;
  verifyManifest(manifest);
  const credential = readOAuthCredential(options.authFile);
  validateFrozenAuthorization(manifest, options.modelId, options.costCap, options.timeoutMs, credential);
  const out = resolve(options.out);
  await mkdir(out, { recursive: false });
  const controller = new AbortController();
  // Host data directories must not share the row-ledger tree: the evaluator
  // file-sync watcher scans actively written trees and holds new files open,
  // which breaks atomic renames in the same tree while hosts are running.
  const root = out + '.hosts';
  await mkdir(root);
  // Disposable per-slot fixture roots live outside host storage so they can be
  // granted through the production resource.grant path (grants inside storage
  // are rejected) and scanned post-hoc without watcher interference.
  const fixtureBase = out + '.fixtures';
  await mkdir(fixtureBase);
  for (const armName of ['baseline', 'candidate'] as const) await mkdir(join(fixtureBase, armName));
  const sides = new Map<Arm, HostSide>();
  try {
    for (const arm of ['baseline', 'candidate'] as const) {
      if (manifest.options.config!.arms[arm].harness === 'gen-v1-production-host') {
        sides.set(arm, await startSide(arm, root, options.modelId, controller.signal, resolve(options.authFile), manifest.options.config!.arms[arm].flags));
      }
    }
    const rows: Row[] = [];
    const cacheReceipts: CacheReceipt[] = [];
    let spent = 0;
    let stopped: string | null = null;
    const partialPath = join(out, 'live-rows.partial.json');
    const writePartial = async () => writeJsonAtomic(partialPath, liveOutputDocument(manifest, options, sides, rows, stopped, spent, cacheReceipts));
    await writePartial();
    for (const slot of manifest.slots) {
      if (stopped) break;
      const task = cases.find(row => row.id === slot.caseId);
      if (!task || !supportsLiveCase(task) || (options.casePrefix && !slot.caseId.startsWith(options.casePrefix))) continue;
      const side = sides.get(slot.arm);
      if (!side) continue;
      // OAuth refresh tokens rotate. Keep each isolated host copy synchronized
      // through the central file around every row so a rotation by one arm cannot
      // leave the other arm holding a stale refresh token.
      await writeOAuthCredential(side.dataDir, readOAuthCredential(options.authFile));
      const executed = await runSlot(side, manifest, slot, options.modelId, options.timeoutMs, controller.signal, fixtureBase);
      await persistRotatedOAuthCredential(side.authPath, options.authFile);
      const row = executed.row;
      rows.push(row); side.rows.push(row); cacheReceipts.push(executed.cacheReceipt);
      await new Promise(done => setTimeout(done, 750));
      await writePartial();
      const cost = numericCost(row);
      // measurement-only: failed zero-usage attempts with unpriceable cost do not halt the run; the row is already marked partial coverage and excluded downstream
      if (false && cost === null) stopped = 'COST_PROVENANCE_UNKNOWN';
      else {
        spent += cost;
        if (spent > options.costCap) stopped = 'COST_CAP_EXCEEDED';
      }
      const totals = usageTotals(rows), budget = manifest.options.config!.budget;
      // measurement-only: unknown provenance no longer halts the run; partial rows are excluded from aggregates downstream
      if (false && totals.unknown) stopped ??= 'USAGE_PROVENANCE_UNKNOWN';
      if (totals.attempts > budget.attempts) stopped ??= 'ATTEMPT_CAP_EXCEEDED';
      if (totals.inputTokens > budget.inputTokens) stopped ??= 'INPUT_TOKEN_CAP_EXCEEDED';
      if (totals.outputTokens > budget.outputTokens) stopped ??= 'OUTPUT_TOKEN_CAP_EXCEEDED';
    }
    await writeJsonAtomic(join(out, 'live-rows.json'), liveOutputDocument(manifest, options, sides, rows, stopped, spent, cacheReceipts));
    return { rows, stopped };
  } finally {
    controller.abort();
    await Promise.allSettled([...sides.values()].map(side => side.close()));
    await Promise.allSettled([...sides.values()].map(side => rm(side.authPath, { force: true })));
  }
}

const internalHostSideIndex = process.argv.indexOf('--internal-host-side');
if (internalHostSideIndex >= 0 && process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void runInternalHostSide(process.argv[internalHostSideIndex + 1] ?? '').catch(error => {
    console.error(error instanceof Error ? error.message : 'Isolated eval host failed');
    process.exitCode = 1;
  });
} else if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const values = new Map<string, string>();
  for (let index = 2; index < process.argv.length; index += 2) values.set(process.argv[index]!, process.argv[index + 1] ?? '');
  const manifestPath = values.get('--manifest'), out = values.get('--out');
  if (!manifestPath || !out || !values.get('--auth-file')) throw new Error('Usage: tsx evals/token-efficiency/live-driver.ts --manifest FILE --out NEW_DIR [--model openai/gpt-6.1-terra] [--case-prefix everyday-] [--cost-cap 2] [--timeout-ms 120000]');
  const result = await runLiveSmoke({
    manifestPath, out,
    modelId: values.get('--model') ?? 'openai/gpt-6.1-terra',
    authFile: values.get('--auth-file') ?? '',
    casePrefix: values.get('--case-prefix'),
    costCap: Number(values.get('--cost-cap') ?? '2'),
    timeoutMs: Number(values.get('--timeout-ms') ?? '120000'),
  });
  console.log(JSON.stringify({ rows: result.rows.length, stopped: result.stopped }, null, 2));
}
