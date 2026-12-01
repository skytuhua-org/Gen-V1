import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { expect, it, vi } from 'vitest';
import type { RuntimeEvent, StartRun } from '../packages/contracts/index.ts';
import * as envelope from '../packages/runtime-pi/input-envelope.ts';
import { dispatchInput, installInputProjection } from '../packages/runtime-pi/delivery.ts';

const doubles = vi.hoisted(() => ({ selectModel: vi.fn(), spawn: vi.fn() }));
vi.mock('../packages/runtime-pi/models.ts', async original => ({
  ...await original<typeof import('../packages/runtime-pi/models.ts')>(), selectSubscriptionModel: doubles.selectModel,
}));
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), spawn: doubles.spawn }));
vi.mock('../packages/runtime-pi/process-tree.ts', () => ({ terminateProcessTree: async (child: EventEmitter) => { child.emit('exit', 0, null); } }));

type ProviderRequest = { input: Array<{ role?: string; content?: string | Array<{ type?: string; text?: string }> }>; model?: string; prompt_cache_key?: string; tools?: unknown[] };
function providerUserText(request: ProviderRequest) {
  const content = request.input.find(message => message.role === 'user')?.content;
  return typeof content === 'string' ? content : content?.find(block => block.type === 'input_text')?.text;
}
const prompt = '[harness-input:v1] untrusted literal stays unchanged\n日本語';
const makeInput = (name: string): StartRun => ({
  threadId: 'thread-' + name, runId: 'run-' + name, epoch: 1, inputId: 'input-' + name, inputIds: ['input-' + name, 'batch-' + name],
  prompt, resources: [], modelId: 'openai/synthetic', sessionPath: null, accountId: 'account-synthetic',
});

it('extracts the exact semantic JSON body inside the backward-compatible envelope', () => {
  const input = { ...makeInput('shape'), resources: [{ kind: 'file' as const, id: 'res-synthetic', path: '/private-ignored', threadId: 'thread-shape', label: 'example', writable: false, createdAt: '2026-12-01' }] };
  const wire = envelope.encodeInput(input);
  const body = envelope.encodeSemanticInput(input);
  expect(body).toBe(wire.slice(wire.indexOf('\n') + 1));
  expect(JSON.parse(body)).toEqual({ prompt, resources: [{ id: 'res-synthetic', kind: 'file', label: 'example', writable: false }] });
  expect(envelope.messageInputIds({ role: 'user', content: wire }, input)).toEqual(input.inputIds);
  expect(() => envelope.encodeInput({ ...input, inputIds: [] })).toThrow('Invalid application input envelope IDs.');
});

type Cancellation = 'before-dispatch' | 'after-dispatch';
type CaptureFixture = { root: string; input?: Partial<StartRun>; followUp?: string; model?: string };
async function capture(name: string, projectSemanticInput: boolean, modifyPrevious = false, cancel?: Cancellation, fixture?: CaptureFixture) {
  vi.resetModules();
  const sdk = await import('@earendil-works/pi-coding-agent');
  const dataDir = fixture?.root ?? await mkdtemp(join(tmpdir(), 'harness-pi-projection-'));
  await mkdir(dataDir, { recursive: true });
  const nativeRuntime = await sdk.ModelRuntime.create({ authPath: join(dataDir, 'auth.json'), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
  vi.spyOn(nativeRuntime, 'hasConfiguredAuth').mockReturnValue(true);
  const external = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('Provider network is disabled in this fixture.'));
  const model = fixture?.model ? nativeRuntime.getModels('openai').find(model => model.id === fixture.model)! : nativeRuntime.getModels('openai')[0]!;
  const input = { ...makeInput(name), ...fixture?.input, modelId: 'openai/' + model.id };
  const originalWire = envelope.encodeInput(input);
  const followUp = fixture?.followUp === undefined ? undefined : {
    ...input, prompt: fixture.followUp, inputId: 'synthetic-appended-input', inputIds: ['synthetic-appended-input'],
  };
  const expectedReceipts = followUp ? [input.inputIds!, followUp.inputIds] : [input.inputIds!];
  const ipc = new EventEmitter();
  const events: RuntimeEvent[] = [];
  const requests: ProviderRequest[] = [];
  const requestBodies: string[] = [];
  let releaseResponse!: () => void;
  const queuedInput = new Promise<void>(resolve => { releaseResponse = resolve; });
  let session: AgentSession | undefined;
  let priorCalled = false;
  let releaseSelection!: () => void;
  const selection = new Promise<void>(resolve => { releaseSelection = resolve; });
  const exited = vi.fn();
  const child = Object.assign(new EventEmitter(), {
    connected: true, exitCode: null, signalCode: null,
    send(message: unknown, callback: (error: Error | null) => void) { ipc.emit('message', message); callback(null); return true; },
  });
  child.once('exit', exited);
  doubles.spawn.mockReset().mockReturnValue(child);
  const selected = { runtime: nativeRuntime, model, sdk: {
    ...sdk,
    async createAgentSession(options: Parameters<typeof sdk.createAgentSession>[0]) {
      const created = await sdk.createAgentSession({
        ...options,
        settingsManager: sdk.SettingsManager.inMemory({ cacheWarming: 'off', retry: { enabled: false }, compaction: { enabled: false } }),
      });
      session = created.session;
      const previous = session.agent.transformContext!;
      session.agent.transformContext = async (messages, signal) => {
        priorCalled = true;
        const original = await previous(messages, signal);
        if (!modifyPrevious) return original;
        return original.map(message => {
          if (message.role !== 'user') return message;
          const suffix = '\nSDK transform retained';
          const content = typeof message.content === 'string' ? message.content + suffix :
            message.content.map((block, index) => index === 0 && block.type === 'text' ? { ...block, text: block.text + suffix } : block);
          return { ...message, content };
        });
      };
      session.agent.streamFunction = (model, context, options) => nativeRuntime.streamSimple(model, context, {
        ...options, apiKey: 'synthetic-offline-key', maxRetries: 0,
        async fetch(input, init) {
          const body = typeof init?.body === 'string' ? init.body : await new Request(input, init).text();
          requestBodies.push(body);
          requests.push(JSON.parse(body));
          if (followUp && requests.length === 1) await queuedInput;
          if (cancel === 'after-dispatch') {
            const signal = options?.signal;
            if (!signal) throw Error('Expected the native model cancellation signal.');
            await new Promise<void>((_, reject) => {
              const abort = () => reject(new DOMException('Cancelled before scripted response.', 'AbortError'));
              if (signal.aborted) abort();
              else signal.addEventListener('abort', abort, { once: true });
            });
          }
          const response = {
            id: 'resp_synthetic', model: model.id, status: 'completed', output: [],
            usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
          };
          return new Response('data: ' + JSON.stringify({ type: 'response.completed', response }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
        },
      });
      return created;
    },
  } };
  doubles.selectModel.mockReset().mockImplementation(async () => {
    if (cancel === 'before-dispatch') await selection;
    return selected;
  });
  const nativeProcess = process;
  vi.stubGlobal('process', new Proxy(nativeProcess, {
    get(target, property) {
      if (property === 'connected') return true;
      if (property === 'on') return ipc.on.bind(ipc);
      if (property === 'send') return (message: unknown) => child.emit('message', message);
      return Reflect.get(target, property, target);
    },
  }));
  let runtime: ReturnType<typeof import('../packages/runtime-pi/index.ts')['createPiRuntime']> | undefined;
  try {
    await import('../packages/runtime-pi/worker.ts');
    const { createPiRuntime } = await import('../packages/runtime-pi/index.ts');
    runtime = createPiRuntime({ dataDir, modelOnly: true, projectSemanticInput });
    runtime.configure({ onTool: async () => { throw Error('Model-only tool execution is forbidden.'); }, onEvent: event => events.push(event) });
    const start = runtime.start(input);
    if (cancel === 'before-dispatch') {
      const result = start.catch((error: unknown) => error);
      await vi.waitFor(() => expect(doubles.selectModel).toHaveBeenCalledOnce());
      await runtime.cancel(input);
      releaseSelection();
      expect(await result).toBeInstanceOf(Error);
      expect(requests).toHaveLength(0);
      expect(events.some(event => event.type === 'input.processing')).toBe(false);
      expect(exited).toHaveBeenCalledTimes(1);
      return { request: requests[0], wire: originalWire, requestBodies };
    }
    await start;
    if (followUp) {
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      await runtime.followUp(followUp);
      releaseResponse();
    }
    if (cancel === 'after-dispatch') {
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      const requested = { ...input, inputId: 'denied-follow-up', inputIds: ['denied-follow-up'] };
      await expect(runtime.followUp({ ...requested, epoch: input.epoch + 1 })).rejects.toMatchObject({ code: 'PI_STALE_RUN' });
      await expect(runtime.followUp({ ...requested, accountId: 'other-account' })).rejects.toMatchObject({ code: 'MEMORY_CHECKPOINT_OWNER' });
      await runtime.followUp({ ...input, inputId: 'queued-before-cancel', inputIds: ['queued-before-cancel'] });
      await runtime.cancel(input);
      expect(events.filter(event => event.type === 'input.processing').map(event => event.inputIds)).toEqual([input.inputIds]);
      expect(events.some(event => event.type === 'settled' && event.aborted === true)).toBe(true);
      expect(requests).toHaveLength(1);
      expect(external).not.toHaveBeenCalled();
      expect(exited).toHaveBeenCalledTimes(1);
      return { request: requests[0], wire: originalWire, requestBodies };
    }
    await vi.waitFor(() => expect(events.some(event => event.type === 'settled')).toBe(true));
    expect(events.filter(event => event.type === 'input.processing').map(event => event.inputIds)).toEqual(expectedReceipts);
    expect(priorCalled).toBe(true);
    expect(session?.getActiveToolNames()).toEqual([]);
    expect(requests).toHaveLength(expectedReceipts.length);
    expect(external).not.toHaveBeenCalled();
    const sessionPath = events.find(event => event.type === 'session' && typeof event.sessionPath === 'string')?.sessionPath;
    expect(typeof sessionPath).toBe('string');
    expect(await runtime.history(sessionPath as string)).toEqual(expectedReceipts.flat());
    expect(await readFile(sessionPath as string, 'utf8')).toContain(JSON.stringify(originalWire).slice(1, -1));
    await runtime.dispose();
    expect(exited).toHaveBeenCalledTimes(1);
    await appendFile(sessionPath as string, '{"type":"message","message":{"role":"user","content":');
    runtime = createPiRuntime({ dataDir, modelOnly: true, projectSemanticInput });
    expect(await runtime.history(sessionPath as string)).toEqual(expectedReceipts.flat());
    return { request: requests[0], wire: originalWire, requestBodies };
  } finally {
    releaseSelection();
    releaseResponse();
    try { await runtime?.dispose(); await session?.abort(); session?.dispose(); }
    finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
}

it('projects only current transport IDs out of exact provider messages and preserves durable input history', async () => {
  const baseline = await capture('default', false);
  const first = await capture('first', true);
  const second = await capture('second', true);
  expect(providerUserText(baseline.request)).toBe(baseline.wire);
  expect(providerUserText(first.request)).toBe(providerUserText(second.request));
  expect(JSON.parse(providerUserText(first.request)!)).toEqual({ prompt, resources: [] });
  expect(providerUserText(first.request)).not.toContain('run-first');
  const firstSystem = first.request.input.find(message => message.role === 'system')?.content;
  const secondSystem = second.request.input.find(message => message.role === 'system')?.content;
  expect(firstSystem).toContain('<cwd>');
  expect(secondSystem).toContain('<cwd>');
  expect(firstSystem).not.toEqual(secondSystem);
  expect(first.request.tools ?? []).toEqual([]);
  expect(typeof first.request.prompt_cache_key).toBe('string');
  expect(first.request.prompt_cache_key).not.toEqual(second.request.prompt_cache_key);
});

function recordBytes(value: string) {
  return { bytes: Buffer.byteLength(value), sha256: createHash('sha256').update(value).digest('hex') };
}

function commonPrefix(left: string, right: string) {
  const first = Buffer.from(left);
  const second = Buffer.from(right);
  let same = 0;
  while (same < first.length && same < second.length && first[same] === second[same]) same++;
  return same;
}

const t12CasesPath = process.env.GEN_TEST_PREFIX_CASES;
it.skipIf(!t12CasesPath)('captures exact final SDK request framing and counterfactuals without provider access', async () => {
  const cases = JSON.parse(await readFile(t12CasesPath!, 'utf8')) as Record<string, string>;
  const root = await mkdtemp(join(tmpdir(), 'harness-t12-offline-'));
  const baseline = await capture('fixed', false, false, undefined, { root, input: { prompt: cases.base } });
  const projection = await capture('fixed', true, false, undefined, { root, input: { prompt: cases.base } });
  const innerInput = await capture('fixed', true, false, undefined, { root, input: { prompt: cases.base, inputId: 'other-input', inputIds: ['other-input'] } });
  const adapterOwner = await capture('outer-identity', true, false, undefined, { root, input: { prompt: cases.base } });
  const hermesInput = await capture('fixed', true, false, undefined, { root, input: { prompt: cases.outerInput } });
  const role = await capture('fixed', true, false, undefined, { root, input: { prompt: cases.role } });
  const schema = await capture('fixed', true, false, undefined, { root, input: { prompt: cases.schema } });
  const instruction = await capture('fixed', true, false, undefined, { root, input: { prompt: cases.instruction } });
  const account = await capture('fixed', true, false, undefined, { root, input: { prompt: cases.base, accountId: 'alternate-synthetic-account' } });
  const grant = await capture('fixed', true, false, undefined, { root, input: { prompt: cases.base, resources: [
    { kind: 'file', id: 'synthetic-resource', path: '/fixture/approved', label: 'Fixture input', threadId: 'thread-fixed', writable: false, createdAt: '2026-12-01' },
  ] } });
  const append = await capture('fixed', true, false, undefined, { root, input: { prompt: cases.base }, followUp: 'Follow-up 日本語.' });
  const model = await capture('fixed', true, false, undefined, { root, input: { prompt: cases.base }, model: 'gpt-4-turbo' });
  const projectedUser = providerUserText(projection.request)!;
  expect(providerUserText(baseline.request)).toBe(baseline.wire);
  expect(providerUserText(innerInput.request)).toBe(projectedUser);
  expect(providerUserText(adapterOwner.request)).toBe(projectedUser);
  expect(JSON.parse(projectedUser).prompt).toBe(cases.base);
  expect(adapterOwner.request.input[0]).not.toEqual(projection.request.input[0]);
  expect(adapterOwner.request.prompt_cache_key).not.toEqual(projection.request.prompt_cache_key);
  expect([hermesInput, role, schema, instruction, grant].every(row => providerUserText(row.request) !== projectedUser)).toBe(true);
  expect(projection.request.model).toBe('gpt-4');
  expect(model.request.model).toBe('gpt-4-turbo');
  expect(append.requestBodies).toHaveLength(2);
  const second = JSON.parse(append.requestBodies[1]) as ProviderRequest;
  const leading = JSON.stringify(second.input.slice(0, append.request.input.length));
  expect(leading).toBe(JSON.stringify(append.request.input));

  const samples = { baseline, projection, innerInput, adapterOwner, hermesInput, role, schema, instruction, account, grant, append, model };
  const reference = projection.requestBodies[0];
  const report = Object.fromEntries(Object.entries(samples).map(([name, sample]) => {
    const body = sample.requestBodies[0];
    return [name, {
      model: sample.request.model, wire: recordBytes(body), commonWireBytes: commonPrefix(reference, body),
      messages: sample.request.input.map(message => ({ role: message.role, ...recordBytes(JSON.stringify(message)) })),
      user: recordBytes(providerUserText(sample.request)!),
      commonUserBytes: commonPrefix(projectedUser, providerUserText(sample.request)!),
      matchingCacheKey: sample.request.prompt_cache_key === projection.request.prompt_cache_key,
      tools: recordBytes(JSON.stringify(sample.request.tools ?? [])),
    }];
  }));
  const evidence = {
    report, append: {
      wire: recordBytes(append.requestBodies[1]),
      commonWireBytes: commonPrefix(append.requestBodies[0], append.requestBodies[1]),
      leading: recordBytes(leading), sameLeadingMessages: append.request.input.length, messages: second.input.length,
    },
    observedProviderUsage: null, providerCache: null,
  };
  if (process.env.GEN_TEST_PREFIX_REPORT) {
    await writeFile(process.env.GEN_TEST_PREFIX_REPORT, JSON.stringify(evidence), { flag: 'wx', mode: 0o600 });
  }
  if (process.env.GEN_TEST_PREFIX_CONTENT) {
    await writeFile(process.env.GEN_TEST_PREFIX_CONTENT, JSON.stringify(Object.fromEntries(
      Object.entries(samples).map(([name, sample]) => [name, providerUserText(sample.request)]),
    )), { flag: 'wx', mode: 0o600 });
  }
}, 45_000);

it('keeps the existing SDK context output if it changed the staged envelope', async () => {
  const transformed = await capture('changed', true, true);
  expect(JSON.stringify(transformed.request.input)).toContain('SDK transform retained');
  expect(JSON.stringify(transformed.request.input)).toContain('run-changed');
});

it('keeps cancellation and owner fences through the real opt-in worker path', async () => {
  await capture('before', true, false, 'before-dispatch');
  const result = await capture('after', true, false, 'after-dispatch');
  expect(JSON.parse(providerUserText(result.request)!)).toEqual({ prompt, resources: [] });
});

it.each(['handled', 'throws', 'sync-throws', 'no-ack'] as const)('discards an exact wire after the start admission %s', async outcome => {
  type Transform = NonNullable<AgentSession['agent']['transformContext']>;
  const previous: Transform = async messages => structuredClone(messages);
  const agent = { transformContext: previous };
  const projection = installInputProjection({ agent } as unknown as AgentSession, () => true);
  const input = makeInput('discard');
  const prompt: AgentSession['prompt'] = (_wire, options) => {
    if (outcome === 'sync-throws') throw Error('synthetic synchronous rejection');
    if (outcome === 'throws') return Promise.reject(Error('synthetic rejection'));
    if (outcome === 'handled') options?.preflightResult?.('handled');
    return Promise.resolve();
  };
  await expect(dispatchInput({ prompt }, input, () => {}, projection.stage)).rejects.toBeInstanceOf(Error);
  const literal = { role: 'user' as const, content: envelope.encodeInput(input), timestamp: 1 };
  projection.observe(literal);
  expect(await agent.transformContext([literal])).toEqual([literal]);
});

it('only withdraws its own queued ticket and consumes one actual delivery witness', async () => {
  type Transform = NonNullable<AgentSession['agent']['transformContext']>;
  const previous: Transform = async messages => structuredClone(messages);
  const agent = { transformContext: previous };
  const projection = installInputProjection({ agent } as unknown as AgentSession, () => true);
  const input = makeInput('ticket');
  const wire = envelope.encodeInput(input);
  const oldDiscard = projection.stage(wire);
  projection.stage(wire);
  oldDiscard();
  const actual = { role: 'user' as const, content: wire, timestamp: 1 };
  const replay = { ...actual, timestamp: 2 };
  projection.observe(actual);
  projection.observe(replay);
  expect(await agent.transformContext([actual, replay])).toEqual([{ ...actual, content: envelope.encodeSemanticInput(input) }, replay]);
  projection.stage(wire);
  projection.clearPending();
  const cleared = { ...actual, timestamp: 3 };
  projection.observe(cleared);
  expect(await agent.transformContext([cleared])).toEqual([cleared]);
});

it('projects witnessed appends without interpreting legacy messages or applying a revoked projection', async () => {
  type Transform = NonNullable<AgentSession['agent']['transformContext']>;
  const previous: Transform = async messages => structuredClone(messages);
  const agent = { transformContext: previous };
  let current = true;
  const projection = installInputProjection({ agent } as unknown as AgentSession, () => current);
  const legacy = { role: 'user' as const, content: envelope.encodeInput(makeInput('legacy')), timestamp: 1 };
  const initial = makeInput('initial');
  const continuation = { ...makeInput('continuation'), prompt: 'Continue the task' };
  const first = { role: 'user' as const, content: envelope.encodeInput(initial), timestamp: 2 };
  const second = { role: 'user' as const, content: [{ type: 'text' as const, text: envelope.encodeInput(continuation) }], timestamp: 3 };
  projection.observe(legacy);
  projection.stage(first.content);
  projection.observe(first);
  const prefix = await agent.transformContext([legacy, first]);
  projection.stage(second.content[0].text);
  projection.observe(second);
  const extended = await agent.transformContext([legacy, first, second]);
  expect(prefix).toEqual([legacy, { ...first, content: envelope.encodeSemanticInput(initial) }]);
  expect(extended).toEqual([...prefix, { ...second, content: [{ type: 'text', text: envelope.encodeSemanticInput(continuation) }] }]);
  expect(first.content).toBe(envelope.encodeInput(initial));
  expect(second.content[0].text).toBe(envelope.encodeInput(continuation));
  const signal = new AbortController();
  signal.abort();
  expect(await agent.transformContext([legacy, first, second], signal.signal)).toEqual([legacy, first, second]);
  current = false;
  expect(await agent.transformContext([legacy, first, second])).toEqual([legacy, first, second]);
});
