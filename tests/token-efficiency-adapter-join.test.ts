import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { NativeAttemptUsageV1, RunContext, RuntimeAdapter, RuntimeCallbacks, StartRun } from '../packages/contracts/index.ts';
import * as cursor from '../packages/runtime-official/cursor.ts';
import { createOfficialRuntime } from '../packages/runtime-official/index.ts';
import type { DriverContext, OfficialDriver, WireInput } from '../packages/runtime-official/internal.ts';
import { createPiRuntime } from '../packages/runtime-pi/index.ts';
import * as processTree from '../packages/runtime-pi/process-tree.ts';
import { createRuntime } from '../packages/runtime/index.ts';

vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>() }));

const owner: RunContext = { threadId: 'fixture-thread', runId: 'fixture-run', epoch: 3 };
const run: StartRun = { ...owner, inputId: 'input', prompt: 'Fixture task', resources: [], sessionPath: null, modelId: 'openai/fixture-model' };
const receipt: NativeAttemptUsageV1 = {
  attemptId: 'fixture-attempt', phase: 'foreground', attemptScope: 'physical_attempt', dispatch: 'dispatched',
  source: 'provider_response', outcome: 'completed', format: 'openai-responses', measurementRef: 'fixture-receipt',
  raw: { input: 10, output: 2, cacheRead: 0, cacheWrite: null, reasoning: null, reportedCost: null }, pricing: null,
};
const temporary: string[] = [];
async function storage() {
  const root = await mkdtemp(join(tmpdir(), 'gen-v1-attempt-join-'));
  temporary.push(root);
  return root;
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true, maxRetries: 5 })));
});

function adapter() {
  let configured: RuntimeCallbacks | undefined;
  const value: RuntimeAdapter = {
    configure: callbacks => { configured = callbacks; }, models: async () => [], start: async () => {}, followUp: async () => {},
    cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {},
  };
  return { value, native: () => configured?.onNativeAttemptUsage };
}

it('joins only a current router-owned private adapter and leaves observation absent by default', async () => {
  const pi = adapter(), official = adapter();
  const runtime = createRuntime({ dataDir: await storage() }, { pi: () => pi.value, official: () => official.value });
  const onEvent = vi.fn(), onNativeAttemptUsage = vi.fn(() => { throw new Error('offline observer failed'); });
  try {
    runtime.configure({ onEvent, onTool: async () => null });
    expect(pi.native()).toBeUndefined();
    expect(official.native()).toBeUndefined();
    runtime.configure({ onEvent, onTool: async () => null, onNativeAttemptUsage });
    await runtime.start(run);
    const active = pi.native();
    expect(active).toBeTypeOf('function');
    official.native()?.(owner, receipt);
    active?.({ ...owner, runId: 'stale' }, receipt);
    active?.({ ...owner, epoch: owner.epoch - 1 }, receipt);
    expect(onNativeAttemptUsage).not.toHaveBeenCalled();
    expect(() => active?.(owner, receipt)).not.toThrow();
    expect(onNativeAttemptUsage).toHaveBeenCalledExactlyOnceWith(owner, receipt);
    await runtime.cancel(owner);
    active?.(owner, receipt);
    expect(onNativeAttemptUsage).toHaveBeenCalledOnce();
    expect(onEvent).not.toHaveBeenCalled();
  } finally { await runtime.dispose(); }
});

it('enables Pi private IPC only when requested and rejects unowned or malformed usage', async () => {
  const child = Object.assign(new EventEmitter(), {
    connected: true, exitCode: null, signalCode: null,
    send: vi.fn((message: { requestId: string; command: string }, callback: (error: Error | null) => void) => {
      queueMicrotask(() => {
        child.emit('message', { type: 'response', requestId: message.requestId, value: null });
        callback(null);
      });
      return true;
    }),
  });
  vi.spyOn(childProcess, 'spawn').mockReturnValue(child as unknown as childProcess.ChildProcess);
  vi.spyOn(processTree, 'terminateProcessTree').mockImplementation(async () => { child.emit('exit', 0, null); });
  const runtime = createPiRuntime({ dataDir: await storage() });
  const onEvent = vi.fn(), onNativeAttemptUsage = vi.fn();
  runtime.configure({ onEvent, onTool: async () => null, onNativeAttemptUsage });
  try {
    await runtime.start(run);
    expect(child.send.mock.calls.find(([frame]) => frame.command === 'start')?.[0]).toMatchObject({ measureAttemptUsage: true });
    const bound = { ...receipt, providerId: 'openai', modelId: run.modelId };
    const ipc = { type: 'usage.attempt', ctx: owner, attemptUsage: bound };
    child.emit('message', { ...ipc, ctx: { ...owner, epoch: owner.epoch - 1 } });
    child.emit('message', { ...ipc, attemptUsage: { ...bound, providerId: 'foreign-provider' } });
    child.emit('message', { ...ipc, attemptUsage: { ...bound, modelId: 'openai/foreign-model' } });
    child.emit('message', { ...ipc, attemptUsage: { ...bound, accountId: 'foreign-account' } });
    child.emit('message', { ...ipc, attemptUsage: { ...bound, raw: { ...bound.raw, input: 'forged' } } });
    expect(onNativeAttemptUsage).not.toHaveBeenCalled();
    child.emit('message', ipc);
    expect(onNativeAttemptUsage).toHaveBeenCalledExactlyOnceWith(owner, receipt);
    await runtime.cancel(owner);
    child.emit('message', ipc);
    expect(onNativeAttemptUsage).toHaveBeenCalledOnce();
    expect(onEvent.mock.calls.some(([event]) => event.type === 'usage.attempt')).toBe(false);
  } finally { await runtime.dispose(); }
});

it('joins native official receipts only for the current durable wire', async () => {
  let driverContext: DriverContext | undefined, submitted: WireInput | undefined;
  let observe: Parameters<typeof cursor.openCursor>[4];
  const driver: OfficialDriver = {
    models: [], submit: async input => { submitted = input; }, compact: async () => {}, close: async () => {},
  };
  vi.spyOn(cursor, 'openCursor').mockImplementation(async (context, _spawn, _model, _maintenance, callback) => {
    driverContext = context;
    observe = callback;
    context.ready(driver);
    return driver;
  });
  const runtime = createOfficialRuntime({ dataDir: await storage(), modelOnly: true });
  const onNativeAttemptUsage = vi.fn(), onEvent = vi.fn();
  runtime.configure({ onEvent, onTool: async () => null, onNativeAttemptUsage });
  const aggregate: NativeAttemptUsageV1 = {
    ...receipt, attemptScope: 'unresolved', dispatch: 'dispatch_uncertain', source: 'sdk_session_aggregate', format: 'unknown',
  };
  try {
    await runtime.start({ ...run, modelId: 'cursor-sdk/fixture-model' });
    expect(observe).toBeTypeOf('function');
    expect(submitted).toBeDefined();
    const wireId = submitted!.uuid;
    observe?.({ ...aggregate, wireId: 'foreign-wire' });
    observe?.({ ...aggregate, wireId });
    expect(onNativeAttemptUsage).not.toHaveBeenCalled();
    await driverContext!.observed(wireId);
    observe?.({ ...aggregate, wireId });
    expect(onNativeAttemptUsage).toHaveBeenCalledExactlyOnceWith(owner, aggregate);
    await runtime.cancel(owner);
    observe?.({ ...aggregate, wireId });
    expect(onNativeAttemptUsage).toHaveBeenCalledOnce();
    expect(onEvent.mock.calls.some(([event]) => event.type === 'usage.attempt' || event.type === 'usage-evidence')).toBe(false);
  } finally { await runtime.dispose(); }
});
