import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { Type } from '@sinclair/typebox';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSubscriptionRuntime } from '../packages/runtime-pi/models.ts';

type Context = Parameters<ModelRuntime['stream']>[1];
type ResponseRequest = {
  model: string;
  input: Record<string, unknown>[];
  tools?: Record<string, unknown>[];
  store: boolean;
  stream: boolean;
  include?: string[];
  max_output_tokens?: number;
  previous_response_id?: string;
};

const modelId = 'gpt-6.1-sol';
const endpoint = 'https://api.openai.com/v1/responses';
const inertAccess = 'synthetic-structured-inference-fixture';
const literal = 'Keep "this quote", a newline\n and a slash \\ 日本語.';
const tool = { name: 'fixture_lookup', description: 'Propose one lookup for the host.',
  parameters: Type.Object({ query: Type.String() }, { additionalProperties: false }) };
const context: Context = { systemPrompt: 'Developer instructions belong to their own role.',
  messages: [{ role: 'user', content: literal, timestamp: 1 }], tools: [tool] };
const reasoning = { type: 'reasoning', id: 'rs_fixture', summary: [], encrypted_content: 'opaque-synthetic-reasoning' };
const proposal = { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: tool.name,
  arguments: JSON.stringify({ query: literal }), status: 'completed' };
const usage = { input_tokens: 40, input_tokens_details: { cached_tokens: 12, cache_write_tokens: 0 },
  output_tokens: 9, output_tokens_details: { reasoning_tokens: 3 }, total_tokens: 49 };
const unexpectedNetwork = vi.fn(async () => { throw new Error('Network is disabled for the offline inference fixture.'); });
const directories: string[] = [];

beforeEach(() => {
  unexpectedNetwork.mockClear();
  vi.stubGlobal('fetch', unexpectedNetwork);
});
afterEach(async () => {
  try {
    await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true, maxRetries: 4 })));
    expect(unexpectedNetwork).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

async function localAccount(type: 'oauth' | 'api_key' = 'oauth') {
  const directory = await mkdtemp(join(tmpdir(), 'structured-inference-fixture-'));
  directories.push(directory);
  const authPath = join(directory, 'auth.json');
  const credential = type === 'oauth'
    ? { type, access: inertAccess, refresh: 'unused-fixture', expires: Date.now() + 86_400_000 }
    : { type, key: inertAccess };
  await writeFile(authPath, JSON.stringify({ openai: credential }), { mode: 0o600 });
  return authPath;
}

async function selectModel() {
  const { runtime, eligible } = await createSubscriptionRuntime(await localAccount(), { provider: 'openai' });
  expect(eligible).toEqual(['openai']);
  const selected = runtime.getModel('openai', modelId);
  if (!selected || selected.provider !== 'openai' || selected.api !== 'openai-responses' ||
      selected.baseUrl !== 'https://api.openai.com/v1') throw new Error('Pinned public Responses route is missing.');
  return { runtime, model: { ...selected, api: selected.api } };
}

function itemDone(item: typeof reasoning | typeof proposal, outputIndex: number) {
  return { type: 'response.output_item.done', output_index: outputIndex, item };
}
function terminal(output: unknown[] = [], reportedUsage: typeof usage | null = null) {
  return { type: 'response.completed', response: { id: 'resp_fixture', model: modelId, status: 'completed', output,
    ...(reportedUsage ? { usage: reportedUsage } : {}) } };
}
function sse(...frames: object[]): Response {
  return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''),
    { headers: { 'content-type': 'text/event-stream' } });
}

function transport(reply: (request: Request) => Response | Promise<Response>) {
  const bodies: ResponseRequest[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const request = new Request(input, init);
    expect(request.method).toBe('POST');
    expect(request.url).toBe(endpoint);
    expect(request.headers.has('authorization')).toBe(true);
    bodies.push(await request.json() as ResponseRequest);
    return reply(request);
  });
  return { fetch, bodies };
}

it('captures a single native proposal and keeps the host transcript structured', async () => {
  const { runtime, model } = await selectModel();
  const native = transport(() => sse(itemDone(reasoning, 0), itemDone(proposal, 1), terminal([reasoning, proposal], usage)));
  const frames: unknown[] = [];
  const result = await runtime.stream(model, context, {
    fetch: native.fetch, maxRetries: 0, reasoningEffort: 'medium', maxTokens: 128,
    onProviderStreamEvent: frame => { frames.push(frame); },
  }).result();

  expect(native.fetch).toHaveBeenCalledOnce();
  expect(native.bodies[0]).toMatchObject({ model: modelId, store: false, stream: true,
    input: [
      { type: 'additional_tools', tools: [{ type: 'function', name: tool.name,
        description: tool.description, parameters: JSON.parse(JSON.stringify(tool.parameters)) }] },
      { role: 'developer', content: context.systemPrompt },
      { role: 'user', content: [{ type: 'input_text', text: literal }] },
    ],
    include: ['reasoning.encrypted_content'] });
  expect(native.bodies[0].tools).toBeUndefined();
  expect(native.bodies[0].max_output_tokens).toBeUndefined();
  expect(result).toMatchObject({ responseId: 'resp_fixture', stopReason: 'toolUse', content: [
    { type: 'thinking', thinkingSignature: JSON.stringify(reasoning) },
    { type: 'toolCall', id: 'call_fixture|fc_fixture', name: tool.name, arguments: { query: literal } },
  ] });
  expect(frames.at(-1)).toMatchObject({ response: { usage } });

  // The SDK returns proposals as data. Only the fixture supplies a matching
  // tool result to a second explicitly initiated inference.
  const toolResult = 'Result keeps "quotes" and 日本語.';
  const next = transport(() => sse(terminal()));
  const nextFrames: unknown[] = [];
  await runtime.stream(model, { ...context, messages: [...context.messages, result, {
    role: 'toolResult', toolCallId: 'call_fixture|fc_fixture', toolName: tool.name,
    timestamp: 2, isError: false, content: [{ type: 'text', text: toolResult }],
  }] }, { fetch: next.fetch, maxRetries: 0, reasoningEffort: 'medium',
    onProviderStreamEvent: frame => { nextFrames.push(frame); },
  }).result();
  expect(next.fetch).toHaveBeenCalledOnce();
  expect(next.bodies[0].input.slice(3)).toEqual([
    reasoning,
    expect.objectContaining({ type: 'function_call', call_id: proposal.call_id, id: proposal.id, arguments: proposal.arguments }),
    { type: 'function_call_output', call_id: proposal.call_id, output: toolResult },
  ]);
  expect(next.bodies[0].previous_response_id).toBeUndefined();
  expect(nextFrames.at(-1)).toMatchObject({ type: 'response.completed' });
  expect(nextFrames.at(-1)).not.toHaveProperty('response.usage');
});

it('does not invent previous reasoning on a text-only, tool-free request', async () => {
  const { runtime, model } = await selectModel();
  const text = { type: 'output_text', text: 'Synthetic reply.', annotations: [] };
  const message = { type: 'message', role: 'assistant', id: 'msg_fixture', content: [text], status: 'completed' };
  const native = transport(() => sse(
    { type: 'response.output_item.added', output_index: 0, item: { ...message, content: [], status: 'in_progress' } },
    { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: text.text },
    { type: 'response.output_item.done', output_index: 0, item: message },
    terminal([message]),
  ));
  const stream = runtime.stream(model, { messages: context.messages }, { fetch: native.fetch, maxRetries: 0 });
  const observed: string[] = [];
  for await (const event of stream) observed.push(event.type);
  expect(observed).toContain('text_delta');
  const result = await stream.result();
  expect(result.content).toEqual([expect.objectContaining({ type: 'text', text: text.text })]);
  expect(native.fetch).toHaveBeenCalledOnce();
  expect(native.bodies[0]).toMatchObject({ model: modelId, store: false, stream: true, input: [{ role: 'user' }] });
  expect(native.bodies[0].tools).toBeUndefined();
  expect(native.bodies[0].include).toBeUndefined();
  expect(native.bodies[0].previous_response_id).toBeUndefined();
});

it('rejects a stored API key instead of selecting a different billing route', async () => {
  const authPath = await localAccount('api_key');
  await expect(createSubscriptionRuntime(authPath, { provider: 'openai' })).rejects.toMatchObject({ code: 'PI_AUTH_REQUIRED' });
});

it('returns malformed native proposal arguments as an error-marked proposal', async () => {
  const { runtime, model } = await selectModel();
  const malformed = { ...proposal, arguments: '{"query":' };
  const native = transport(() => sse(itemDone(malformed, 0), terminal([malformed])));
  const result = await runtime.stream(model, context, { fetch: native.fetch, maxRetries: 0 }).result();
  expect(native.fetch).toHaveBeenCalledOnce();
  expect(result.content).toEqual([expect.objectContaining({
    type: 'toolCall', arguments: {}, argumentsError: expect.any(String),
  })]);
});

it('reports an HTTP error without retrying the physical request', async () => {
  const { runtime, model } = await selectModel();
  const native = transport(() => Response.json({ error: { message: 'Synthetic rate limit' } }, { status: 429 }));
  const result = await runtime.stream(model, context, { fetch: native.fetch, maxRetries: 0 }).result();
  expect(result.stopReason).toBe('error');
  expect(native.fetch).toHaveBeenCalledOnce();
});

it('does not dispatch a request whose owner is already cancelled', async () => {
  const { runtime, model } = await selectModel();
  const native = transport(() => sse(terminal()));
  const abort = new AbortController();
  abort.abort();
  const result = await runtime.stream(model, context, {
    fetch: native.fetch, maxRetries: 0, signal: abort.signal,
  }).result();
  // An abort during SDK auth preparation reaches the outer stream as an error.
  // The host's signal and zero fetches establish the predispatch outcome.
  expect(result.stopReason).toBe('error');
  expect(native.fetch).not.toHaveBeenCalled();
});

it('cancels a submitted request without replay or a fabricated terminal frame', async () => {
  const { runtime, model } = await selectModel();
  const abort = new AbortController();
  const frames: unknown[] = [];
  const native = transport(async request => {
    expect(request.signal.aborted).toBe(false);
    await new Promise<void>((_, reject) => {
      request.signal.addEventListener('abort', () => reject(new DOMException('Fixture cancelled.', 'AbortError')), { once: true });
      abort.abort();
    });
    throw new Error('The cancelled response must not resume.');
  });
  const result = await runtime.stream(model, context, {
    fetch: native.fetch, maxRetries: 0, signal: abort.signal,
    onProviderStreamEvent: frame => { frames.push(frame); },
  }).result();
  expect(result.stopReason).toBe('aborted');
  expect(native.fetch).toHaveBeenCalledOnce();
  expect(frames).toEqual([]);
});
