import type { SDKPartialAssistantMessage } from '@anthropic-ai/claude-agent-sdk';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openClaude, type ClaudeAttemptUsage, type ClaudeSdk } from '../packages/runtime-official/claude.ts';
import { asyncQueue, type DriverContext } from '../packages/runtime-official/internal.ts';
import { openManifest } from '../packages/runtime-official/manifest.ts';
import { normalizeAttemptUsage } from '../packages/runtime/token-usage-normalization.ts';

const wireUuid = '00000000-0000-4000-8000-000000000001';
const otherWireUuid = '00000000-0000-4000-8000-000000000002';

async function fixture(onAttemptUsage?: (evidence: ClaudeAttemptUsage) => void) {
  const dataDir = await mkdtemp(join(tmpdir(), 'claude-usage-'));
  const manifest = await openManifest(dataDir, 'claude-code', 'fixture-thread', null);
  const queue = asyncQueue<unknown>();
  const evidence: ClaudeAttemptUsage[] = [];
  const event = vi.fn();
  let current = true;
  const context: DriverContext = {
    dataDir, taskDir: dirname(manifest.path), manifest,
    mcp: { names: new Set<string>() } as DriverContext['mcp'], modelOnly: true,
    current: () => current, event,
    async observed(uuid) { return uuid === wireUuid ? ['fixture-input'] : []; },
    inputIds(uuids) { return uuids.includes(wireUuid) ? ['fixture-input'] : []; },
    own() {}, ready() {},
  };
  const sdk = {
    query: () => Object.assign(queue[Symbol.asyncIterator](), {
      accountInfo: async () => ({ apiProvider: 'firstParty', subscriptionType: 'max', apiKeySource: 'none' }),
      supportedModels: async () => [],
      getContextUsage: async () => undefined,
      interrupt: async () => ({}),
      close: queue.close,
    }),
  } as unknown as ClaudeSdk;
  const driver = await openClaude(context, sdk, undefined, onAttemptUsage ?? (item => { evidence.push(item); }));
  await driver.submit({ uuid: wireUuid, text: 'fixture prompt', inputIds: ['fixture-input'] });
  const frame = (data: Record<string, unknown>) => queue.push({ parent_tool_use_id: null, session_id: manifest.value.sessionId, ...data });
  const stream = (event: Pick<SDKPartialAssistantMessage['event'], 'type'> & Record<string, unknown>, data = {}) =>
    frame({ type: 'stream_event', event, ...data });
  const start = (id: string, usage: unknown, data = {}) =>
    stream({ type: 'message_start', message: { id, usage, content: [{ text: 'fabricated-private-content' }] } }, data);
  const barrier = async () => {
    const previous = event.mock.calls.length;
    stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'barrier' } });
    await vi.waitFor(() => expect(event.mock.calls.slice(previous)).toContainEqual(['assistant.delta', expect.objectContaining({ delta: 'barrier' })]));
  };
  return {
    evidence, frame, stream, start, barrier, event,
    submitAnother: () => driver.submit({ uuid: otherWireUuid, text: 'queued fixture', inputIds: ['fixture-queued'] }),
    revoke() { current = false; },
    async clean() { await driver.close(); await rm(dataDir, { recursive: true, force: true }); },
  };
}

const baseUsage = { input_tokens: 300, cache_read_input_tokens: 700, cache_creation_input_tokens: 100, output_tokens: 4 };

it('binds a Messages stream to an observed input and amends its exclusive usage once', async () => {
  const fake = await fixture();
  try {
    fake.start('native-response-secret', baseUsage, { user_message_uuid: wireUuid });
    fake.start('native-response-secret', baseUsage, { user_message_uuid: wireUuid });
    fake.stream({ type: 'message_delta', usage: { output_tokens: 180 } });
    fake.stream({ type: 'message_delta', usage: { output_tokens: 200, output_tokens_details: { thinking_tokens: 80 } } });
    fake.stream({ type: 'message_stop' });
    fake.stream({ type: 'message_stop' });
    fake.start('native-response-secret', baseUsage, { user_message_uuid: wireUuid });
    fake.stream({ type: 'message_delta', usage: { output_tokens: 200 } });
    fake.stream({ type: 'message_stop' });
    await fake.barrier();
    const [start, final] = fake.evidence;
    expect(fake.evidence).toHaveLength(2);
    expect(start).toMatchObject({
      wireUuid, phase: 'foreground', attemptScope: 'physical_attempt', dispatch: 'dispatched',
      outcome: 'unknown', source: 'sdk_per_request', format: 'anthropic-messages',
      raw: { input: 300, cacheRead: 700, cacheWrite: 100, output: null, reasoning: null, reportedCost: null },
    });
    expect(final).toMatchObject({ attemptId: start!.attemptId, wireUuid, outcome: 'completed', raw: { input: 300, cacheRead: 700, cacheWrite: 100, output: 200, reasoning: 80, reportedCost: null } });
    const { wireUuid: _wireUuid, ...receipt } = final!;
    expect(normalizeAttemptUsage({
      ...receipt, version: 1, taskKey: 'task', requestId: 'request', parentAttemptId: null,
      owner: { threadId: 'thread', runId: 'run', epoch: 1 },
      binding: { providerId: 'claude-code', modelId: 'fixture-model', accountId: null, configDigest: 'a'.repeat(32) },
      reportedCurrency: null, pricing: null, estimate: null,
    }).normalized).toEqual({ logicalInput: 1100, uncachedInput: 300, cacheReadInput: 700, cacheWriteInput: 100, totalOutput: 200, reasoningSubset: 80 });
    expect(JSON.stringify(fake.evidence)).not.toMatch(/native-response-secret|fabricated-private-content/);
    expect(fake.event.mock.calls.every(([name]) => name !== 'usage.evidence')).toBe(true);
  } finally { await fake.clean(); }
});

it('preserves reported zero and unknown counters and ignores cumulative or opaque usage', async () => {
  const fake = await fixture();
  try {
    fake.start('second-response', { input_tokens: 10, cache_read_input_tokens: 0 }, { user_message_uuids: [wireUuid] });
    fake.stream({ type: 'message_delta', usage: { output_tokens: 0 } });
    fake.stream({ type: 'message_stop' });
    fake.frame({ type: 'system', subtype: 'api_retry', attempt: 2, error: 'fabricated-private-diagnostic' });
    fake.frame({ type: 'result', subtype: 'error_during_execution', is_error: true, usage: baseUsage, modelUsage: { fake: { inputTokens: 10000 } }, total_cost_usd: 123 });
    await fake.barrier();
    expect(fake.evidence).toHaveLength(2);
    expect(fake.evidence[1]?.raw).toEqual({ input: 10, cacheRead: 0, cacheWrite: null, output: 0, reasoning: null, reportedCost: null });
    expect(JSON.stringify(fake.evidence)).not.toMatch(/10000|123|fabricated-private-diagnostic/);
  } finally { await fake.clean(); }
});

it('excludes unowned and subagent streams and does not amend a revoked response', async () => {
  const fake = await fixture();
  try {
    fake.start('prior-run', baseUsage, { user_message_uuid: otherWireUuid });
    fake.stream({ type: 'message_delta', usage: { output_tokens: 100 } });
    fake.stream({ type: 'message_stop' });
    fake.start('subagent', baseUsage, { user_message_uuid: wireUuid, parent_tool_use_id: 'child' });
    fake.start('cancelled-response', baseUsage, { user_message_uuid: wireUuid });
    await fake.barrier();
    expect(fake.evidence).toHaveLength(1);
    fake.revoke();
    fake.stream({ type: 'message_delta', usage: { output_tokens: 200 } });
    fake.stream({ type: 'message_stop' });
    await fake.clean();
    expect(fake.evidence[0]?.raw.output).toBeNull();
    expect(fake.evidence).toHaveLength(1);
  } finally { await fake.clean(); }
});

it('leaves usage opaque when another response overlaps before message_stop', async () => {
  const fake = await fixture();
  try {
    fake.start('first', baseUsage, { user_message_uuid: wireUuid });
    fake.start('overlapping', baseUsage, { user_message_uuid: wireUuid });
    fake.stream({ type: 'message_delta', usage: { output_tokens: 999 } });
    fake.stream({ type: 'message_stop' });
    await fake.barrier();
    expect(fake.evidence).toHaveLength(1);
    expect(fake.evidence[0]?.raw.output).toBeNull();
  } finally { await fake.clean(); }
});

it('leaves a started response partial when a malformed start makes the terminal boundary ambiguous', async () => {
  const fake = await fixture();
  try {
    fake.start('first', baseUsage, { user_message_uuid: wireUuid });
    fake.stream({ type: 'message_start', message: { usage: baseUsage } });
    fake.stream({ type: 'message_delta', usage: { output_tokens: 999 } });
    fake.stream({ type: 'message_stop' });
    await fake.barrier();
    expect(fake.evidence).toHaveLength(1);
    expect(fake.evidence[0]?.raw.output).toBeNull();
  } finally { await fake.clean(); }
});

it('keeps per-response usage partial when server iterations or regressions appear', async () => {
  const fake = await fixture();
  try {
    fake.start('regression', baseUsage, { user_message_uuid: wireUuid });
    fake.stream({ type: 'message_delta', usage: { output_tokens: 100 } });
    fake.stream({ type: 'message_delta', usage: { output_tokens: 99 } });
    fake.stream({ type: 'message_stop' });
    fake.frame({ type: 'system', subtype: 'api_retry' });
    fake.start('iterated', { ...baseUsage, iterations: [{ type: 'message' }] }, { user_message_uuid: wireUuid });
    fake.stream({ type: 'message_delta', usage: { output_tokens: 200 } });
    fake.stream({ type: 'message_stop' });
    await fake.barrier();
    expect(fake.evidence).toHaveLength(1);
    expect(fake.evidence[0]?.raw.output).toBeNull();
  } finally { await fake.clean(); }
});

it('rejects a different native session before inspecting counters', async () => {
  const fake = await fixture();
  try {
    fake.start('foreign', baseUsage, { user_message_uuid: wireUuid, session_id: 'another-session' });
    await vi.waitFor(() => expect(fake.event).toHaveBeenCalledWith('error', { message: 'Claude Code returned a different official session.' }));
    expect(fake.evidence).toEqual([]);
  } finally { await fake.clean(); }
});

it('does not attribute an unstamped response across a queued input boundary', async () => {
  const fake = await fixture();
  try {
    fake.start('first', baseUsage, { user_message_uuid: wireUuid });
    await fake.barrier();
    await fake.submitAnother();
    fake.start('unstamped', baseUsage);
    fake.stream({ type: 'message_delta', usage: { output_tokens: 999 } });
    fake.stream({ type: 'message_stop' });
    await fake.barrier();
    expect(fake.evidence).toHaveLength(1);
    expect(fake.evidence[0]?.raw.output).toBeNull();
  } finally { await fake.clean(); }
});

it('marks a paired terminal response completed while leaving unreported output unknown', async () => {
  const fake = await fixture();
  try {
    fake.start('missing-output', baseUsage, { user_message_uuid: wireUuid });
    fake.stream({ type: 'message_stop' });
    await fake.barrier();
    expect(fake.evidence).toHaveLength(2);
    expect(fake.evidence[1]).toMatchObject({ attemptId: fake.evidence[0]?.attemptId, outcome: 'completed', raw: { output: null, reasoning: null } });
  } finally { await fake.clean(); }
});

it('does not attach another model fallback counters to the original response', async () => {
  const fake = await fixture();
  try {
    fake.start('original', baseUsage, { user_message_uuid: wireUuid });
    fake.stream({ type: 'content_block_start', content_block: { type: 'fallback', to: { model: 'fixture-fallback' } } });
    fake.stream({ type: 'message_delta', usage: { output_tokens: 800 } });
    fake.stream({ type: 'message_stop' });
    await fake.barrier();
    expect(fake.evidence).toHaveLength(1);
    expect(fake.evidence[0]).toMatchObject({ outcome: 'unknown', raw: { output: null } });
  } finally { await fake.clean(); }
});

it('preserves the partial receipt after an assistant error without attributing a late stop', async () => {
  const fake = await fixture();
  try {
    fake.start('errored', baseUsage, { user_message_uuid: wireUuid });
    fake.frame({ type: 'assistant', error: 'server_error' });
    fake.stream({ type: 'message_delta', usage: { output_tokens: 800 } });
    fake.stream({ type: 'message_stop' });
    await fake.barrier();
    expect(fake.evidence).toHaveLength(1);
    expect(fake.evidence[0]).toMatchObject({ outcome: 'unknown', raw: { output: null } });
  } finally { await fake.clean(); }
});
