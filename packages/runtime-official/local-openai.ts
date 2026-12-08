import { randomUUID } from 'node:crypto';
import { HarnessError, EMPTY_USAGE, type ModelInfo } from '../contracts/index.ts';
import type { DriverContext, OfficialDriver, WireInput } from './internal.ts';
import { modelOnlySystemPrompt } from '../runtime/model-only.ts';

const PROVIDER = 'local-openai';
const DEFAULT_BASE_URL = 'http://127.0.0.1:8080/v1';
const MAX_BODY_BYTES = 1024 * 1024;
// Allow slow local inference, including model loading, while bounding both
// the initial fetch and the complete response body.
const COMPLETION_TIMEOUT_MS = 15 * 60_000;
const maxTokens = (env: NodeJS.ProcessEnv) => {
  const raw = env.GEN_LOCAL_OPENAI_MAX_TOKENS;
  const value = raw === undefined ? 2048 : Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > 16384) throw new HarnessError('LOCAL_OPENAI_CONFIG_INVALID', 'Choose a bounded local completion token limit between 1 and 16384.');
  return value;
};

const extractionSourceRefSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    ownerThreadId: { type: 'string' }, sourceKind: { type: 'string', enum: ['MESSAGE', 'FILE', 'TASK_NOTE'] }, sourceId: { type: 'string' },
    sourceRevision: { type: 'string' }, capturedSeq: { type: 'integer' }, digest: { type: 'string' },
    observedStatus: { type: 'string', enum: ['OBSERVED', 'PROPOSED', 'REPORTED', 'UNCERTAIN'] },
  },
  required: ['ownerThreadId', 'sourceKind', 'sourceId', 'sourceRevision', 'capturedSeq', 'digest', 'observedStatus'],
};
const extractionResponseFormat = {
  type: 'json_schema',
  json_schema: {
    name: 'project-memory-extraction', strict: true,
    schema: {
      type: 'array', maxItems: 16,
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: ['DECISION', 'CONSTRAINT', 'PROCEDURE', 'FACT', 'PREFERENCE', 'UNRESOLVED_WORK'] },
          text: { type: 'string' }, sourceRefs: { type: 'array', minItems: 1, maxItems: 8, items: extractionSourceRefSchema },
          scope: { type: 'string', enum: ['PROJECT'] }, state: { type: 'string', enum: ['PROPOSED'] },
          expiresAt: { type: ['string', 'null'] }, sensitivity: { type: 'string', enum: ['NORMAL', 'SENSITIVE'] },
        },
        required: ['kind', 'text', 'sourceRefs'],
      },
    },
  },
};
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function localOpenAiBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.GEN_LOCAL_OPENAI_BASE_URL ?? DEFAULT_BASE_URL).trim();
  let url: URL;
  try { url = new URL(raw); } catch { throw new HarnessError('LOCAL_OPENAI_URL_INVALID', 'The local OpenAI-compatible base URL is invalid.'); }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]' || url.hostname === '::1';
  if (url.protocol !== 'http:' || !loopback || url.username || url.password || url.search || url.hash) throw new HarnessError('LOCAL_OPENAI_URL_INVALID', 'The local OpenAI-compatible endpoint must be an unauthenticated loopback HTTP URL.');
  return url.toString().replace(/\/+$/, '');
}

async function readJson(url: string, init: RequestInit, timeoutMs = COMPLETION_TIMEOUT_MS): Promise<unknown> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const signal = init.signal ? AbortSignal.any([deadline.signal, init.signal]) : deadline.signal;
  try {
    const response = await fetch(url, { ...init, signal, redirect: 'error', cache: 'no-store' });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new HarnessError('LOCAL_OPENAI_UNAVAILABLE', 'The local model endpoint rejected inference.');
    }
    if (!response.body) throw new HarnessError('LOCAL_OPENAI_RESPONSE_INVALID', 'The local model endpoint returned unreadable JSON.');
    const reader = response.body.getReader();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      signal.throwIfAborted();
      const bytes = Buffer.allocUnsafe(MAX_BODY_BYTES);
      let length = 0;
      for (;;) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        if (value.byteLength > MAX_BODY_BYTES - length) throw new HarnessError('LOCAL_OPENAI_RESPONSE_INVALID', 'The local model endpoint returned an oversized response.');
        bytes.set(value, length);
        length += value.byteLength;
      }
      // Response.text() strips a leading UTF-8 BOM; preserve that behavior.
      try { return JSON.parse(new TextDecoder().decode(bytes.subarray(0, length))); }
      catch { throw new HarnessError('LOCAL_OPENAI_RESPONSE_INVALID', 'The local model endpoint returned unreadable JSON.'); }
    } finally {
      signal.removeEventListener('abort', cancel);
      cancel();
      reader.releaseLock();
    }
  } catch (error) {
    if (deadline.signal.aborted) throw new HarnessError('LOCAL_OPENAI_TIMEOUT', 'The local model endpoint timed out.');
    if (error instanceof HarnessError) throw error;
    throw new HarnessError('LOCAL_OPENAI_UNAVAILABLE', 'The local model endpoint is unavailable.');
  } finally { clearTimeout(timer); }
}

export async function discoverLocalOpenAiModels(env: NodeJS.ProcessEnv = process.env): Promise<ModelInfo[]> {
  if (env.GEN_LOCAL_OPENAI_BASE_URL === undefined) return [];
  let base: string;
  try { base = localOpenAiBaseUrl(env); } catch { return []; }
  let value: unknown;
  try { value = await readJson(base + '/models', { method: 'GET' }, 1500); } catch { return []; }
  if (!record(value) || !Array.isArray(value.data)) return [];
  const models: ModelInfo[] = [];
  for (const entry of value.data) {
    if (!record(entry) || typeof entry.id !== 'string' || !/^[^\s\u0000]{1,200}$/.test(entry.id)) continue;
    models.push({ id: `${PROVIDER}/${entry.id}`, provider: PROVIDER, name: `Local ${entry.id}` });
  }
  return models;
}

export async function openLocalOpenAi(context: DriverContext, modelId: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<OfficialDriver> {
  const base = localOpenAiBaseUrl(env), discovered = await discoverLocalOpenAiModels(env);
  if (!modelId || !discovered.some(model => model.id === `${PROVIDER}/${modelId}`)) throw new HarnessError('OFFICIAL_MODEL_UNAVAILABLE', 'The selected local model is not advertised by the loopback OpenAI-compatible endpoint.');
  const queue: WireInput[] = [];
  let closed = false, processing = false, controller: AbortController | undefined;
  const current = () => !closed && context.current();
  const assert = () => { if (!current()) throw new HarnessError('OFFICIAL_RUN_ABORTED', 'The local model run was revoked.'); };
  async function requestCompletion(text: string, wireMemory?: string) {
    assert();
    controller = new AbortController();
    const memory = wireMemory ?? context.memory;
    const messages = [
      ...(context.modelOnly ? [{ role: 'system', content: modelOnlySystemPrompt(context.purpose) }] : []),
      ...(memory ? [{ role: 'system', content: memory }] : []),
      { role: 'user', content: text },
    ];
    const tokenBudget = maxTokens(env);
    const shortCompletion = context.purpose === 'prediction' || context.purpose === 'context-auxiliary';
    const value = await readJson(base + '/chat/completions', {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: controller.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: modelId, messages, stream: false, temperature: 0, max_tokens: shortCompletion ? Math.min(tokenBudget, 64) : tokenBudget, ...(context.purpose === 'memory-extraction' ? { response_format: extractionResponseFormat } : {}), ...(env.GEN_LOCAL_OPENAI_DISABLE_THINKING === '1' ? { chat_template_kwargs: { enable_thinking: false } } : {}) }),
    });
    if (!record(value) || !Array.isArray(value.choices) || !record(value.choices[0])) throw new HarnessError('LOCAL_OPENAI_RESPONSE_INVALID', 'The local model endpoint returned no completion choice.');
    const choice = value.choices[0];
    if (choice.finish_reason === 'length') {
      throw new HarnessError('LOCAL_OPENAI_OUTPUT_LIMIT', 'The local model reached its output token limit before completing the response.');
    }
    const message = choice.message;
    if (!record(message) || typeof message.content !== 'string') throw new HarnessError('LOCAL_OPENAI_RESPONSE_INVALID', 'The local model endpoint returned no text content.');
    const usage = record(value.usage) ? value.usage : {};
    return { content: message.content, inputTokens: finite(usage.prompt_tokens), outputTokens: finite(usage.completion_tokens), contextTokens: finite(usage.total_tokens) };
  }
  function reportError(error: unknown) {
    if (!current()) return;
    try { context.event('error', { message: error instanceof Error ? error.message : 'The local model endpoint failed.' }); }
    catch { /* Notification cannot prevent settlement. */ }
  }
  async function drain() {
    if (processing) return;
    processing = true;
    try {
      while (current() && queue.length) {
        const wire = queue.shift()!;
        let result: Awaited<ReturnType<typeof requestCompletion>> | undefined;
        try { result = await requestCompletion(wire.text, wire.memory); }
        catch (error) { reportError(error); }
        if (!current()) break;
        if (result) {
          await context.observed(wire.uuid);
          if (!current()) break;
          if (result.content) context.event('assistant.message', { messageId: randomUUID(), content: result.content, inputIds: context.inputIds([wire.uuid]) });
        }
        if (current()) context.event('usage', { usage: { ...EMPTY_USAGE, inputTokens: result?.inputTokens ?? null, outputTokens: result?.outputTokens ?? null, contextTokens: result?.contextTokens ?? null, cost: 0, activity: queue.length ? 'running' : 'idle' } });
      }
    } catch (error) { reportError(error); }
    finally {
      queue.length = 0;
      controller = undefined;
      processing = false;
      // OfficialRuntime.cancel owns the terminal notification for revoked runs.
      if (current()) context.event('settled', { aborted: false });
    }
  }
  const driver: OfficialDriver = {
    models: discovered,
    async submit(wire) { assert(); queue.push(wire); void drain().catch(reportError); },
    async compact() {
      assert();
      // The loopback transport is stateless: every request is already bounded and no
      // native conversation replay exists to discard. Report the adapter-local
      // compaction boundary truthfully without inventing model inference.
      context.event('compaction.start', { reason: 'manual' });
      context.event('compaction.end', { reason: 'manual', aborted: false });
      context.event('settled', { aborted: false });
    },
    async close() { if (closed) return; closed = true; queue.length = 0; controller?.abort(); },
  };
  context.ready(driver);
  return driver;
}
