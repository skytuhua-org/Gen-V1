import { EventEmitter } from 'node:events';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { expect, it, vi } from 'vitest';
import type { RuntimeEvent, StartRun } from '../packages/contracts/index.ts';
import * as envelope from '../packages/runtime-pi/input-envelope.ts';
import { dispatchInput, installInputProjection } from '../packages/runtime-pi/delivery.ts';
import { openTaskSession, piTaskPathIdentity } from '../packages/runtime-pi/session.ts';

const doubles = vi.hoisted(() => ({ selectModel: vi.fn(), spawn: vi.fn() }));
vi.mock('../packages/runtime-pi/models.ts', async original => ({
  ...await original<typeof import('../packages/runtime-pi/models.ts')>(), selectSubscriptionModel: doubles.selectModel,
}));
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), spawn: doubles.spawn }));
vi.mock('../packages/runtime-pi/process-tree.ts', () => ({ terminateProcessTree: async (child: EventEmitter) => { child.emit('exit', 0, null); } }));

type ProviderRequest = { input: Array<{ role?: string; content?: string | Array<{ type?: string; text?: string }> }>; prompt_cache_key?: string; tools?: unknown[] };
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
type EphemeralPurpose = 'prediction' | 'memory-extraction' | 'composer-enhance' | 'context-auxiliary';
async function capture(name: string, projectSemanticInput: boolean, modifyPrevious = false, cancel?: Cancellation, transportSessionId?: string, purpose?: EphemeralPurpose, sharedDataDir?: string) {
  vi.resetModules();
  const sdk = await import('@earendil-works/pi-coding-agent');
  const dataDir = sharedDataDir ?? await mkdtemp(join(tmpdir(), 'harness-pi-projection-'));
  const nativeRuntime = await sdk.ModelRuntime.create({ authPath: join(dataDir, 'auth.json'), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
  vi.spyOn(nativeRuntime, 'hasConfiguredAuth').mockReturnValue(true);
  const external = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('Provider network is disabled in this fixture.'));
  const model = nativeRuntime.getModels('openai')[0]!;
  const input = { ...makeInput(name), modelId: 'openai/' + model.id, ...(transportSessionId ? { transportSessionId } : {}) };
  const originalWire = envelope.encodeInput(input);
  const ipc = new EventEmitter();
  const events: RuntimeEvent[] = [];
  const requests: ProviderRequest[] = [];
  const streamOptions: unknown[] = [];
  let suppliedSettings: unknown;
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
      if (!options?.settingsManager) throw Error('Expected the worker to supply settings.');
      suppliedSettings = options.settingsManager.getSettings();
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
      session.agent.streamFunction = (model, context, options) => {
        streamOptions.push(options);
        return nativeRuntime.streamSimple(model, context, {
        ...options, apiKey: 'sk-synthetic-offline-key', maxRetries: 0,
        async fetch(input, init) {
          requests.push(JSON.parse(typeof init?.body === 'string' ? init.body : await new Request(input, init).text()));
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
      };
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
    runtime = createPiRuntime({ dataDir, modelOnly: true, projectSemanticInput, ...(purpose ? { purpose } : {}) });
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
      return { request: requests[0], wire: originalWire, settings: suppliedSettings, streamOptions };
    }
    await start;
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
      return { request: requests[0], wire: originalWire, settings: suppliedSettings, streamOptions };
    }
    await vi.waitFor(() => expect(events.some(event => event.type === 'settled')).toBe(true));
    expect(events.filter(event => event.type === 'input.processing').map(event => event.inputIds)).toEqual([input.inputIds]);
    expect(priorCalled).toBe(true);
    expect(session?.getActiveToolNames()).toEqual([]);
    expect(requests).toHaveLength(1);
    expect(external).not.toHaveBeenCalled();
    if (!purpose) {
      const sessionPath = events.find(event => event.type === 'session' && typeof event.sessionPath === 'string')?.sessionPath;
      expect(typeof sessionPath).toBe('string');
      expect(await runtime.history(sessionPath as string)).toEqual(input.inputIds);
      expect(await readFile(sessionPath as string, 'utf8')).toContain(JSON.stringify(originalWire).slice(1, -1));
      await runtime.dispose();
      expect(exited).toHaveBeenCalledTimes(1);
      await appendFile(sessionPath as string, '{"type":"message","message":{"role":"user","content":');
      runtime = createPiRuntime({ dataDir, modelOnly: true, projectSemanticInput });
      expect(await runtime.history(sessionPath as string)).toEqual(input.inputIds);
    }
    return { request: requests[0], wire: originalWire, settings: suppliedSettings, streamOptions };
  } finally {
    releaseSelection();
    try { await runtime?.dispose(); await session?.abort(); session?.dispose(); }
    finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      if (!sharedDataDir) await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
}

it('projects only current transport IDs out of exact provider messages and preserves durable input history', async () => {
  const baseline = await capture('default', false);
  const first = await capture('first', true);
  const second = await capture('second', true);
  expect(providerUserText(baseline.request)).toBe(baseline.wire);
  expect(providerUserText(first.request)).toBe(providerUserText(second.request));
  expect(providerUserText(first.request)).toBe(prompt);
  expect(providerUserText(first.request)).not.toContain('run-first');
  const instruction = (request: ProviderRequest) => request.input.find(message => message.role === 'system' || message.role === 'developer')?.content;
  const firstSystem = instruction(first.request);
  const secondSystem = instruction(second.request);
  expect(firstSystem).toContain('<cwd>');
  expect(secondSystem).toContain('<cwd>');
  expect(firstSystem).not.toEqual(secondSystem);
  expect(first.request.tools ?? []).toEqual([]);
  expect(typeof first.request.prompt_cache_key).toBe('string');
  expect(first.request.prompt_cache_key).not.toEqual(second.request.prompt_cache_key);
});

it('uses an explicit host transport session as provider cache affinity', async () => {
  const stable = 'hermes-' + 'a'.repeat(56);
  const dataDir = await mkdtemp(join(tmpdir(), 'harness-pi-transport-prefix-'));
  try {
    const first = await capture('cache-first', true, false, undefined, stable, undefined, dataDir);
    const second = await capture('cache-second', true, false, undefined, stable, undefined, dataDir);
    const instruction = (request: ProviderRequest) => request.input.find(message => message.role === 'system' || message.role === 'developer')?.content;
    expect(first.request.prompt_cache_key).toBe(stable);
    expect(second.request.prompt_cache_key).toBe(stable);
    expect(instruction(first.request)).toEqual(instruction(second.request));
  } finally { await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

it('uses host transport identity for ephemeral model-only sessions', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'harness-pi-ephemeral-transport-'));
  try {
    for (const purpose of ['prediction', 'composer-enhance', 'memory-extraction', 'context-auxiliary'] as const) {
      const id = purpose + '-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const manager = await openTaskSession(dataDir, { threadId: 'thread-' + purpose, sessionPath: null, transportSessionId: id }, purpose);
      expect(manager.getSessionId()).toBe(id);
    }
    const transportOnly = 'hermes-transport-' + 'c'.repeat(40);
    expect(piTaskPathIdentity({ threadId: 'thread-transport-only', transportSessionId: transportOnly })).toBe(transportOnly);
    const manager = await openTaskSession(dataDir, { threadId: 'thread-transport-only', sessionPath: null, transportSessionId: transportOnly });
    expect(manager.getSessionId()).toBe(transportOnly);
    expect(manager.isPersisted()).toBe(true);
  } finally { await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

it('keeps ephemeral system prefixes stable inside one transport cache scope', async () => {
  const stable = 'prediction-' + 'b'.repeat(48);
  const dataDir = await mkdtemp(join(tmpdir(), 'harness-pi-ephemeral-prefix-'));
  try {
    const first = await capture('ephemeral-first', true, false, undefined, stable, 'prediction', dataDir);
    const second = await capture('ephemeral-second', true, false, undefined, stable, 'prediction', dataDir);
    const instruction = (request: ProviderRequest) => request.input.find(message => message.role === 'system' || message.role === 'developer')?.content;
    expect(first.request.prompt_cache_key).toBe(stable);
    expect(second.request.prompt_cache_key).toBe(stable);
    expect(instruction(first.request)).toEqual(instruction(second.request));
    expect(providerUserText(first.request)).toBe(prompt);
  } finally { await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

it('bounds context-auxiliary inference as one-shot, retry-free and output-capped', async () => {
  const stable = 'context-auxiliary-' + 'c'.repeat(46);
  const result = await capture('context-bounded', true, false, undefined, stable, 'context-auxiliary');
  expect(result.settings).toMatchObject({ retry: { enabled: false, maxRetries: 0 }, compaction: { enabled: false } });
  expect(result.streamOptions[0]).toMatchObject({ maxTokens: 4096 });
  expect(result.request.prompt_cache_key).toBe(stable);
  expect(result.request.tools ?? []).toEqual([]);
});

it('keeps the existing SDK context output if it changed the staged envelope', async () => {
  const transformed = await capture('changed', true, true);
  expect(JSON.stringify(transformed.request.input)).toContain('SDK transform retained');
  expect(JSON.stringify(transformed.request.input)).toContain('run-changed');
});

it('keeps cancellation and owner fences through the real opt-in worker path', async () => {
  await capture('before', true, false, 'before-dispatch');
  const result = await capture('after', true, false, 'after-dispatch');
  expect(providerUserText(result.request)).toBe(prompt);
});

it('projects exact raw prompt bytes for empty-resource inputs only', async () => {
  type Transform = NonNullable<AgentSession['agent']['transformContext']>;
  const previous: Transform = async messages => structuredClone(messages);
  const agent = { transformContext: previous };
  const projection = installInputProjection({ agent } as unknown as AgentSession, () => true, true);
  const input = { ...makeInput('raw'), prompt: 'Quoted JSON:\n{"message":"line one\\nline \\"two\\""}' };
  const wire = envelope.encodeInput(input);
  const message = { role: 'user' as const, content: wire, timestamp: 1 };
  projection.stage(wire);
  projection.observe(message);
  expect(await agent.transformContext([message])).toEqual([{ ...message, content: input.prompt }]);
  expect(Buffer.byteLength(input.prompt)).toBeLessThan(Buffer.byteLength(envelope.encodeSemanticInput(input)));
  expect(message.content).toBe(wire);

  const withResources = { ...makeInput('resources'), resources: [{ kind: 'file' as const, id: 'res-raw', path: '/private-ignored', threadId: 'thread-resources', label: 'example', writable: false, createdAt: '2026-12-01' }] };
  const resourceWire = envelope.encodeInput(withResources);
  const resourceMessage = { role: 'user' as const, content: resourceWire, timestamp: 2 };
  projection.stage(resourceWire);
  projection.observe(resourceMessage);
  expect(await agent.transformContext([resourceMessage])).toEqual([{ ...resourceMessage, content: envelope.encodeSemanticInput(withResources) }]);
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
