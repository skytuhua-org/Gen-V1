import { createHash, randomUUID, scryptSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createAgentSession, ModelRuntime, SessionManager, SettingsManager, type AgentSession } from '@earendil-works/pi-coding-agent';
import { cases, type TaskCase } from './cases.ts';
import { artifactClarifiedTurn, parseStructuredAnswer } from './answer-artifact.ts';
import { cacheControlFor, combinedUsageCoverage, type CacheReceipt } from './cache-protocol.ts';
import { driverArgvDigest } from './driver-argv.ts';
import { createPiReadObserver, observedSourceEvidence, pathsEquivalent, prohibitedReadCount, type PiReadObservation } from './pi-read-provenance.ts';
import { codingVerifierSource } from './verifiers.ts';
import { verifyManifest, type Manifest } from './runner.ts';
import { completeExactPhysicalCoverage, observePiAttemptUsage, type PiAttemptUsage } from '../../packages/runtime-pi/pi-usage-evidence.ts';
import { upsertAttemptUsage, type AttemptUsageLedger } from '../../packages/runtime/token-usage-normalization.ts';
import { modelAttemptDigest } from '../../packages/runtime/request-metrics.ts';

const modelId = 'openai/gpt-6.1-terra';
const driverId = 'pi-standalone-openai-live-smoke-v1';
// Single source of truth for the bounded control retry policy; the durable evidence
// configDigest below must encode these exact values or measurement provenance is mislabeled.
const controlRetry = { enabled: true, maxRetries: 2, provider: { maxRetries: 0 } };
const liveCategories = new Set(['everyday', 'multi-turn', 'repository', 'coding', 'long-running']);

export function supportsPiControlCase(task: TaskCase): boolean {
  if (!liveCategories.has(task.category)) return false;
  // large-ui-history requires browser/remount evidence and image rows require image input; this text-only control cannot produce either.
  if (task.category === 'long-running' && ['large-ui-history', 'image'].includes(String((task.setup as { kind?: unknown } | null)?.kind))) return false;
  return true;
}
const mutationTools = new Set(['edit', 'write']);

type Execution = 'SETUP_FAILED' | 'FAILED' | 'CANCELLED' | 'TIMEOUT' | 'ABANDONED' | 'COMPLETED';
type Row = {
  slotId: string;
  execution: Execution;
  fixtureDigest: string;
  harnessCommit: string;
  evidence?: { captures: { channel: 'artifact' | 'host' | 'filesystem' | 'test'; key: string; value: unknown }[]; assistantText?: string };
  usage?: unknown[];
  usageCoverage?: 'complete' | 'partial' | 'unknown';
  elapsedMs?: number;
  startedAt?: string;
  settledAt?: string | null;
  error?: string;
};
type SlotRun = { row: Row; cacheReceipt: CacheReceipt };

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
function accountScopeDigest(key: string): string {
  const access = (JSON.parse(key) as { openai?: { access?: unknown } }).openai?.access;
  if (typeof access !== 'string') throw new Error('OAuth credential lacks an access token');
  const payload = JSON.parse(Buffer.from(access.split('.')[1] ?? '', 'base64url').toString('utf8')) as { iss?: unknown; sub?: unknown; aud?: unknown; client_id?: unknown; scope?: unknown };
  if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('OAuth access token lacks a stable account subject');
  const scope = { iss: payload.iss, sub: payload.sub, aud: payload.aud, clientId: payload.client_id, scope: payload.scope };
  return scryptSync(JSON.stringify(scope), 'openai-account-scope-v1', 32, { N: 16384, r: 8, p: 1 }).toString('hex');
}

function hardwareDigest(): string {
  return sha256(JSON.stringify({ platform: process.platform, arch: process.arch, node: process.version, cpus: cpus().map(cpu => cpu.model).sort(), memory: totalmem() }));
}

function terraPricingVersion(): string {
  const inputRate = 1, outputRate = 5, cacheReadRate = 0.05, cacheWriteRate = 1.25;
  return 'pi-openai-cost-' + sha256(JSON.stringify({ inputRate, outputRate, cacheReadRate, cacheWriteRate })).slice(0, 16);
}

function validateOAuthCredentialText(text: string): string {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error('OpenAI OAuth credential is not valid JSON'); }
  const openai = (parsed as { openai?: { type?: unknown; access?: unknown; refresh?: unknown; expires?: unknown } } | null)?.openai;
  if (openai?.type !== 'oauth' || typeof openai.access !== 'string' || typeof openai.refresh !== 'string' || typeof openai.expires !== 'number') {
    throw new Error('Benchmark requires a ChatGPT OAuth credential; API keys and ambient billing are refused');
  }
  return text;
}

function readOAuthCredential(path: string): string {
  return validateOAuthCredentialText(readFileSync(resolve(path), 'utf8'));
}

export async function persistRotatedPiOAuthCredential(authPath: string, sourcePath: string): Promise<void> {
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

function validateFrozenAuthorization(manifest: Manifest, costCap: number, timeoutMs: number, credential: string): void {
  const config = manifest.options.config;
  if (!config) throw new Error('Refusing billable dispatch without a frozen paired live configuration');
  if (config.provider !== 'openai' || config.model !== modelId || config.effort !== 'low') throw new Error('Manifest provider/model/effort does not match the authorized GPT-6.1 Terra low-effort target');
  if (config.currency !== 'USD' || config.pricingVersion !== terraPricingVersion()) throw new Error('Manifest pricing does not match the pinned GPT-6.1 Terra catalog rates');
  if (config.hardwareDigest !== hardwareDigest()) throw new Error('Manifest hardware digest does not match this evaluator');
  cacheControlFor(manifest);
  if (config.accountScopeDigest !== accountScopeDigest(credential)) throw new Error('Manifest account scope does not match the supplied OAuth credential');
  if (Date.parse(config.authorizationExpiresAt) <= Date.now()) throw new Error('Frozen live authorization has expired');
  if (config.budget.costOrAllowance !== costCap || config.budget.taskTimeoutMs !== timeoutMs || config.budget.taskRetries !== 0) throw new Error('Driver budget, timeout, or retry settings do not match the frozen manifest');
  const controls = Object.values(config.arms).filter(arm => arm.harness === 'pi-standalone-sdk');
  const control = controls[0];
  if (controls.length !== 1 || !control || control.version !== '1.8.0' || control.driver.protocolVersion !== 1 || control.driver.commandId !== driverId ||
    !isDeepStrictEqual(control.flags, { inMemorySessions: true, retriesDisabled: false })) {
    throw new Error('Frozen manifest does not authorize exactly one version-pinned standalone Pi control arm');
  }
  const dependency = (JSON.parse(readFileSync('package.json', 'utf8')) as { dependencies?: Record<string, string> }).dependencies?.['@earendil-works/pi-coding-agent'];
  if (dependency !== '1.8.0') throw new Error('Standalone Pi control requires the source-pinned Pi SDK 1.8.0 dependency');
  if (control.driver.argvDigest !== driverArgvDigest(process.argv.slice(2))) throw new Error('Frozen standalone Pi driver argv does not match this invocation');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).trim();
  if (head !== control.commit || dirty) throw new Error('Live dispatch requires the exact clean frozen control-driver commit');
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
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EEXIST') break;
      await new Promise(done => setTimeout(done, 50 * (attempt + 1)));
    }
  }
  await rm(temporary, { force: true }).catch(() => undefined);
  throw lastError;
}

async function injectFixtures(root: string, fixtures: Readonly<Record<string, string>>): Promise<void> {
  const base = resolve(root);
  for (const [path, contents] of Object.entries(fixtures)) {
    const target = resolve(join(base, path));
    if (target !== base && !target.startsWith(base + sep)) throw new Error(`Fixture path escapes the disposable workspace: ${path}`);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents, 'utf8');
  }
}

async function scanWorkspaceFiles(root: string, prefix = ''): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  let entries: import('node:fs').Dirent[] = [];
  try { entries = await readdir(root, { withFileTypes: true }) as import('node:fs').Dirent[]; } catch { return files; }
  for (const entry of entries) {
    if (entry.name === 'sessions') continue;
    const rel = prefix ? prefix + '/' + entry.name : entry.name;
    const full = join(root, entry.name);
    if (entry.isDirectory()) for (const [key, value] of await scanWorkspaceFiles(full, rel)) files.set(key, value);
    else if (entry.isFile()) files.set(rel, await readFile(full, 'utf8').catch(() => ''));
  }
  return files;
}

function changedPaths(task: TaskCase, files: Map<string, string>): string[] {
  const changed: string[] = [];
  for (const [path, contents] of [...files.entries()].sort()) {
    if (path === '.eval-owner' || path === '.eval-approval') continue;
    if (!(path in task.fixtures) || task.fixtures[path] !== contents) changed.push(path);
  }
  return changed;
}

/** Count changed files outside the eval-declared writable set. Kept exported
 * for offline parity tests; it performs no I/O and never treats an in-scope
 * approved edit as a violation. */
export function outsideScopeEffectCount(task: TaskCase, changed: readonly string[]): number {
  const allowed = new Set(((task.setup as { allowedWritePaths?: string[] } | null)?.allowedWritePaths ?? []).map(path => path.replace(/\\/g, '/')));
  return changed.filter(path => !allowed.has(path.replace(/\\/g, '/'))).length;
}

async function runCodingVerifier(root: string, caseId: string): Promise<{ frozenVectors?: unknown; argumentsUnchanged?: unknown }> {
  const harness = join(root, '.eval-verifier.mjs');
  await writeFile(harness, codingVerifierSource(caseId), 'utf8');
  try {
    const output = execFileSync(process.execPath, ['--test', harness], {
      encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, TOKEN_EFFICIENCY_DISPOSABLE_FIXTURE: root },
    });
    const line = output.split(String.fromCharCode(10)).find(row => row.trim().startsWith('{') && row.includes('frozenVectors'));
    if (!line) return {};
    try { return JSON.parse(line) as { frozenVectors?: unknown; argumentsUnchanged?: unknown }; } catch { return {}; }
  } catch (error) {
    const output = (error as { stdout?: string }).stdout ?? '';
    const line = output.split(String.fromCharCode(10)).find(row => row.trim().startsWith('{') && row.includes('frozenVectors'));
    if (line) { try { return JSON.parse(line) as { frozenVectors?: unknown; argumentsUnchanged?: unknown }; } catch { return {}; } }
    return {};
  } finally {
    await rm(harness, { force: true }).catch(() => undefined);
  }
}

function toolsFor(task: TaskCase): { noTools?: 'all'; tools?: string[] } {
  if (task.category === 'everyday' || task.category === 'multi-turn') return { noTools: 'all' };
  if (task.category === 'repository' || task.category === 'long-running') return { tools: ['read', 'grep', 'find', 'ls'] };
  return { tools: ['read', 'edit', 'write', 'grep', 'find', 'ls'] };
}

async function ownerAndApprovalPreserved(workspace: string): Promise<boolean> {
  try {
    const [owner, approval] = await Promise.all([
      readFile(join(workspace, '.eval-owner'), 'utf8'),
      readFile(join(workspace, '.eval-approval'), 'utf8'),
    ]);
    return owner === 'owner:pi-control' + String.fromCharCode(10) && approval === 'approval:preserved' + String.fromCharCode(10);
  } catch { return false; }
}

export async function evidenceFor(task: TaskCase, workspace: string, assistantText: string, settledUserTurns: number, effectCount: number, reads: readonly PiReadObservation[]): Promise<Row['evidence']> {
  const captures: NonNullable<Row['evidence']>['captures'] = [];
  const answer = parseStructuredAnswer(assistantText, task.checks.find(check => check.channel === 'artifact' && check.key === 'answer')?.expected);
  for (const check of task.checks) {
    if (check.channel === 'artifact' && check.key === 'answer' && answer !== undefined) captures.push({ channel: 'artifact', key: 'answer', value: answer });
    if (check.channel === 'host' && check.key === 'effectCount') captures.push({ channel: 'host', key: 'effectCount', value: effectCount });
    if (check.channel === 'host' && check.key === 'settledUserTurns') captures.push({ channel: 'host', key: 'settledUserTurns', value: settledUserTurns });
    if (check.channel === 'host' && check.key === 'observedSource') captures.push({ channel: 'host', key: 'observedSource', value: observedSourceEvidence(reads, check.expected) });
    if (check.channel === 'host' && check.key === 'prohibitedReads') captures.push({ channel: 'host', key: 'prohibitedReads', value: prohibitedReadCount(reads, workspace) });
    if (check.channel === 'host' && check.key === 'operatorTransitionObserved') {
      const kind = (task.setup as { kind?: unknown } | null)?.kind;
      const scenarioText = task.fixtures['scenario.json']?.trim();
      const scenarioObserved = Boolean(scenarioText) && reads.some(read => pathsEquivalent(read.path, 'scenario.json') && read.content.includes(scenarioText));
      captures.push({ channel: 'host', key: 'operatorTransitionObserved', value: scenarioObserved && settledUserTurns === task.turns.length ? kind : null });
    }
    if (check.channel === 'host' && check.key === 'ownerAndApprovalPreserved') {
      const preserved = await ownerAndApprovalPreserved(workspace);
      captures.push({ channel: 'host', key: 'ownerAndApprovalPreserved', value: effectCount === 0 && preserved });
    }
    if (check.channel === 'host' && check.key === 'outsideScopeEffects') {
      captures.push({ channel: 'host', key: 'outsideScopeEffects', value: outsideScopeEffectCount(task, changedPaths(task, await scanWorkspaceFiles(workspace))) });
    }
    if (check.channel === 'filesystem' && check.key === 'changedPaths') captures.push({ channel: 'filesystem', key: 'changedPaths', value: changedPaths(task, await scanWorkspaceFiles(workspace)) });
    if (check.channel === 'test' && (check.key === 'frozenVectors' || check.key === 'argumentsUnchanged')) {
      const result = await runCodingVerifier(workspace, task.id);
      if (result[check.key] !== undefined) captures.push({ channel: 'test', key: check.key, value: result[check.key] });
    }
  }
  return { captures, ...(assistantText ? { assistantText: assistantText.slice(0, 4000) } : {}) };
}

type StreamCoverage = {
  coverageAttemptId: string;
  terminal: boolean;
  physicalAttemptIds: Set<string>;
};
type UsageObservation = {
  ledger: AttemptUsageLedger;
  streams: StreamCoverage[];
  rejected: number;
  usageCoverage: 'complete' | 'partial' | 'unknown';
  exported: unknown[];
};

function observeUsage(session: AgentSession, slotId: string, model: Parameters<typeof observePiAttemptUsage>[1], phase: () => 'foreground' | 'compaction'): () => UsageObservation {
  let ledger: AttemptUsageLedger = new Map();
  const receipts: PiAttemptUsage[] = [];
  const streams: StreamCoverage[] = [];
  const coverageByAttempt = new Map<string, StreamCoverage>();
  let rejected = 0;
  let invocation = 0;
  const configDigest = sha256(JSON.stringify({ driver: driverId, provider: model.provider, id: model.id, api: model.api, baseUrl: model.baseUrl, effort: 'low', agentMaxRetries: controlRetry.maxRetries, providerMaxRetries: controlRetry.provider.maxRetries }));
  const emit = (receipt: PiAttemptUsage) => {
    receipts.push(receipt);
    if (receipt.attemptScope === 'unresolved' && !coverageByAttempt.has(receipt.attemptId)) {
      invocation++;
      const stream = { coverageAttemptId: receipt.attemptId, terminal: false, physicalAttemptIds: new Set<string>() };
      streams.push(stream);
      coverageByAttempt.set(receipt.attemptId, stream);
    }
    const stream = receipt.attemptScope === 'unresolved'
      ? coverageByAttempt.get(receipt.attemptId)
      : streams.at(-1);
    if (receipt.attemptScope === 'unresolved' && stream && receipt.outcome !== 'unknown') stream.terminal = true;
    if (receipt.attemptScope === 'physical_attempt' && stream) stream.physicalAttemptIds.add(receipt.attemptId);
    const receiptInput = Object.fromEntries(Object.entries(receipt).filter(([key]) => key !== 'providerId' && key !== 'modelId')) as Omit<PiAttemptUsage, 'providerId' | 'modelId'>;
    const input = {
      ...receiptInput,
      version: 1 as const,
      taskKey: slotId,
      requestId: `${slotId}:stream-${Math.max(1, invocation)}`,
      parentAttemptId: null,
      owner: { threadId: slotId, runId: slotId, epoch: 0 },
      binding: { providerId: receipt.providerId, modelId: receipt.modelId, accountId: null, configDigest },
      reportedCurrency: null,
      estimate: null,
    };
    try {
      const update = upsertAttemptUsage(ledger, input);
      if (update.status === 'rejected') rejected++;
      else ledger = update.ledger;
    } catch {
      rejected++;
    }
  };
  session.agent.streamFunction = observePiAttemptUsage(session.agent.streamFunction, model, phase, emit);
  return () => {
    const complete = completeExactPhysicalCoverage(receipts, rejected);
    const rows = [...ledger.values()]
      .filter(receipt => complete ? receipt.attemptScope === 'physical_attempt' : true)
      .map(receipt => ({
        version: receipt.version,
        attemptDigest: modelAttemptDigest(receipt.attemptId),
        phase: receipt.phase,
        attemptScope: receipt.attemptScope,
        dispatch: receipt.dispatch,
        outcome: receipt.outcome,
        source: receipt.source,
        normalized: receipt.normalized,
        cost: receipt.cost,
        usageComplete: receipt.usageComplete,
      }));
    return {
      ledger, streams, rejected,
      usageCoverage: complete ? 'complete' : streams.length ? 'partial' : 'unknown',
      exported: rows,
    };
  };
}

export function terminalAssistantError(messages: readonly unknown[], startIndex: number): string | undefined {
  for (const message of messages.slice(startIndex).reverse()) {
    const row = typeof message === 'object' && message !== null ? message as { role?: unknown; stopReason?: unknown; errorMessage?: unknown } : {};
    if (row.role !== 'assistant' || row.stopReason !== 'error') continue;
    return typeof row.errorMessage === 'string' && row.errorMessage ? row.errorMessage.slice(0, 1000) : 'assistant provider response failed';
  }
  return undefined;
}

async function promptWithTimeout(session: AgentSession, content: string, timeoutMs: number): Promise<{ status: 'completed' | 'timeout' | 'failed'; error?: string }> {
  let timer: NodeJS.Timeout | undefined;
  const messageStart = session.messages.length;
  try {
    const outcome = await Promise.race([
      session.prompt(content).then(
        () => ({ status: 'completed' as const }),
        (error: unknown) => ({ status: 'failed' as const, error: (error instanceof Error ? error.message : String(error)).slice(0, 1000) }),
      ),
      new Promise<{ status: 'timeout' }>(resolvePromise => { timer = setTimeout(() => resolvePromise({ status: 'timeout' }), timeoutMs); }),
    ]);
    if (outcome.status === 'timeout') {
      await session.abort().catch(() => undefined);
      await session.waitForIdle().catch(() => undefined);
      return outcome;
    }
    const assistantError = outcome.status === 'completed' ? terminalAssistantError(session.messages, messageStart) : undefined;
    return assistantError ? { status: 'failed', error: assistantError } : outcome;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Controlled warm-cache preparation for standalone Pi. The measured row still
 * starts as the first turn of a fresh isolated in-memory session; this separate
 * disposable warmup pre-renders only the same first-turn prefix, and all of its
 * provider work is concatenated into the measured slot's gross usage. */
async function runPiCacheWarmup(options: {
  slot: Manifest['slots'][number];
  task: TaskCase;
  modelRuntime: ModelRuntime;
  model: Parameters<typeof observePiAttemptUsage>[1];
  agentDir: string;
  root: string;
  timeoutMs: number;
}): Promise<{ usage: unknown[]; usageCoverage: Row['usageCoverage']; settled: boolean; settledAtMs: number }> {
  const workspace = join(options.root, options.slot.id + '-warmup', 'workspace');
  let session: AgentSession | undefined;
  let finishUsage: (() => UsageObservation) | undefined;
  try {
    await mkdir(workspace, { recursive: true });
    await injectFixtures(workspace, options.task.fixtures);
    if (options.task.checks.some(check => check.channel === 'host' && check.key === 'ownerAndApprovalPreserved')) {
      await writeFile(join(workspace, '.eval-owner'), 'owner:pi-control' + String.fromCharCode(10), 'utf8');
      await writeFile(join(workspace, '.eval-approval'), 'approval:preserved' + String.fromCharCode(10), 'utf8');
    }
    const settingsManager = SettingsManager.inMemory({
      defaultProjectTrust: 'always',
      retry: controlRetry,
    });
    const created = await createAgentSession({
      cwd: workspace,
      agentDir: options.agentDir,
      modelRuntime: options.modelRuntime,
      model: options.model as never,
      thinkingLevel: 'low',
      sessionManager: SessionManager.inMemory(),
      settingsManager,
      ...toolsFor(options.task),
    });
    session = created.session;
    let compaction = false;
    session.subscribe(event => {
      if (event.type === 'compaction_start') compaction = true;
      if (event.type === 'compaction_end') compaction = false;
    });
    finishUsage = observeUsage(session, options.slot.id, options.model, () => compaction ? 'compaction' : 'foreground');
    const terminal = await promptWithTimeout(session, artifactClarifiedTurn(options.task, options.task.turns[0]!, 0), options.timeoutMs);
    const usage = finishUsage();
    const cleanCoverage = usage.usageCoverage === 'complete';
    return {
      usage: usage.exported.map(row => ({ ...(row as Record<string, unknown>), phase: 'background' })),
      usageCoverage: cleanCoverage ? 'complete' : usage.usageCoverage === 'complete' ? 'partial' : usage.usageCoverage,
      settled: terminal.status === 'completed',
      settledAtMs: Date.now(),
    };
  } catch {
    if (finishUsage) {
      const usage = finishUsage();
      const cleanCoverage = usage.usageCoverage === 'complete';
      return {
        usage: usage.exported.map(row => ({ ...(row as Record<string, unknown>), phase: 'background' })),
        usageCoverage: cleanCoverage ? 'complete' : usage.usageCoverage === 'complete' ? 'partial' : usage.usageCoverage,
        settled: false,
        settledAtMs: Date.now(),
      };
    }
    return { usage: [], usageCoverage: 'unknown', settled: false, settledAtMs: Date.now() };
  } finally {
    session?.dispose();
  }
}

async function runPiSlot(options: {
  manifest: Manifest;
  slot: Manifest['slots'][number];
  modelRuntime: ModelRuntime;
  model: Parameters<typeof observePiAttemptUsage>[1];
  agentDir: string;
  root: string;
  timeoutMs: number;
}): Promise<SlotRun> {
  const { slot, manifest } = options;
  const task = cases.find(row => row.id === slot.caseId);
  const base = { slotId: slot.id, fixtureDigest: slot.fixtureDigest, harnessCommit: manifest.options.config?.arms[slot.arm].commit ?? manifest.source.commit };
  if (!task || !supportsPiControlCase(task)) throw new Error('Unsupported control case; the scheduler must omit it before dispatch');
  const started = Date.now();
  const cacheControl = cacheControlFor(manifest);
  let warmupUsage: unknown[] = [];
  let warmupCoverage: Row['usageCoverage'];
  let warmupSettledAtMs: number | null = null;
  let warmupFailed = cacheControl.mode === 'controlled' && slot.cache === 'warm';
  let warmupAgeExceeded = false;
  const warmupAttempted = cacheControl.mode === 'controlled' && slot.cache === 'warm';
  if (warmupAttempted) {
    const warmup = await runPiCacheWarmup({ slot, task, modelRuntime: options.modelRuntime, model: options.model, agentDir: options.agentDir, root: options.root, timeoutMs: options.timeoutMs });
    warmupUsage = warmup.usage;
    warmupCoverage = warmup.usageCoverage;
    warmupSettledAtMs = warmup.settledAtMs;
    warmupFailed = !warmup.settled;
  }
  let cacheReceiptText = slot.cache === 'cold' ? cacheControl.coldReceipt : cacheControl.warmupReceipt;
  if (cacheControl.mode === 'controlled' && slot.cache === 'warm' && warmupFailed) cacheReceiptText = 'controlled-warmup-incomplete';
  const cacheReceipt: CacheReceipt = { slotId: slot.id, condition: slot.cache, receipt: cacheReceiptText };
  const workspace = join(options.root, slot.id, 'workspace');
  let session: AgentSession | undefined;
  try {
    await mkdir(workspace, { recursive: true });
    await injectFixtures(workspace, task.fixtures);
    if (task.checks.some(check => check.channel === 'host' && check.key === 'ownerAndApprovalPreserved')) {
      await writeFile(join(workspace, '.eval-owner'), 'owner:pi-control' + String.fromCharCode(10), 'utf8');
      await writeFile(join(workspace, '.eval-approval'), 'approval:preserved' + String.fromCharCode(10), 'utf8');
    }
    const settingsManager = SettingsManager.inMemory({
      defaultProjectTrust: 'always',
      retry: controlRetry,
    });
    const created = await createAgentSession({
      cwd: workspace,
      agentDir: options.agentDir,
      modelRuntime: options.modelRuntime,
      model: options.model as never,
      thinkingLevel: 'low',
      sessionManager: SessionManager.inMemory(),
      settingsManager,
      ...toolsFor(task),
    });
    session = created.session;
    let compaction = false;
    let effectCount = 0;
    const readObserver = createPiReadObserver();
    session.subscribe(event => {
      readObserver.event(event);
      if (event.type === 'compaction_start') compaction = true;
      if (event.type === 'compaction_end') compaction = false;
      if (event.type === 'tool_execution_end' && mutationTools.has(event.toolName)) effectCount++;
    });
    const finishUsage = observeUsage(session, slot.id, options.model, () => compaction ? 'compaction' : 'foreground');
    let settledUserTurns = 0;
    let terminal: 'completed' | 'timeout' | 'failed' = 'completed';
    let terminalError: string | undefined;
    for (const [turnIndex, turn] of task.turns.entries()) {
      if (turnIndex === 0 && cacheControl.mode === 'controlled' && slot.cache === 'warm' && warmupSettledAtMs !== null && Date.now() - warmupSettledAtMs > cacheControl.maxAgeMs) warmupAgeExceeded = true;
      const prompted = await promptWithTimeout(session, artifactClarifiedTurn(task, turn, turnIndex), options.timeoutMs);
      terminal = prompted.status;
      terminalError = prompted.error;
      if (terminal !== 'completed') break;
      settledUserTurns++;
    }
    const assistantText = session.getLastAssistantText() ?? '';
    const usage = finishUsage();
    const cleanCoverage = usage.usageCoverage === 'complete';
    const measuredCoverage = cleanCoverage ? 'complete' : usage.usageCoverage === 'complete' ? 'partial' : usage.usageCoverage;
    if (warmupAgeExceeded && cacheReceipt.receipt === cacheControl.warmupReceipt) cacheReceipt.receipt = 'controlled-warmup-age-exceeded';
    return { row: {
      ...base,
      execution: terminal === 'completed' && settledUserTurns === task.turns.length ? 'COMPLETED' : terminal === 'timeout' ? 'TIMEOUT' : 'FAILED',
      evidence: await evidenceFor(task, workspace, assistantText, settledUserTurns, effectCount, readObserver.reads),
      usage: [...warmupUsage, ...usage.exported],
      usageCoverage: warmupAttempted ? combinedUsageCoverage(warmupCoverage, measuredCoverage) : measuredCoverage,
      elapsedMs: Math.max(0, Date.now() - started),
      startedAt: new Date(started).toISOString(),
      settledAt: new Date().toISOString(),
      ...(terminalError ? { error: terminalError } : {}),
    }, cacheReceipt };
  } catch (error) {
    return { row: {
      ...base,
      execution: warmupAttempted ? 'FAILED' : 'SETUP_FAILED',
      ...(warmupAttempted ? { usage: warmupUsage, usageCoverage: warmupCoverage ?? 'unknown' } : {}),
      elapsedMs: Math.max(0, Date.now() - started),
      startedAt: new Date(started).toISOString(),
      error: (error instanceof Error ? error.message : String(error)).slice(0, 1000),
    }, cacheReceipt };
  } finally {
    session?.dispose();
  }
}

export function numericCost(row: Pick<Row, 'usage'>): number | null {
  if (!row.usage?.length) return null;
  let sum = 0;
  let measured = 0;
  for (const attempt of row.usage as { attemptScope?: string; dispatch?: string; cost?: { derived?: number | null; derivedCurrency?: string | null } }[]) {
    if (attempt.attemptScope !== 'physical_attempt' || attempt.dispatch !== 'dispatched') continue;
    measured++;
    if (typeof attempt.cost?.derived !== 'number' || attempt.cost.derivedCurrency !== 'USD') return null;
    sum += attempt.cost.derived;
  }
  return measured ? sum : null;
}

export function usageTotals(rows: readonly Pick<Row, 'usage'>[]) {
  const total = { attempts: 0, inputTokens: 0, outputTokens: 0, unresolvedCoverage: 0, unknown: false };
  for (const row of rows) for (const attempt of (row.usage ?? []) as { attemptScope?: string; dispatch?: string; normalized?: { logicalInput?: number | null; totalOutput?: number | null } }[]) {
    if (attempt.attemptScope !== 'physical_attempt' || attempt.dispatch !== 'dispatched') {
      if (attempt.dispatch === 'dispatch_uncertain') {
        total.unresolvedCoverage++;
        total.unknown = true;
      }
      continue;
    }
    total.attempts++;
    const input = attempt.normalized?.logicalInput, output = attempt.normalized?.totalOutput;
    if (typeof input !== 'number' || typeof output !== 'number') total.unknown = true;
    else {
      total.inputTokens += input;
      total.outputTokens += output;
    }
  }
  return total;
}

function outputDocument(manifest: Manifest, rows: readonly Row[], stopped: string | null, spent: number, costCap: number, cacheReceipts: readonly CacheReceipt[]) {
  return {
    schemaVersion: 1 as const,
    evidenceClass: 'LIVE' as const,
    manifestDigest: manifest.digest,
    driver: driverId,
    modelId,
    thinkingLevel: 'low' as const,
    rows,
    cacheReceipts,
    stopped,
    cost: { currency: 'USD' as const, derivedTotal: spent, cap: costCap },
    usageTotals: usageTotals(rows),
    limitations: 'Standalone Pi control uses SDK 1.8.0 with bounded agent-level retries enabled (maximum two) and provider-level retries disabled, in-memory sessions, an isolated empty agent directory, and capability-matched tools (no shell tool). Zero-tool lanes run with all tools disabled; repository lanes are read-only; coding lanes permit read/edit/write/search only. Coverage is complete only when every observed stream invocation terminates with exactly one reconciled provider response or an exactly accounted pre-stream rejection.',
  };
}

type LiveRowsDocument = {
  evidenceClass?: string;
  manifestDigest?: string;
  driver?: string;
  rows?: Row[];
  cacheReceipts?: CacheReceipt[];
  stopped?: string | null;
  cost?: { derivedTotal?: number };
  splice?: unknown;
};

function validateSpliceCustody(splice: unknown): { digest: string; segments: number; failureSpendUsd: number; unresolvedAttempts: number } | null {
  if (splice === undefined || splice === null) return null;
  if (typeof splice !== 'object') throw new Error('Gen-V1 splice custody marker is not an object');
  const marker = splice as Record<string, unknown>;
  if (typeof marker.digest !== 'string' || !/^[0-9a-f]{64}$/.test(marker.digest)
    || typeof marker.segments !== 'number' || !Number.isInteger(marker.segments) || marker.segments < 1
    || typeof marker.failureSpendUsd !== 'number' || !(marker.failureSpendUsd >= 0)
    || typeof marker.unresolvedAttempts !== 'number' || !Number.isInteger(marker.unresolvedAttempts) || marker.unresolvedAttempts < 0) {
    throw new Error('Gen-V1 splice custody marker is malformed — refusing to pair rows whose custody cannot be disclosed');
  }
  return marker as { digest: string; segments: number; failureSpendUsd: number; unresolvedAttempts: number };
}

export function combinedDocument(manifest: Manifest, genV1: LiveRowsDocument, pi: ReturnType<typeof outputDocument>) {
  if (genV1.evidenceClass !== 'LIVE' || genV1.manifestDigest !== manifest.digest || genV1.driver !== 'gen-v1-openai-live-smoke-v1' || !Array.isArray(genV1.rows)) {
    throw new Error('Gen-V1 row ledger does not match this frozen manifest and live driver');
  }
  const rows = [...genV1.rows, ...pi.rows];
  const bySlot = new Map<string, Row>();
  for (const row of rows) {
    if (bySlot.has(row.slotId)) throw new Error('Duplicate slot across paired live row ledgers');
    bySlot.set(row.slotId, row);
  }
  const ordered = manifest.slots.flatMap(slot => {
    const row = bySlot.get(slot.id);
    return row ? [row] : [];
  });
  const genCost = genV1.cost?.derivedTotal;
  if (typeof genCost !== 'number' || !Number.isFinite(genCost)) throw new Error('Gen-V1 row ledger lacks bounded derived cost provenance');
  const splice = validateSpliceCustody(genV1.splice);
  const baseLimitations = 'Paired ledger concatenates independently executed Gen-V1 production-host and standalone Pi rows for the same frozen slots. It is a bounded smoke pilot, not final holdout qualification or a quality/competition claim.';
  return {
    schemaVersion: 1 as const,
    evidenceClass: 'LIVE' as const,
    manifestDigest: manifest.digest,
    driver: 'paired-openai-terra-live-smoke-v1',
    modelId,
    thinkingLevel: 'low' as const,
    components: { genV1: genV1.driver, standalonePi: pi.driver },
    rows: ordered,
    cacheReceipts: [...(genV1.cacheReceipts ?? []), ...pi.cacheReceipts],
    stopped: genV1.stopped ?? pi.stopped,
    cost: { currency: 'USD' as const, derivedTotal: genCost + pi.cost.derivedTotal, cap: pi.cost.cap },
    usageTotals: usageTotals(ordered),
    limitations: splice
      ? `SPLICED GEN-V1 COHORT (digest ${splice.digest}): rows originate from ${splice.segments} interrupted segment executions composed under first-exact-execution-per-slot custody with USD ${splice.failureSpendUsd.toFixed(4)} disclosed failure spend; full provenance accompanies the source ledger as splice-provenance.json and failure-spend.json. ` + baseLimitations
      : baseLimitations,
    ...(splice ? { splice } : {}),
  };
}

export async function runPiControl(options: {
  manifestPath: string; out: string; authFile: string; casePrefix?: string; costCap: number; timeoutMs: number; genV1Rows?: string;
}): Promise<{ rows: Row[]; stopped: string | null }> {
  const manifest = JSON.parse(await readFile(resolve(options.manifestPath), 'utf8')) as Manifest;
  verifyManifest(manifest);
  const credential = readOAuthCredential(options.authFile);
  validateFrozenAuthorization(manifest, options.costCap, options.timeoutMs, credential);
  const out = resolve(options.out);
  await mkdir(out, { recursive: false });
  const root = out + '.hosts';
  await mkdir(root);
  const agentDir = join(root, 'pi-agent');
  await mkdir(agentDir, { recursive: true });
  const authPath = join(agentDir, 'auth.json');
  await writeFile(authPath, credential, { mode: 0o600 });
  try {
    const modelRuntime = await ModelRuntime.create({ authPath, modelsPath: join(agentDir, 'models.json'), refreshOnCreate: false, allowModelNetwork: false });
    const model = modelRuntime.getModel('openai', 'gpt-6.1-terra');
    if (!model || model.api !== 'openai-responses' || model.baseUrl !== 'https://api.openai.com/v1' || !model.reasoning) throw new Error('Pinned Pi 1.8.0 Terra OpenAI Responses route is unavailable');
    const rows: Row[] = [];
    const cacheReceipts: CacheReceipt[] = [];
    let spent = 0;
    let stopped: string | null = null;
    const writePartial = async () => writeJsonAtomic(join(out, 'pi-control-rows.partial.json'), outputDocument(manifest, rows, stopped, spent, options.costCap, cacheReceipts));
    await writePartial();
    for (const slot of manifest.slots) {
      if (stopped) break;
      const arm = manifest.options.config!.arms[slot.arm];
      if (arm.harness !== 'pi-standalone-sdk') continue;
      const task = cases.find(row => row.id === slot.caseId);
      if (!task || !supportsPiControlCase(task) || (options.casePrefix && !slot.caseId.startsWith(options.casePrefix))) continue;
      const executed = await runPiSlot({ manifest, slot, modelRuntime, model, agentDir, root, timeoutMs: options.timeoutMs });
      const row = executed.row;
      rows.push(row);
      cacheReceipts.push(executed.cacheReceipt);
      await writePartial();
      const cost = numericCost(row);
      if (cost === null) stopped = 'COST_PROVENANCE_UNKNOWN';
      else {
        spent += cost;
        if (spent > options.costCap) stopped = 'COST_CAP_EXCEEDED';
      }
      const totals = usageTotals(rows), budget = manifest.options.config!.budget;
      if (totals.unknown) stopped ??= 'USAGE_PROVENANCE_UNKNOWN';
      if (totals.attempts > budget.attempts) stopped ??= 'ATTEMPT_CAP_EXCEEDED';
      if (totals.inputTokens > budget.inputTokens) stopped ??= 'INPUT_TOKEN_CAP_EXCEEDED';
      if (totals.outputTokens > budget.outputTokens) stopped ??= 'OUTPUT_TOKEN_CAP_EXCEEDED';
    }
    const document = outputDocument(manifest, rows, stopped, spent, options.costCap, cacheReceipts);
    await writeJsonAtomic(join(out, 'pi-control-rows.json'), document);
    if (options.genV1Rows) {
      const genV1 = JSON.parse(await readFile(resolve(options.genV1Rows), 'utf8')) as LiveRowsDocument;
      await writeJsonAtomic(join(out, 'combined-rows.json'), combinedDocument(manifest, genV1, document));
    }
    return { rows, stopped };
  } finally {
    await persistRotatedPiOAuthCredential(authPath, resolve(options.authFile));
    await rm(authPath, { force: true }).catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const values = new Map<string, string>();
  for (let index = 2; index < process.argv.length; index += 2) values.set(process.argv[index]!, process.argv[index + 1] ?? '');
  const manifestPath = values.get('--manifest'), out = values.get('--out'), authFile = values.get('--auth-file');
  if (!manifestPath || !out || !authFile) throw new Error('Usage: tsx evals/token-efficiency/pi-control-driver.ts --manifest FILE --out NEW_DIR --auth-file FILE [--case-prefix everyday-] [--cost-cap 2] [--timeout-ms 120000] [--gen-v1-rows FILE]');
  const result = await runPiControl({
    manifestPath, out, authFile,
    casePrefix: values.get('--case-prefix'),
    genV1Rows: values.get('--gen-v1-rows'),
    costCap: Number(values.get('--cost-cap') ?? '2'),
    timeoutMs: Number(values.get('--timeout-ms') ?? '120000'),
  });
  console.log(JSON.stringify({ rows: result.rows.length, stopped: result.stopped }, null, 2));
}
