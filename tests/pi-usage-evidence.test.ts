import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { afterEach, expect, it, vi } from 'vitest';
import type { RuntimeEvent, StartRun } from '../packages/contracts/index.ts';
import { completeExactPhysicalCoverage, observePiAttemptUsage, type PiAttemptUsage } from '../packages/runtime-pi/pi-usage-evidence.ts';

const doubles = vi.hoisted(() => ({ selectModel: vi.fn() }));
vi.mock('../packages/runtime-pi/models.ts', async original => ({
  ...await original<typeof import('../packages/runtime-pi/models.ts')>(),
  selectSubscriptionModel: doubles.selectModel,
}));

const owner = { threadId: 'pi-usage-thread', runId: 'pi-usage-run', epoch: 4 };
type PiStream = AgentSession['agent']['streamFunction'];
type StreamOptions = NonNullable<Parameters<PiStream>[2]>;
type WorkerMessage = { type: string; ctx?: typeof owner; event?: RuntimeEvent; attemptUsage?: Record<string, unknown> };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  try { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); }
  finally { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules(); }
});

async function workerFixture(emitFrames: (model: Parameters<PiStream>[0], options: StreamOptions) => Promise<void>) {
  vi.resetModules();
  const sdk = await import('@earendil-works/pi-coding-agent');
  const dir = await mkdtemp(join(tmpdir(), 'harness-pi-usage-'));
  const runtime = await sdk.ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
  vi.spyOn(runtime, 'hasConfiguredAuth').mockReturnValue(true);
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Provider network is disabled in this fixture.'));
  const model = runtime.getModels('openai')[0]!;
  const input: StartRun = { ...owner, inputId: 'pi-usage-input', prompt: 'Synthetic', modelId: `${model.provider}/${model.id}`, accountId: 'synthetic-account', sessionPath: null, resources: [] };
  const ipc = new EventEmitter();
  const messages: WorkerMessage[] = [];
  let session: AgentSession | undefined;
  doubles.selectModel.mockReset().mockResolvedValue({ runtime, model, sdk: {
    ...sdk,
    async createAgentSession(options: Parameters<typeof sdk.createAgentSession>[0]) {
      const created = await sdk.createAgentSession({
        ...options,
        settingsManager: sdk.SettingsManager.inMemory({ cacheWarming: 'off', retry: { enabled: false }, compaction: { enabled: false } }),
      });
      session = created.session;
      session.agent.streamFunction = async (currentModel, _context, streamOptions) => {
        await emitFrames(currentModel, streamOptions!);
        const aborted = streamOptions?.signal?.aborted === true;
        const message = {
          role: 'assistant', content: [], api: currentModel.api, provider: currentModel.provider, model: currentModel.id,
          stopReason: aborted ? 'aborted' : 'stop', timestamp: Date.now(),
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        };
        return {
          async *[Symbol.asyncIterator]() {
            yield aborted ? { type: 'error', reason: 'aborted', error: message } : { type: 'done', reason: 'stop', message };
          },
          result: async () => message,
        } as unknown as Awaited<ReturnType<PiStream>>;
      };
      return created;
    },
  } });
  const nativeProcess = process;
  vi.stubGlobal('process', new Proxy(nativeProcess, {
    get(target, property) {
      if (property === 'connected') return true;
      if (property === 'on') return ipc.on.bind(ipc);
      if (property === 'send') return (message: WorkerMessage) => messages.push(message);
      return Reflect.get(target, property, target);
    },
  }));
  cleanups.push(async () => {
    await session?.abort();
    session?.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    expect(network).not.toHaveBeenCalled();
  });
  await import('../packages/runtime-pi/worker.ts');
  return {
    model, messages,
    abort(ctx = owner) { ipc.emit('message', { type: 'command', command: 'abort', requestId: 'stop', ctx }); },
    async run(measureAttemptUsage: boolean) {
      ipc.emit('message', { type: 'command', command: 'start', requestId: 'start', dataDir: dir, input, modelOnly: true, measureAttemptUsage });
      await vi.waitFor(() => expect(messages.some(message => message.event?.type === 'settled')).toBe(true));
      return messages.filter(message => message.type === 'usage.attempt');
    },
  };
}

it('passes one private physical receipt per documented exact response without opaque boundary rows', async () => {
  const fixture = await workerFixture(async (model, options) => {
    const usage = { input_tokens: 1000, output_tokens: 200, input_tokens_details: { cached_tokens: 700, cache_write_tokens: 25 }, output_tokens_details: { reasoning_tokens: 80 } };
    const start = { type: 'response.created', response: { id: 'resp_synthetic', model: model.id, output: ['provider-payload-must-not-leave'] } };
    const body = { type: 'response.completed', response: { id: 'resp_synthetic', model: model.id, usage, output: ['provider-payload-must-not-leave'] } };
    await options.onProviderStreamEvent?.(start, model);
    await options.onProviderStreamEvent?.(body, model);
    await options.onProviderStreamEvent?.(body, model);
  });
  const receipts = await fixture.run(true);
  const physical = receipts.filter(receipt => receipt.attemptUsage?.attemptScope === 'physical_attempt');
  expect(physical).toHaveLength(2);
  expect(physical[0]).toMatchObject({ ctx: owner, attemptUsage: { outcome: 'unknown', dispatch: 'dispatched' } });
  expect(physical[1]).toMatchObject({ ctx: owner, attemptUsage: {
    attemptId: physical[0].attemptUsage?.attemptId, phase: 'foreground', dispatch: 'dispatched', outcome: 'completed',
    providerId: 'openai', modelId: `openai/${fixture.model.id}`, source: 'provider_response', format: 'openai-responses',
    raw: { input: 1000, output: 200, cacheRead: 700, cacheWrite: 25, reasoning: 80, reportedCost: null },
  } });
  expect(physical[1].attemptUsage?.pricing).toMatchObject({ amount: expect.closeTo(0.00785), currency: 'USD' });
  expect(String((physical[1].attemptUsage?.pricing as {version?:string}|undefined)?.version)).toMatch(/^pi-openai-cost-[a-f0-9]{16}$/);
  // Exact pinned-route coverage intentionally omits a synthetic invocation-boundary row once every physical identity is terminal.
  expect(receipts.some(receipt => receipt.attemptUsage?.attemptScope === 'unresolved')).toBe(false);
  expect(JSON.stringify(receipts)).not.toMatch(/provider-payload-must-not-leave|resp_synthetic|synthetic-account/);
  expect(fixture.messages.some(message => message.event?.type === 'usage')).toBe(true);
});

it('does not produce new evidence without the private worker opt-in', async () => {
  const fixture = await workerFixture(async (model, options) => {
    await options.onProviderStreamEvent?.({ type: 'response.completed', response: { id: 'resp_synthetic', model: model.id } }, model);
  });
  expect(await fixture.run(false)).toEqual([]);
});

it('records known failed and later physical responses separately and does not fill missing inputs from session totals', async () => {
  const fixture = await workerFixture(async (model, options) => {
    const send = async (type: string, id: string, usage?: object) => options.onProviderStreamEvent?.({ type, response: { id, model: model.id, usage } }, model);
    await send('response.failed', 'resp_failed_synthetic');
    await send('response.created', 'resp_new_synthetic');
    await send('response.completed', 'resp_new_synthetic', { output_tokens: 0 });
  });
  const activity = (await fixture.run(true)).filter(receipt => receipt.attemptUsage?.attemptScope === 'physical_attempt');
  expect(activity.map(receipt => receipt.attemptUsage?.outcome)).toEqual(['failed', 'unknown', 'completed']);
  expect(activity[0].attemptUsage?.attemptId).not.toBe(activity[2].attemptUsage?.attemptId);
  expect(activity[1].attemptUsage?.attemptId).toBe(activity[2].attemptUsage?.attemptId);
  expect(activity[2].attemptUsage?.raw).toEqual({ input: null, output: 0, cacheRead: null, cacheWrite: null, reasoning: null, reportedCost: null });
});

it('keeps mismatched model and endpoint, unrecognized frames and session fields unmeasured', async () => {
  const fixture = await workerFixture(async (model, options) => {
    const usage = { input_tokens: 1, output_tokens: 1 };
    const event = { type: 'response.completed', response: { id: 'resp_wrong_synthetic', model: model.id, usage } };
    await options.onProviderStreamEvent?.(event, { ...model, id: 'unowned-model' });
    await options.onProviderStreamEvent?.(event, { ...model, baseUrl: 'https://compatible.example.invalid/v1' });
    await options.onProviderStreamEvent?.({ ...event, response: { ...event.response, model: 'unowned-model' } }, model);
    await options.onProviderStreamEvent?.({ ...event, type: 'response.text.delta' }, model);
  });
  const receipts = await fixture.run(true);
  expect(receipts).toHaveLength(1);
  expect(receipts.every(receipt => receipt.attemptUsage?.attemptScope === 'unresolved' && receipt.attemptUsage?.dispatch === 'dispatch_uncertain')).toBe(true);
});

it('keeps observed dispatch on cancellation while ignoring aborts from a stale epoch', async () => {
  const fixture = await workerFixture(async (model, options) => {
    await options.onProviderStreamEvent?.({ type: 'response.created', response: { id: 'resp_inflight_synthetic', model: model.id } }, model);
    await new Promise<void>(resolve => {
      if (options.signal?.aborted) resolve();
      else options.signal?.addEventListener('abort', () => resolve(), { once: true });
    });
  });
  const run = fixture.run(true);
  await vi.waitFor(() => expect(fixture.messages.some(message => message.attemptUsage?.attemptScope === 'physical_attempt')).toBe(true));
  fixture.abort({ ...owner, epoch: owner.epoch - 1 });
  expect(fixture.messages.some(message => message.attemptUsage?.outcome === 'cancelled')).toBe(false);
  fixture.abort();
  const physical = (await run).filter(receipt => receipt.attemptUsage?.attemptScope === 'physical_attempt');
  expect(physical.map(receipt => receipt.attemptUsage?.outcome)).toEqual(['unknown', 'cancelled']);
  expect(physical[1]).toMatchObject({ ctx: owner, attemptUsage: { attemptId: physical[0].attemptUsage?.attemptId, dispatch: 'dispatched' } });
});

const selected = {
  provider: 'openai',
  id: 'gpt-terra-test',
  api: 'openai-responses',
  baseUrl: 'https://api.openai.com/v1',
  cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 },
};

type Frame = Record<string, unknown>;

async function measure(options: { events?: Frame[]; maxRetries?: number; stopReason?: string; httpStatus?: number; httpStatuses?: number[]; networkFailure?: boolean; successResponse?: boolean; compatibleRoute?: boolean }): Promise<PiAttemptUsage[]> {
  const emitted: PiAttemptUsage[] = [];
  const measured = options.compatibleRoute ? { ...selected, baseUrl: 'https://compatible.example.invalid/v1' } : selected;
  const stream = vi.fn(async (model: typeof selected, _context: unknown, streamOptions: Record<string, unknown> | undefined) => {
    if (options.networkFailure) {
      try { await (streamOptions as { fetch?: typeof fetch })?.fetch?.('https://api.openai.com/v1/responses'); } catch { /* simulated transport failure */ }
    }
    for (const status of options.httpStatuses ?? (options.httpStatus === undefined ? [] : [options.httpStatus])) {
      void (streamOptions as { onResponse?: (response: { status: number; headers: Record<string, string> }, actual: typeof selected) => void })?.onResponse?.({ status, headers: {} }, model);
    }
    if (options.successResponse) void (streamOptions as { onResponse?: (response: { status: number; headers: Record<string, string> }, actual: typeof selected) => void })?.onResponse?.({ status: 200, headers: {} }, model);
    for (const event of options.events ?? []) {
      void (streamOptions as { onProviderStreamEvent?: (frame: unknown, actual: typeof selected) => void })?.onProviderStreamEvent?.(event, model);
    }
    return { result: async () => ({ stopReason: options.stopReason ?? 'stop' }) };
  });
  const wrapped = observePiAttemptUsage(stream as never, measured as never, () => 'foreground', receipt => emitted.push(receipt));
  const response = await wrapped(measured as never, { messages: [] } as never, {
    ...(options.maxRetries === undefined ? {} : { maxRetries: options.maxRetries }),
    fetch: async () => {
      if (options.networkFailure) throw new Error('synthetic network failure');
      return new Response('{}');
    },
  } as never);
  await response.result();
  await new Promise(resolve => setImmediate(resolve));
  return emitted;
}

const created: Frame = { type: 'response.created', response: { id: 'resp_exact', model: selected.id } };
const completed: Frame = {
  type: 'response.completed',
  response: {
    id: 'resp_exact', model: selected.id,
    usage: {
      input_tokens: 10,
      output_tokens: 2,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  },
};

it('attests exact dispatch coverage when the pinned stream cannot hide retries', async () => {
  const emitted = await measure({ events: [created, completed] });
  expect(emitted).toHaveLength(2);
  expect(emitted.every(receipt => receipt.attemptScope === 'physical_attempt')).toBe(true);
  expect(emitted.every(receipt => receipt.measurementCoverage === 'exact')).toBe(true);
  expect(emitted.at(-1)).toMatchObject({ outcome: 'completed', raw: { input: 10, output: 2 } });
});

it('keeps positive per-call retry coverage exact when transport failures are observable', async () => {
  const emitted = await measure({ events: [created, completed], maxRetries: 1 });
  expect(emitted).toHaveLength(2);
  expect(emitted.every(receipt => receipt.measurementCoverage === 'exact')).toBe(true);
  expect(emitted.every(receipt => receipt.attemptScope === 'physical_attempt')).toBe(true);
});

it('keeps compatible non-pinned route HTTP errors opaque instead of manufacturing zero usage', async () => {
  const emitted = await measure({ httpStatus: 503, compatibleRoute: true });
  expect(emitted.length).toBeGreaterThan(0);
  expect(emitted.every(receipt => receipt.attemptScope === 'unresolved')).toBe(true);
  expect(emitted.every(receipt => receipt.measurementCoverage === 'opaque')).toBe(true);
  expect(emitted.every(receipt => receipt.raw.input === null && receipt.raw.output === null)).toBe(true);
});

it('keeps an exact invocation without an observed provider response unresolved', async () => {
  const emitted = await measure({ stopReason: 'error' });
  expect(emitted).toHaveLength(1);
  expect(emitted[0]).toMatchObject({
    attemptScope: 'unresolved', measurementCoverage: 'exact', dispatch: 'dispatch_uncertain', outcome: 'failed',
    raw: { input: null, output: null },
  });
});

it('treats cache writes as a subset of input when deriving cost', async () => {
  const cachedCompletion: Frame = {
    type: 'response.completed',
    response: {
      id: 'resp_exact', model: selected.id,
      usage: {
        input_tokens: 100,
        output_tokens: 10,
        input_tokens_details: { cached_tokens: 20, cache_write_tokens: 10 },
        output_tokens_details: { reasoning_tokens: 0 },
      },
    },
  };
  const emitted = await measure({ events: [created, cachedCompletion] });
  expect(emitted.at(-1)?.pricing).toMatchObject({ amount: 0.000102, currency: 'USD' });
});

it('treats a documented pre-stream client rejection as a zero-usage physical failure', async () => {
  const emitted = await measure({ stopReason: 'error', httpStatus: 429 });
  expect(emitted).toHaveLength(1);
  expect(emitted[0]).toMatchObject({
    attemptScope: 'physical_attempt', measurementCoverage: 'exact', dispatch: 'dispatched', outcome: 'failed',
    source: 'provider_response', format: 'openai-responses',
    raw: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, reportedCost: null },
  });
  expect(emitted[0]?.pricing).toMatchObject({ amount: 0, currency: 'USD' });
  expect(emitted[0]?.measurementRef).toContain('pre-stream-rejection');
  expect(completeExactPhysicalCoverage(emitted, 0)).toBe(true);
});

it('treats a documented direct-admission server rejection as a zero-usage physical failure', async () => {
  const emitted = await measure({ stopReason: 'error', httpStatus: 503 });
  expect(emitted).toHaveLength(1);
  expect(emitted[0]).toMatchObject({
    attemptScope: 'physical_attempt', measurementCoverage: 'exact', dispatch: 'dispatched', outcome: 'failed',
    raw: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, reportedCost: null },
  });
  expect(completeExactPhysicalCoverage(emitted, 0)).toBe(true);
});

it('keeps gateway timeout and internal server rejections uncertain even when a retry succeeds', async () => {
  for (const httpStatus of [500, 502, 504]) {
    const emitted = await measure({ events: [created, completed], httpStatus, successResponse: true, maxRetries: 1 });
    expect(emitted.some(receipt => receipt.attemptScope === 'unresolved' && receipt.measurementCoverage === 'exact'), `HTTP ${httpStatus}`).toBe(true);
    expect(emitted.some(receipt => receipt.attemptScope === 'physical_attempt' && receipt.outcome === 'failed' && receipt.raw.input === 0), `HTTP ${httpStatus}`).toBe(false);
    expect(completeExactPhysicalCoverage(emitted, 0), `HTTP ${httpStatus}`).toBe(false);
  }
});

it('keeps network-era failures without a response uncertain even when a later attempt succeeds', async () => {
  const emitted = await measure({ stopReason: 'stop', events: [created, completed], networkFailure: true });
  expect(emitted.some(receipt => receipt.attemptScope === 'unresolved' && receipt.measurementCoverage === 'exact' && receipt.dispatch === 'dispatch_uncertain')).toBe(true);
  expect(completeExactPhysicalCoverage(emitted, 0)).toBe(false);
});

it('represents every visible pre-stream retry rejection as its own zero-usage physical attempt', async () => {
  const emitted = await measure({ events: [created, completed], httpStatuses: [429, 503], maxRetries: 2 });
  const failed = emitted.filter(receipt => receipt.outcome === 'failed');
  expect(failed).toHaveLength(2);
  expect(new Set(failed.map(receipt => receipt.attemptId)).size).toBe(2);
  expect(failed.every(receipt => receipt.raw.input === 0 && receipt.raw.output === 0 && receipt.attemptScope === 'physical_attempt')).toBe(true);
  expect(emitted.at(-1)).toMatchObject({ outcome: 'completed', raw: { input: 10, output: 2 } });
  expect(completeExactPhysicalCoverage(emitted, 0)).toBe(true);
});

it('does not let an earlier pre-stream rejection hide an unobserved retried success stream', async () => {
  const emitted = await measure({ stopReason: 'error', httpStatus: 429, successResponse: true, maxRetries: 1 });
  expect(emitted.some(receipt => receipt.attemptScope === 'physical_attempt' && receipt.outcome === 'failed' && receipt.raw.input === 0)).toBe(true);
  expect(emitted.some(receipt => receipt.attemptScope === 'unresolved' && receipt.outcome === 'failed')).toBe(true);
  expect(completeExactPhysicalCoverage(emitted, 0)).toBe(false);
});

it('treats exact successful physical streams as complete without synthetic invocation rows', async () => {
  const emitted = await measure({ events: [created, completed] });
  expect(emitted.every(receipt => receipt.attemptScope === 'physical_attempt')).toBe(true);
  expect(completeExactPhysicalCoverage(emitted, 0)).toBe(true);
  expect(completeExactPhysicalCoverage(emitted, 1)).toBe(false);
  expect(completeExactPhysicalCoverage([...emitted, { ...emitted[0]!, attemptId: 'unresolved', attemptScope: 'unresolved' }], 0)).toBe(false);
});
