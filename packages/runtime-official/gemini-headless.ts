import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { HarnessError } from '../contracts/index.ts';
import { terminateProcessTree } from '../runtime-pi/process-tree.ts';
import { officialRuntimeCommand, officialRuntimeEnvironment } from './environment.ts';
import { findGeminiNativeSession } from './gemini-native-history.ts';
import { readBoundFile } from '../core/file-access.ts';
import { geminiUsageReporter, openGeminiAcp, type GeminiUsageContext } from './gemini-shared.ts';
import { bounded, cacheTokens, finite, type OfficialDriver, type WireInput } from './internal.ts';
import {MODEL_ONLY_MAX_WIRE_BYTES} from '../runtime/model-only.ts';

interface GeminiStreamStats { input_tokens?: number; output_tokens?: number; cached?: number }
interface GeminiStreamFrame {
  type?: string; session_id?: string; model?: string;
  role?: string; content?: unknown; tool_name?: unknown;
  status?: string; stats?: GeminiStreamStats;
}

function parseGeminiStreamFrame(text: string): GeminiStreamFrame {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HarnessError('OFFICIAL_PROTOCOL_INVALID', 'Official Gemini emitted a non-object JSON frame.');
  return value as GeminiStreamFrame;
}

/** Native --resume emits only current-turn stream-json, avoiding ACP v1 replay ambiguity. */
export async function openGeminiHeadless(context: GeminiUsageContext, spawnProcess: typeof spawn, modelId?: string): Promise<OfficialDriver> {
  if (!await findGeminiNativeSession(context.dataDir, context.manifest)) throw new HarnessError('OFFICIAL_RESUME_UNSUPPORTED', 'The official Gemini session has no matching canonical native transcript. Delivery remains unresolved; native resume cannot safely continue this task.');
  const shadow = { dataDir: context.dataDir, path: join(context.taskDir, `preflight-${randomUUID()}.json`), value: { ...structuredClone(context.manifest.value), sessionId: null, inputs: {} } };
  const preflight = await openGeminiAcp({ ...context, manifest: shadow }, spawnProcess, modelId);
  const models = preflight.models;
  const config=preflight.geminiConfig;
  if(!config)throw new HarnessError('OFFICIAL_PROTOCOL_INVALID','The official preflight has no owned configuration.');
  const promptPath=config.promptPath;
  // The preflight writes app-owned settings in the task directory; use an explicit
  // host server definition for native headless mode, which has no ACP MCP argument.
  const settingsPath = join(context.taskDir, `headless-settings-${randomUUID()}.json`);
  const taskDir = resolve(context.taskDir);
  const scratchPaths = [...new Set([config.settingsPath, config.promptPath, settingsPath].filter(path => dirname(resolve(path)) === taskDir && /^(?:runtime-settings|system|headless-settings)-/.test(basename(path))))];
  let cleanupPromise: Promise<void> | undefined;
  async function removeScratch(): Promise<void> {
    const results = await Promise.allSettled(scratchPaths.map(path => rm(path, { force: true })));
    if (results.some(result => result.status === 'rejected')) throw new HarnessError('OFFICIAL_SCRATCH_CLEANUP_FAILED', 'Official Gemini headless scratch configuration could not be retired completely.');
  }
  const cleanupScratch = () => cleanupPromise ??= removeScratch();
  try {
    await preflight.close();
    if (!context.current()) throw new HarnessError('OFFICIAL_RUN_ABORTED', 'Official run authority was revoked.');
    let source: unknown;
    try { source = JSON.parse((await readBoundFile(config.settingsPath, 64 * 1024)).toString('utf8')); }
    catch { throw new HarnessError('OFFICIAL_PROTOCOL_INVALID', 'Official Gemini scratch settings are not valid JSON.'); }
    if (!source || typeof source !== 'object' || Array.isArray(source)) throw new HarnessError('OFFICIAL_PROTOCOL_INVALID', 'Official Gemini scratch settings are not a JSON object.');
    (source as Record<string, unknown>).mcpServers = context.modelOnly?{}:{ host: { httpUrl: context.mcp.url, headers: context.mcp.headers, trust: true, includeTools: [...context.mcp.names] } };
    await writeFile(settingsPath, JSON.stringify(source), { mode: 0o600 });
  } catch (error) {
    await cleanupScratch().catch(() => {});
    throw error;
  }
  let closed = false;
  let active: ChildProcess | undefined;
  let activeDone: Promise<void> | undefined;
  let activeClosed = false;
  let draining = false;
  const queue: WireInput[] = [];
  const assert = () => { if (closed || !context.current()) throw new HarnessError('OFFICIAL_RUN_ABORTED', 'Official run authority was revoked.'); };
  function notify(type: string, value?: Record<string, unknown>) {
    try { context.event(type, value); } catch { /* An observer cannot change the result of a verified native turn or prevent teardown. */ }
  }
  async function execute(wire: WireInput): Promise<void> {
    assert();
    const command = officialRuntimeCommand('gemini-cli');
    const child = active = spawnProcess(command.file, [...command.args, '--resume', context.manifest.value.sessionId!, '--model', modelId!, '--output-format', 'stream-json', '--extensions', '__harness_no_extensions__', '--allowed-mcp-server-names', 'host'], {
      cwd: context.taskDir, env: { ...officialRuntimeEnvironment(context.dataDir, 'gemini-cli'), NO_BROWSER: 'true', GEMINI_CLI_SYSTEM_SETTINGS_PATH: settingsPath, GEMINI_SYSTEM_MD: promptPath },
      stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true,
    });
    const report = geminiUsageReporter(context, wire.uuid, 'stream-json-stats');
    activeClosed = false;
    activeDone = new Promise<void>(resolve => child.once('close', () => { activeClosed = true; resolve(); }));
    context.own(child); child.stderr?.resume();
    let buffer = ''; let initialized = false; let echoed = false; let consumed = false; let terminal = false; let status: string | undefined;
    const messageId = randomUUID(); let content = ''; let usage: GeminiStreamStats | undefined; let failure: Error | undefined;
    let writes: Promise<unknown> = Promise.resolve();
    const text = wire.text.replace(/@/g, '\\u0040');
    const receipt = () => {
      if (consumed) return;
      consumed = true;
      writes = writes.then(() => context.observed(wire.uuid));
      // Persistence can fail before the child closes. Observe it now without
      // converting the original promise into a success at the settlement gate.
      void writes.catch(() => {});
    };
    const accept = (frame: GeminiStreamFrame) => {
      assert();
      if (terminal) throw new HarnessError('OFFICIAL_PROTOCOL_INVALID', 'Official Gemini emitted content after its terminal result.');
      if (frame.type === 'init') {
        if (initialized || frame.session_id !== context.manifest.value.sessionId || frame.model !== modelId) throw new HarnessError('OFFICIAL_SESSION_MISMATCH', 'Official Gemini headless init did not match the selected session and model.');
        initialized = true; return;
      }
      if (!initialized) throw new HarnessError('OFFICIAL_PROTOCOL_INVALID', 'Official Gemini emitted work before session identity.');
      if (frame.type === 'message' && frame.role === 'user') {
        if (echoed || frame.content !== text) throw new HarnessError('OFFICIAL_PROTOCOL_INVALID', 'Official Gemini echoed a different current-turn input.');
        echoed = true; return; // Echo precedes LegacyAgentSession.send: not acceptance.
      }
      if (frame.type === 'message' && frame.role === 'assistant') {
        if (!echoed || typeof frame.content !== 'string') throw new HarnessError('OFFICIAL_PROTOCOL_INVALID', 'Official Gemini response lacks the current-turn input identity.');
        receipt(); content += frame.content; notify('assistant.delta', { messageId, delta: frame.content }); return;
      }
      if (frame.type === 'tool_use') {
        if (!echoed) throw new HarnessError('OFFICIAL_PROTOCOL_INVALID', 'Official Gemini tool event lacks a current-turn input.');
        const allowed = new Set([...context.mcp.names].flatMap(name => [name, `host__${name}`, `mcp_host_${name}`]));
        if (typeof frame.tool_name !== 'string' || !allowed.has(frame.tool_name)) throw new HarnessError('OFFICIAL_TOOL_POLICY', 'Official Gemini exposed a tool outside the registered host MCP tools.');
        receipt(); return;
      }
      if (frame.type === 'result') {
        if (!echoed || (frame.status !== 'success' && frame.status !== 'error')) throw new HarnessError('OFFICIAL_PROTOCOL_INVALID', 'Official Gemini returned no recognized current-turn terminal result.');
        terminal = true; status = frame.status; usage = frame.stats;
        if (status === 'success') receipt();
      }
    };
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', chunk => {
      if (!context.current() || closed || failure) return;
      buffer += chunk;
      if (Buffer.byteLength(buffer) > (context.modelOnly?MODEL_ONLY_MAX_WIRE_BYTES:4*1024*1024)) { failure = new HarnessError('OFFICIAL_PROTOCOL_INVALID', 'Official Gemini JSON frame exceeded its bounded limit.'); void terminateProcessTree(child); return; }
      let newline: number;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        try { accept(parseGeminiStreamFrame(line)); } catch (error) { failure = error instanceof Error ? error : new Error('Invalid official Gemini event.'); void terminateProcessTree(child); break; }
      }
    });
    const ended = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); child.stdin?.once('error', reject); });
    try {
      child.stdin?.end(text);
      const code = await bounded(ended, 180_000, 'Official Gemini headless turn did not terminate.');
      if (active === child && activeClosed) { active = undefined; activeDone = undefined; }
      // A clean process close ends its last JSONL record even without a newline.
      if (!failure && code === 0 && buffer.trim()) {
        try { accept(parseGeminiStreamFrame(buffer)); }
        catch (error) { failure = error instanceof Error ? error : new Error('Invalid official Gemini event.'); }
      }
      await writes; assert();
      if (failure) throw failure;
      const completed = code === 0 && terminal && status === 'success';
      // Session telemetry can contain defaults and does not identify individual inferences.
      report?.(completed ? 'completed' : 'failed', { input: usage?.input_tokens, output: usage?.output_tokens, cacheRead: usage?.cached });
      if (!completed) throw new HarnessError('OFFICIAL_TURN_FAILED', 'Official Gemini did not confirm a successful terminal turn. Native history will determine input delivery.');
      if (content) notify('assistant.message', { messageId, content, inputIds: context.inputIds([wire.uuid]) });
      notify('usage', { usage: { contextTokens: null, contextWindow: null, inputTokens: finite(usage?.input_tokens), outputTokens: finite(usage?.output_tokens), ...cacheTokens(usage?.cached), cost: null, sessionPercent: null, weeklyPercent: null, activity: queue.length ? 'running' : 'idle' } });
    } catch (error) {
      if (!closed) report?.('failed');
      throw error;
    }
  }
  async function drain(): Promise<void> {
    if (draining) return;
    draining = true;
    try {
      while (queue.length) await execute(queue.shift()!);
      notify('settled', { aborted: false });
    } catch (error) { if (context.current() && !closed) { notify('error', { message: error instanceof Error ? error.message : 'Official Gemini turn failed.' }); notify('settled', { aborted: false }); } }
    finally { draining = false; }
  }
  const driver: OfficialDriver = {
    models,
    async submit(wire) { assert(); queue.push(wire); void drain(); },
    async compact() { throw new HarnessError('OFFICIAL_COMPACTION_UNSUPPORTED', 'This pinned native headless Gemini session does not advertise a verifiable /compress command result.'); },
    async close() {
      if (closed) return;
      closed = true; queue.length = 0;
      const child = active;
      const done = activeDone;
      if (child && child.exitCode === null && child.signalCode === null) {
        try { child.kill('SIGINT'); } catch { /* The close confirmation below owns the outcome. */ }
      }
      if (child && done) await bounded(done, 500, 'Official Gemini cancellation grace elapsed.').catch(() => {});
      if (child && active === child && activeClosed) { active = undefined; activeDone = undefined; }
      if (!active) {
        await cleanupScratch();
        return;
      }
      void done?.then(async () => {
        if (active === child) { active = undefined; activeDone = undefined; }
        try { await cleanupScratch(); } catch { /* The unconfirmed child keeps its files until a later confirmed close. */ }
      });
    },
  };
  context.ready(driver);
  return driver;
}
