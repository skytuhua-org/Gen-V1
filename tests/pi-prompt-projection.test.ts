import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { expect, it, vi } from 'vitest';
import type { RuntimeEvent, StartRun } from '../packages/contracts/index.ts';
import * as envelope from '../packages/runtime-pi/input-envelope.ts';
import { installInputProjection } from '../packages/runtime-pi/delivery.ts';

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

async function capture(name: string, projectSemanticInput: boolean, modifyPrevious = false) {
  vi.resetModules();
  const sdk = await import('@earendil-works/pi-coding-agent');
  const dataDir = await mkdtemp(join(tmpdir(), 'harness-pi-projection-'));
  const nativeRuntime = await sdk.ModelRuntime.create({ authPath: join(dataDir, 'auth.json'), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
  vi.spyOn(nativeRuntime, 'hasConfiguredAuth').mockReturnValue(true);
  const external = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('Provider network is disabled in this fixture.'));
  const model = nativeRuntime.getModels('openai')[0]!;
  const input = { ...makeInput(name), modelId: 'openai/' + model.id };
  const originalWire = envelope.encodeInput(input);
  const ipc = new EventEmitter();
  const events: RuntimeEvent[] = [];
  const requests: ProviderRequest[] = [];
  let session: AgentSession | undefined;
  let priorCalled = false;
  const child = Object.assign(new EventEmitter(), {
    connected: true, exitCode: null, signalCode: null,
    send(message: unknown, callback: (error: Error | null) => void) { ipc.emit('message', message); callback(null); return true; },
  });
  doubles.spawn.mockReset().mockReturnValue(child);
  doubles.selectModel.mockReset().mockResolvedValue({ runtime: nativeRuntime, model, sdk: {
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
          requests.push(JSON.parse(typeof init?.body === 'string' ? init.body : await new Request(input, init).text()));
          const response = {
            id: 'resp_synthetic', model: model.id, status: 'completed', output: [],
            usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
          };
          return new Response('data: ' + JSON.stringify({ type: 'response.completed', response }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
        },
      });
      return created;
    },
  } });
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
    await runtime.start(input);
    await vi.waitFor(() => expect(events.some(event => event.type === 'settled')).toBe(true));
    expect(events.filter(event => event.type === 'input.processing').map(event => event.inputIds)).toEqual([input.inputIds]);
    expect(priorCalled).toBe(true);
    expect(session?.getActiveToolNames()).toEqual([]);
    expect(requests).toHaveLength(1);
    expect(external).not.toHaveBeenCalled();
    const sessionPath = events.find(event => event.type === 'session' && typeof event.sessionPath === 'string')?.sessionPath;
    expect(typeof sessionPath).toBe('string');
    expect(await runtime.history(sessionPath as string)).toEqual(input.inputIds);
    expect(await readFile(sessionPath as string, 'utf8')).toContain(JSON.stringify(originalWire).slice(1, -1));
    return { request: requests[0], wire: originalWire };
  } finally {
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

it('keeps the existing SDK context output if it changed the staged envelope', async () => {
  const transformed = await capture('changed', true, true);
  expect(JSON.stringify(transformed.request.input)).toContain('SDK transform retained');
  expect(JSON.stringify(transformed.request.input)).toContain('run-changed');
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
