import type { ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { officialRuntimeHome } from '../packages/runtime-official/environment.ts';
import { openGemini } from '../packages/runtime-official/gemini.ts';
import type { DriverContext, OfficialDriver } from '../packages/runtime-official/internal.ts';
import { openManifest, saveManifest } from '../packages/runtime-official/manifest.ts';

const directories: string[] = [];
const closes: (() => Promise<void>)[] = [];
const sessionId = '12345678-abcd-4000-8000-123456789000';
const input = (uuid: string) => ({ uuid, text: 'private fixture prompt', inputIds: ['synthetic-input'] });
const rawUnknown = { input: null, output: null, cacheRead: null, cacheWrite: null, reasoning: null, reportedCost: null };

afterEach(async () => {
  await Promise.allSettled(closes.splice(0).map(close => close()));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

function transport() {
  const prompts: number[] = [];
  const processes: ReturnType<typeof createProcess>[] = [];
  function createProcess(args: string[]) {
    const child = new EventEmitter() as ChildProcess;
    const stdout = new PassThrough();
    let stdinText = '';
    const emit = (value: unknown) => stdout.write(JSON.stringify(value) + '\n');
    const reply = (id: number, result: unknown) => emit({ jsonrpc: '2.0', id, result });
    const acp = args.includes('--acp');
    function exit(code: number) {
      if (child.exitCode !== null) return;
      Object.assign(child, { exitCode: code });
      child.emit('exit', code, null);
      stdout.end();
      child.emit('close', code, null);
    }
    const stdin = new Writable({
      write(chunk, _encoding, done) {
        if (acp) {
          for (const line of chunk.toString().trim().split('\n')) {
            const request = JSON.parse(line) as { id: number; method: string };
            if (request.method === 'initialize') reply(request.id, { protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }] });
            if (request.method === 'authenticate' || request.method === 'session/set_model') reply(request.id, {});
            if (request.method === 'session/new') reply(request.id, { sessionId, models: { availableModels: [{ modelId: 'model', name: 'Model' }] } });
            if (request.method === 'session/prompt') prompts.push(request.id);
          }
        } else stdinText += chunk.toString();
        done();
      },
      final(done) { if (acp) queueMicrotask(() => exit(0)); done(); },
    });
    Object.assign(child, {
      stdout, stdin, stderr: new PassThrough(), exitCode: null, signalCode: null,
      kill() { exit(0); return true; },
    });
    return { child, emit, reply, exit, get stdinText() { return stdinText; } };
  }
  const spawnProcess = vi.fn((_file: string, args: string[]) => {
    const process = createProcess(args);
    processes.push(process);
    return process.child;
  }) as unknown as typeof spawn;
  return { spawnProcess, prompts, processes };
}

async function fixture(resume = false, rejectObserver = false) {
  const dataDir = await mkdtemp(join(tmpdir(), 'gemini-usage-'));
  directories.push(dataDir);
  const home = join(officialRuntimeHome(dataDir, 'gemini-cli'), '.gemini');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }));
  const manifest = await openManifest(dataDir, 'gemini-cli', 'thread', null);
  const taskDir = dirname(manifest.path);
  if (resume) {
    manifest.value.sessionId = sessionId;
    await saveManifest(manifest);
    const projectKey = process.platform === 'win32' ? resolve(taskDir).toLowerCase() : resolve(taskDir);
    const project = join(home, 'tmp', 'fixture');
    await mkdir(join(project, 'chats'), { recursive: true });
    await writeFile(join(home, 'projects.json'), JSON.stringify({ projects: { [projectKey]: 'fixture' } }));
    await writeFile(join(project, '.project_root'), projectKey);
    await writeFile(join(project, 'chats', 'session-fixture-12345678.jsonl'), JSON.stringify({ sessionId, projectHash: createHash('sha256').update(taskDir).digest('hex') }) + '\n');
  }
  const native = transport();
  const events: { type: string; data?: Record<string, unknown> }[] = [];
  const evidence: unknown[] = [];
  let current = true;
  const context: DriverContext & { onAttemptUsage(value: unknown): void } = {
    dataDir, taskDir, manifest, modelOnly: true, mcp: { names: new Set(), url: '', headers: {}, close: async () => {} },
    current: () => current, event: (type, data) => events.push({ type, data }),
    observed: async () => ['synthetic-input'], inputIds: () => ['synthetic-input'],
    own() {}, ready(driver: OfficialDriver) { closes.push(() => driver.close()); },
    onAttemptUsage(value) { evidence.push(value); if (rejectObserver) throw new Error('synthetic observer failure'); },
  };
  const driver = await openGemini(context, native.spawnProcess, 'model');
  return { ...native, driver, evidence, events, revoke() { current = false; } };
}

it('preserves only owned ACP prompt totals and never joins duplicate or context notifications as attempts', async () => {
  const f = await fixture();
  const child = f.processes[0];
  await f.driver.submit(input('host-wire-first'));
  await f.driver.submit(input('host-wire-second'));
  const first = f.prompts[0];
  child.emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'different-session', update: { sessionUpdate: 'usage_update', used: 655, size: 1000 } } });
  child.emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 17, size: 1000 } } });
  expect(f.evidence).toEqual([]);
  const result = { stopReason: 'end_turn', usage: { inputTokens: 30, outputTokens: 4, cachedReadTokens: 12, thoughtTokens: 9, totalTokens: 34, hidden: 'private trace' } };
  child.reply(first, result);
  await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
  child.reply(first, result);
  child.reply(f.prompts[1], { stopReason: 'end_turn', usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 } });
  await vi.waitFor(() => expect(f.events.filter(event => event.type === 'settled')).toHaveLength(1));
  expect(f.evidence).toEqual([
    { wireId: 'host-wire-first', attemptId: expect.any(String), phase: 'unknown', attemptScope: 'unresolved', dispatch: 'dispatch_uncertain', outcome: 'completed', source: 'sdk_session_aggregate', format: 'unknown', raw: { ...rawUnknown, input: 30, output: 4, cacheRead: 12, reasoning: 9 }, measurementRef: 'gemini-cli@0.66.0:acp-prompt' },
    { wireId: 'host-wire-second', attemptId: expect.any(String), phase: 'unknown', attemptScope: 'unresolved', dispatch: 'dispatch_uncertain', outcome: 'completed', source: 'sdk_session_aggregate', format: 'unknown', raw: { ...rawUnknown, input: 2, output: 1 }, measurementRef: 'gemini-cli@0.66.0:acp-prompt' },
  ]);
  expect(new Set(f.evidence.map(value => (value as { attemptId: string }).attemptId)).size).toBe(2);
  expect(f.events.find(event => event.type === 'usage')?.data).toMatchObject({ usage: { contextTokens: 17, contextWindow: 1000, inputTokens: 30, outputTokens: 4 } });
});

it.each(['cancelled', 'failed'] as const)('keeps missing ACP counters unknown on %s without changing settlement', async outcome => {
  const f = await fixture(false, true);
  const child = f.processes[0];
  await f.driver.submit(input('host-wire'));
  if (outcome === 'cancelled') child.reply(f.prompts[0], { stopReason: 'cancelled' });
  else child.emit({ jsonrpc: '2.0', id: f.prompts[0], error: { code: 429, message: 'synthetic retry exhausted' } });
  await vi.waitFor(() => expect(f.events.filter(event => event.type === 'settled')).toEqual([{ type: 'settled', data: { aborted: outcome === 'cancelled' } }]));
  expect(f.evidence).toEqual([expect.objectContaining({ wireId: 'host-wire', attemptScope: 'unresolved', dispatch: 'dispatch_uncertain', outcome, source: 'unavailable', raw: rawUnknown })]);
});

it.each([false, true])('keeps owned headless session stats aggregate even when the turn failed (%s)', async failed => {
  const f = await fixture(true);
  await f.driver.submit(input('host-wire'));
  const child = f.processes[1];
  child.emit({ type: 'init', session_id: sessionId, model: 'model' });
  child.emit({ type: 'message', role: 'user', content: child.stdinText });
  child.emit({ type: 'result', status: failed ? 'error' : 'success', stats: { input_tokens: 41, output_tokens: 3, cached: 0, thought_tokens: 99, total_tokens: 44, models: { model: { input_tokens: 41 } } } });
  child.exit(failed ? 1 : 0);
  await vi.waitFor(() => expect(f.events.some(event => event.type === 'settled')).toBe(true));
  expect(f.evidence).toEqual([{
    wireId: 'host-wire', attemptId: expect.any(String), phase: 'unknown', attemptScope: 'unresolved', dispatch: 'dispatch_uncertain', outcome: failed ? 'failed' : 'completed',
    source: 'sdk_session_aggregate', format: 'unknown', raw: { ...rawUnknown, input: 41, output: 3, cacheRead: 0 }, measurementRef: 'gemini-cli@0.66.0:stream-json-stats',
  }]);
  expect(f.events.some(event => event.type === 'usage')).toBe(!failed);
});

it.each(['foreign-model', 'revoked'] as const)('discards headless stats for a %s owner', async kind => {
  const f = await fixture(true);
  await f.driver.submit(input('host-wire'));
  const child = f.processes[1];
  if (kind === 'revoked') f.revoke();
  child.emit({ type: 'init', session_id: sessionId, model: kind === 'foreign-model' ? 'wrong-model' : 'model' });
  child.emit({ type: 'message', role: 'user', content: child.stdinText });
  child.emit({ type: 'result', status: 'success', stats: { input_tokens: 999 } });
  child.exit(kind === 'foreign-model' ? 1 : 0);
  if (kind === 'foreign-model') {
    await vi.waitFor(() => expect(f.events.some(event => event.type === 'settled')).toBe(true));
    expect(f.evidence).toEqual([expect.objectContaining({ outcome: 'failed', source: 'unavailable', raw: rawUnknown })]);
  } else {
    await f.driver.close();
    expect(f.evidence).toEqual([]);
  }
});
