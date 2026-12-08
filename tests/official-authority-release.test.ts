import {deferred} from './fixtures/deferred.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { RuntimeEvent, StartRun } from '../packages/contracts/index.ts';
import { createOfficialRuntime } from '../packages/runtime-official/index.ts';

// #3741 (audit L-RUN2) — settled authority objects must not accumulate in the
// runs registry for the process lifetime, and a late-finishing close must never
// evict a newer authority that has since taken ownership of the same thread.

function queue<T>() {
  const values: T[] = [];
  let wake = deferred<void>();
  let stopped = false;
  return {
    push(value: T) { values.push(value); wake.resolve(); },
    stop() { stopped = true; wake.resolve(); },
    async *[Symbol.asyncIterator]() {
      while (!stopped) {
        if (!values.length) { await wake.promise; wake = deferred<void>(); }
        while (values.length) yield values.shift()!;
      }
    },
  };
}

type SdkMessage = {type?:string;session_id?:string;subtype?:string;message?:unknown;user_message_uuids?:unknown[];queued_turn_count?:number};

/** A claude-sdk fake where every query() call gets an independent session stream. */
function sessions() {
  const instances: {events:ReturnType<typeof queue<SdkMessage>>;accepted:unknown[];close:ReturnType<typeof vi.fn>;closeBarrier?:Promise<void>}[] = [];
  const query = vi.fn(({ prompt }: { prompt: AsyncIterable<unknown>; options?: Record<string, unknown> }) => {
    const events = queue<SdkMessage>();
    const accepted: unknown[] = [];
    const instance = { events, accepted, close: vi.fn(() => events.stop()), closeBarrier: undefined as Promise<void> | undefined };
    instances.push(instance);
    void (async () => { for await (const input of prompt) accepted.push(input); })();
    return Object.assign(events[Symbol.asyncIterator](), {
      accountInfo: vi.fn(async () => ({ apiProvider: 'firstParty', subscriptionType: 'Claude Max', apiKeySource: 'none' })),
      supportedModels: vi.fn(async () => [{ value: 'advertised-model', displayName: 'Official model', description: '', supportedEffortLevels: [] }]),
      supportedCommands: vi.fn(async () => []),
      setModel: vi.fn(async () => {}),
      setMcpServers: vi.fn(async () => ({ added: ['host'], removed: [], errors: {} })),
      applyFlagSettings: vi.fn(async () => {}),
      getContextUsage: vi.fn(async () => ({ totalTokens: 1, maxTokens: 100, categories: [] })),
      interrupt: vi.fn(async () => ({})),
      close() { instance.close(); if (instance.closeBarrier) return instance.closeBarrier; },
    });
  });
  return { query, instances };
}

const directories: string[] = [];
afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

const run = (extra: Partial<StartRun> = {}): StartRun => ({ threadId: 'thread', runId: 'run-1', epoch: 1, modelId: 'claude-code/advertised-model', inputId: 'input-1', prompt: 'hello', resources: [], sessionPath: null, ...extra });

it('releases a fully settled authority so a later same-epoch start is admitted', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'official-release-')); directories.push(dataDir);
  const fake = sessions();
  const events: RuntimeEvent[] = [];
  const runtime = createOfficialRuntime({ dataDir }, { claudeSdk: { query: fake.query } as never, claudeHistory: async () => [] });
  runtime.configure({ onEvent: event => events.push(event), onTool: async () => null });
  try {
    await runtime.start(run());
    await vi.waitFor(() => expect(fake.instances).toHaveLength(1));
    const first = fake.instances[0]!;
    await vi.waitFor(() => expect(first.accepted).toHaveLength(1));
    first.events.push({ type: 'result', subtype: 'success', user_message_uuids: [], queued_turn_count: 0 });
    await vi.waitFor(() => expect(events.some(event => event.type === 'settled')).toBe(true));
    // Before the fix the retired authority still owned the runs entry, so a
    // same-epoch start was rejected as stale forever. Fully settled ownership
    // is obsolete: admission is legitimate because no conflict can exist.
    await runtime.start(run({ runId: 'run-2', inputId: 'input-2' }));
    await vi.waitFor(() => expect(fake.instances.length).toBeGreaterThanOrEqual(2));
  } finally { await runtime.dispose().catch(() => {}); }
});

it('keeps same-epoch ownership fenced after a non-settled startup failure', async () => {
 const dataDir = await mkdtemp(join(tmpdir(), 'official-release-fence-')); directories.push(dataDir);
 const fake = sessions();
 const runtime = createOfficialRuntime({ dataDir }, { claudeSdk: { query: fake.query } as never, claudeHistory: async () => [] });
 runtime.configure({ onEvent: () => {}, onTool: async () => null });
 try {
   // A startup failure is not settlement: the input outcome is uncertain, so
   // the ownership fence must survive teardown rather than releasing the registry.
   await runtime.start(run());
   await vi.waitFor(() => expect(fake.instances).toHaveLength(1));
   await runtime.cancel(run());
   await expect(runtime.start(run({ runId: 'run-2', inputId: 'input-2' }))).rejects.toMatchObject({ code: 'OFFICIAL_STALE_RUN' });
   // A newer epoch is still admitted normally — the fence is ownership, not a wedge.
   await runtime.start(run({ runId: 'run-3', epoch: 2, inputId: 'input-3' }));
   await vi.waitFor(() => expect(fake.instances.length).toBeGreaterThanOrEqual(2));
 } finally { await runtime.dispose().catch(() => {}); }
});

it('a late-finishing close never evicts the newer owner of the same thread', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'official-release-race-')); directories.push(dataDir);
  const fake = sessions();
  const events: RuntimeEvent[] = [];
  const runtime = createOfficialRuntime({ dataDir }, { claudeSdk: { query: fake.query } as never, claudeHistory: async () => [] });
  runtime.configure({ onEvent: event => events.push(event), onTool: async () => null });
  try {
    await runtime.start(run());
    await vi.waitFor(() => expect(fake.instances).toHaveLength(1));
    const first = fake.instances[0]!;
    await vi.waitFor(() => expect(first.accepted).toHaveLength(1));
    // Hold the first authority's teardown open, then settle it.
    const barrier = deferred<void>();
    first.closeBarrier = barrier.promise;
    first.events.push({ type: 'result', subtype: 'success', user_message_uuids: [], queued_turn_count: 0 });
    // Admit the newer epoch while the old close is still in flight. Admission
    // registers ownership synchronously; the old close finishes afterwards.
    const second = runtime.start(run({ runId: 'run-2', epoch: 2, inputId: 'input-2' }));
    void second.catch(() => {});
    await new Promise(resolve => setImmediate(resolve));
    barrier.resolve();
    await second;
    await vi.waitFor(() => expect(fake.instances.length).toBeGreaterThanOrEqual(2));
    // The newer owner still holds the thread: its stream events publish and a
    // follow-up is delivered rather than aborted as revoked.
    const newer = fake.instances[1]!;
    newer.events.push({ type: 'assistant', message: { content: [{ type: 'text', text: 'newer owner alive' }] } });
    await vi.waitFor(() => expect(events.some(event => event.type === 'assistant.message' && event.runId === 'run-2')).toBe(true));
    await runtime.followUp(run({ runId: 'run-2', epoch: 2, inputId: 'input-3', prompt: 'follow up' }));
    await vi.waitFor(() => expect(newer.accepted.length).toBeGreaterThanOrEqual(2));
  } finally { await runtime.dispose().catch(() => {}); }
});
