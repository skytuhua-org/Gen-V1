import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { Options, SDKUserMessage, SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import type { RuntimeEvent, StartRun } from '../packages/contracts/index.ts';
import type { ClaudeSdk } from '../packages/runtime-official/claude.ts';
import { claudeHistoryReceipts } from '../packages/runtime-official/history-command.ts';
import { createOfficialRuntime } from '../packages/runtime-official/index.ts';
import { asyncQueue, type DriverContext, type WireInput } from '../packages/runtime-official/internal.ts';
import { openManifest, readManifest, reconstructClaudeInput, saveManifest } from '../packages/runtime-official/manifest.ts';
import { encodeInput } from '../packages/runtime-pi/input-envelope.ts';
import { deferred } from './fixtures/deferred.ts';

const manifestHook = vi.hoisted(() => ({ beforeProjectionRename: undefined as undefined | (() => Promise<void>) }));
const legacySubmit = vi.hoisted(() => vi.fn<(input: WireInput) => Promise<void>>());
vi.mock('../packages/runtime-official/gemini.ts', () => ({ openGemini: openLegacyDriver }));
vi.mock('../packages/runtime-official/cursor.ts', () => ({ openCursor: openLegacyDriver }));
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>();
  return {
    ...fs,
    async rename(from: string, to: string) {
      if (manifestHook.beforeProjectionRename && to.endsWith('session.json')) {
        const snapshot = JSON.parse(await fs.readFile(from, 'utf8')) as { inputs: Record<string, { claudeProjection?: unknown }> };
        if (Object.values(snapshot.inputs).some(row => row.claudeProjection)) await manifestHook.beforeProjectionRename();
      }
      return fs.rename(from, to);
    },
  };
});

async function openLegacyDriver(context: DriverContext) {
  const driver = { models: [], submit: legacySubmit, compact: async () => {}, close: async () => {} };
  context.ready(driver);
  return driver;
}

const directories: string[] = [];
const cleanups: (() => Promise<void>)[] = [];
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const prompt = '[harness-input:v1] {"inputId":"example"}\nRead @literal and the literal \\u0040.';
const modelId = 'claude-code/fixture-model';
const run = (inputId = 'first'): StartRun => ({
  threadId: 'thread', runId: 'run', epoch: 2, modelId, inputId, inputIds: [inputId, `${inputId}-joined`],
  prompt, resources: [{ id: 'resource@1', kind: 'file', label: 'A@B', writable: false, threadId: 'thread', path: 'fixture.txt', createdAt: '2026-01-01T00:00:00Z' }], sessionPath: null,
});
const semantic = JSON.stringify({ prompt, resources: [{ id: 'resource@1', kind: 'file', label: 'A@B', writable: false }] }).replace(/@/g, '\\u0040');

afterEach(async () => {
  await Promise.allSettled(cleanups.splice(0).map(close => close()));
  await Promise.all(directories.splice(0).map(dataDir => rm(dataDir, { recursive: true, force: true })));
});

async function directory() {
  const dataDir = await mkdtemp(join(tmpdir(), 'official-projection-'));
  directories.push(dataDir);
  return dataDir;
}

function projection(input: StartRun) {
  const canonical = encodeInput(input);
  return {
    version: 1 as const,
    canonicalPrefix: canonical.slice(0, canonical.indexOf('\n') + 1),
    canonicalDigest: sha256(canonical),
    submittedDigest: sha256(semantic),
  };
}

function claude() {
  const frames = asyncQueue<Record<string, unknown>>();
  const sent: SDKUserMessage[] = [];
  let options: Options | undefined;
  const query = ((input: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }) => {
    options = input.options;
    void (async () => { for await (const wire of input.prompt) sent.push(wire); })();
    return Object.assign(frames[Symbol.asyncIterator](), {
      accountInfo: async () => ({ apiProvider: 'firstParty', subscriptionType: 'Claude Max', apiKeySource: 'none' }),
      supportedModels: async () => [{ value: 'fixture-model', displayName: 'Fixture' }],
      setModel: async () => {},
      interrupt: async () => ({}),
      close: () => frames.close(),
    });
  }) as ClaudeSdk['query'];
  return { sdk: { query }, frames, sent, get options() { return options; } };
}

it('uses distinct host UUIDs and identical exact Claude semantic bodies only after manifest admission', async () => {
  const dataDir = await directory();
  const fake = claude();
  const runtime = createOfficialRuntime({ dataDir, modelOnly: true, projectClaudeModelOnlyPrompt: true }, { claudeSdk: fake.sdk });
  cleanups.push(() => runtime.dispose());
  const events: RuntimeEvent[] = [];
  runtime.configure({ onEvent: event => events.push(event), onTool: async () => null });
  await runtime.start(run());
  await runtime.followUp(run('second'));
  await expect.poll(() => fake.sent.length).toBe(2);
  expect(fake.sent.map(message => message.message.content)).toEqual([semantic, semantic]);
  const appended = { ...run('third'), prompt: `${prompt}\nAppend a separate request.` };
  await runtime.followUp(appended);
  await expect.poll(() => fake.sent.length).toBe(3);
  expect(fake.sent[2].message.content).toBe(semantic.replace('0040.', '0040.\\nAppend a separate request.'));
  expect(fake.sent[0].uuid).toBeTruthy();
  expect(fake.sent[1].uuid).toBeTruthy();
  expect(fake.sent[0].uuid).not.toBe(fake.sent[1].uuid);
  expect(JSON.parse(String(fake.sent[0].message.content))).toMatchObject({ prompt, resources: [{ id: 'resource@1' }] });

  const path = String(events.find(event => event.type === 'session')?.sessionPath);
  const persisted = (await readManifest(dataDir, path)).value;
  expect(persisted.inputs[fake.sent[0].uuid!]).toMatchObject({ inputIds: ['first', 'first-joined'], observed: false, claudeProjection: projection(run()) });
  expect(persisted.inputs[fake.sent[1].uuid!]).toMatchObject({ inputIds: ['second', 'second-joined'], observed: false, claudeProjection: projection(run('second')) });
  expect(events.filter(event => event.type === 'input.processing')).toEqual([]);

  const receipt = { type: 'user', session_id: fake.options?.sessionId, uuid: fake.sent[0].uuid, message: { role: 'user', content: semantic } };
  fake.frames.push({ ...receipt, message: { role: 'user', content: 'wrong native body' } });
  fake.frames.push({ type: 'stream_event', session_id: fake.options?.sessionId, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'receipt barrier' } } });
  await expect.poll(() => events.some(event => event.type === 'assistant.delta')).toBe(true);
  expect(events.filter(event => event.type === 'input.processing')).toEqual([]);
  fake.frames.push(receipt);
  fake.frames.push(receipt);
  await expect.poll(() => events.filter(event => event.type === 'input.processing').map(event => event.inputIds)).toEqual([['first', 'first-joined']]);
  fake.frames.push({ ...receipt, uuid: fake.sent[1].uuid });
  await runtime.cancel(run());
  expect((await readManifest(dataDir, path)).value.inputs[fake.sent[1].uuid!].observed).toBe(false);
});

it('continues sending the canonical marker when projection has not been selected', async () => {
  const dataDir = await directory();
  const fake = claude();
  const runtime = createOfficialRuntime({ dataDir, modelOnly: true }, { claudeSdk: fake.sdk });
  cleanups.push(() => runtime.dispose());
  runtime.configure({ onEvent: () => {}, onTool: async () => null });
  await runtime.start(run());
  await expect.poll(() => fake.sent[0]?.message.content).toBe(encodeInput(run()).replace(/@/g, '\\u0040'));
});

it.each(['gemini-cli', 'cursor-sdk'])('keeps the canonical predispatch envelope for unsupported %s projection', async provider => {
  const dataDir = await directory();
  legacySubmit.mockReset().mockResolvedValue(undefined);
  const runtime = createOfficialRuntime({ dataDir, modelOnly: true, projectClaudeModelOnlyPrompt: true });
  cleanups.push(() => runtime.dispose());
  const events: RuntimeEvent[] = [];
  runtime.configure({ onEvent: event => events.push(event), onTool: async () => null });
  const input = { ...run(), modelId: `${provider}/fixture-model` };
  await runtime.start(input);
  expect(legacySubmit).toHaveBeenCalledOnce();
  const wire = legacySubmit.mock.calls[0][0];
  expect(wire).toEqual({ uuid: expect.any(String), text: encodeInput(input), inputIds: input.inputIds });
  const path = String(events.find(event => event.type === 'session')?.sessionPath);
  expect((await readManifest(dataDir, path)).value.inputs[wire.uuid]).toEqual({
    inputIds: input.inputIds, runId: input.runId, epoch: input.epoch, observed: false,
  });
});

it('preserves the captured account for same-context projected follow-ups', async () => {
  const dataDir = await directory();
  const fake = claude();
  const runtime = createOfficialRuntime({ dataDir, modelOnly: true, projectClaudeModelOnlyPrompt: true }, { claudeSdk: fake.sdk });
  cleanups.push(() => runtime.dispose());
  runtime.configure({ onEvent: () => {}, onTool: async () => null });
  await runtime.start({ ...run(), accountId: 'fixture-account-first' });
  await expect(runtime.followUp({ ...run('different-account'), accountId: 'fixture-account-second' })).rejects.toMatchObject({ code: 'RUNTIME_ACCOUNT_MISMATCH' });
  await runtime.followUp({ ...run('same-account'), accountId: 'fixture-account-first' });
  await expect.poll(() => fake.sent.length).toBe(2);
});

it('keeps a projected input unobserved when authority is revoked during predispatch manifest persistence', async () => {
  const dataDir = await directory();
  const fake = claude();
  const runtime = createOfficialRuntime({ dataDir, modelOnly: true, projectClaudeModelOnlyPrompt: true }, { claudeSdk: fake.sdk });
  cleanups.push(() => runtime.dispose());
  const events: RuntimeEvent[] = [];
  runtime.configure({ onEvent: event => events.push(event), onTool: async () => null });
  const persisting = deferred<void>();
  const release = deferred<void>();
  manifestHook.beforeProjectionRename = async () => { persisting.resolve(); await release.promise; };
  const starting = runtime.start(run()).catch(error => error as unknown);
  try {
    await persisting.promise;
    const cancelling = runtime.cancel(run());
    release.resolve();
    await cancelling;
    expect(await starting).toMatchObject({ code: 'OFFICIAL_RUN_ABORTED' });
    expect(fake.sent).toEqual([]);
    expect(events.filter(event => event.type === 'input.processing')).toEqual([]);
    const path = String(events.find(event => event.type === 'session')?.sessionPath);
    expect(Object.values((await readManifest(dataDir, path)).value.inputs)).toEqual([
      expect.objectContaining({ observed: false, claudeProjection: projection(run()) }),
    ]);
  } finally {
    manifestHook.beforeProjectionRename = undefined;
    release.resolve();
    await starting;
  }
});

it('requires an owned live consumed-input echo and rejects error or resumed assistant echoes', async () => {
  const dataDir = await directory();
  const fake = claude();
  const runtime = createOfficialRuntime({ dataDir, modelOnly: true, projectClaudeModelOnlyPrompt: true }, { claudeSdk: fake.sdk });
  cleanups.push(() => runtime.dispose());
  const events: RuntimeEvent[] = [];
  runtime.configure({ onEvent: event => events.push(event), onTool: async () => null });
  await runtime.start(run());
  await expect.poll(() => fake.sent.length).toBe(1);
  expect(events.filter(event => event.type === 'input.processing')).toEqual([]);
  const uuid = fake.sent[0].uuid;
  const echo = { type: 'assistant', session_id: fake.options?.sessionId, parent_tool_use_id: null, user_message_uuid: uuid, user_message_uuids: [uuid] };
  fake.frames.push({ ...echo, error: 'authentication_failed', message: { role: 'assistant', content: [{ type: 'text', text: 'synthetic error' }] } });
  await expect.poll(() => events.some(event => event.type === 'error')).toBe(true);
  expect(events.filter(event => event.type === 'input.processing')).toEqual([]);

  fake.frames.push({ ...echo, resume_reason: 'interrupted_turn', message: { role: 'assistant', content: [{ type: 'text', text: 'resumed echo' }] } });
  await expect.poll(() => events.some(event => event.type === 'assistant.message' && event.content === 'resumed echo')).toBe(true);
  expect(events.filter(event => event.type === 'input.processing')).toEqual([]);

  fake.frames.push({ ...echo, message: { role: 'assistant', content: [{ type: 'text', text: 'owned response' }] } });
  await expect.poll(() => events.filter(event => event.type === 'input.processing').map(event => event.inputIds)).toEqual([['first', 'first-joined']]);
});

it.each(['different provider', 'different epoch'] as const)('rejects a projected receipt with a %s', async mismatch => {
  const dataDir = await directory();
  const manifest = await openManifest(dataDir, mismatch === 'different provider' ? 'gemini-cli' : 'claude-code', 'thread', null);
  manifest.value.sessionId = 'native-fixture';
  const receipt = { inputIds: ['first', 'first-joined'], runId: 'run', epoch: mismatch === 'different epoch' ? 3 : 2, observed: false, claudeProjection: projection(run()) };
  manifest.value.inputs['host-uuid'] = receipt;
  await expect(saveManifest(manifest)).rejects.toMatchObject({ code: 'OFFICIAL_SESSION_MISMATCH' });
});

it('rejects changes to the content digest for an already persisted projected wire UUID', async () => {
  const dataDir = await directory();
  const manifest = await openManifest(dataDir, 'claude-code', 'thread', null);
  manifest.value.sessionId = 'native-fixture';
  const receipt = { inputIds: ['first', 'first-joined'], runId: 'run', epoch: 2, observed: false, claudeProjection: projection(run()) };
  manifest.value.inputs['host-uuid'] = receipt;
  await saveManifest(manifest);
  receipt.claudeProjection.submittedDigest = sha256('different content');
  await expect(saveManifest(manifest)).rejects.toMatchObject({ code: 'OFFICIAL_SESSION_MISMATCH' });
});

async function nativeHistory() {
  const dataDir = await directory();
  const state = await openManifest(dataDir, 'claude-code', 'thread', null);
  state.value.sessionId = 'native-fixture';
  const submitted = projection(run());
  const inputIds = ['first', 'first-joined'];
  state.value.inputs['host-uuid'] = { inputIds, runId: 'run', epoch: 2, observed: false, claudeProjection: submitted };
  state.value.inputs['legacy-uuid'] = { inputIds: ['legacy', 'legacy-joined'], runId: 'run', epoch: 2, observed: false };
  await saveManifest(state);
  const native: SessionMessage = {
    type: 'user', uuid: 'host-uuid', session_id: 'native-fixture', parent_tool_use_id: null, parent_agent_id: null,
    message: { role: 'user', content: [{ type: 'text', text: semantic }] },
  };
  const proof = { version: 1 as const, sessionId: 'native-fixture', canonicalDigest: submitted.canonicalDigest, submittedDigest: submitted.submittedDigest };
  return { dataDir, state, native, submitted, inputIds, proof };
}

it('recovers the exact projected canonical input while preserving the legacy marker path', async () => {
  const f = await nativeHistory();
  expect(reconstructClaudeInput(f.submitted, semantic)).toBe(encodeInput(run()));
  const legacy = { ...f.native, uuid: 'legacy-uuid', message: { role: 'user', content: encodeInput(run('legacy')) } };
  expect(claudeHistoryReceipts([f.native, legacy], (await readManifest(f.dataDir, f.state.path)).value)).toEqual([
    { uuid: 'host-uuid', inputIds: f.inputIds, claudeProjection: f.proof },
    { uuid: 'legacy-uuid', inputIds: ['legacy', 'legacy-joined'] },
  ]);
});

it('rejects foreign, non-main, tampered and truncated native rows without a legacy fallback for projected UUIDs', async () => {
  const f = await nativeHistory();
  expect(claudeHistoryReceipts([
    { ...f.native, uuid: 'unknown-uuid' },
    { ...f.native, session_id: 'other-native-session' },
    { ...f.native, parent_agent_id: 'child' },
    { ...f.native, parent_tool_use_id: 'foreign-tool-result' },
    { ...f.native, message: { role: 'user', content: semantic.replace('A', 'B') } },
    { ...f.native, message: { role: 'user', content: semantic.slice(0, -1) } },
    { ...f.native, message: { role: 'user', content: encodeInput(run()) } },
  ], f.state.value)).toEqual([]);
});

it('requires the parent manifest to match both digests and session on projected history recovery', async () => {
  const f = await nativeHistory();
  const projectedReceipt = { uuid: 'host-uuid', inputIds: f.inputIds };
  let returned: (typeof projectedReceipt & { claudeProjection?: typeof f.proof })[] = [projectedReceipt];
  const runtime = createOfficialRuntime({ dataDir: f.dataDir }, { claudeHistory: async () => returned });
  cleanups.push(() => runtime.dispose());
  expect(await runtime.history(f.state.path)).toEqual([]);
  returned = [{ ...projectedReceipt, claudeProjection: { ...f.proof, sessionId: 'wrong-session' } }];
  expect(await runtime.history(f.state.path)).toEqual([]);
  returned = [{ ...projectedReceipt, claudeProjection: { ...f.proof, submittedDigest: sha256('other submitted bytes') } }];
  expect(await runtime.history(f.state.path)).toEqual([]);
  returned = [{ ...projectedReceipt, claudeProjection: { ...f.proof, canonicalDigest: sha256('other canonical bytes') } }];
  expect(await runtime.history(f.state.path)).toEqual([]);
  returned = [{ ...projectedReceipt, claudeProjection: f.proof }];
  expect(await runtime.history(f.state.path)).toEqual(f.inputIds);
  expect((await readManifest(f.dataDir, f.state.path)).value.inputs['host-uuid'].observed).toBe(true);
});
