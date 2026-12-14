import { describe, expect, it } from 'vitest';
import type { Snapshot, WorkspaceEvent } from '../packages/contracts/index.ts';
import {
  createSharedSnapshotRegistry,
  type SharedSnapshotConsumer,
  type SharedSnapshotTransportDeps,
} from '../apps/web/src/snapshot-events.ts';

function makeSnapshot(seq: number, label = 'base'): Snapshot {
  return {
    seq,
    threads: [{ id: 't1', title: `Thread ${label}` }],
    messages: [],
    artifacts: [],
    userStates: [],
    data: [],
    requests: [],
    operations: [],
    resources: [],
    usage: {},
    settings: {},
    activeThreadId: 't1',
  } as unknown as Snapshot;
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface HarnessStream {
  after: number;
  accept: (event: WorkspaceEvent | null) => void;
  connectivity: (online: boolean) => void;
  reconnect: () => Promise<void>;
  stopped: boolean;
}

function createMockTransportDeps(initialSeq = 10, label = 'A') {
  let bootstrapCalls = 0;
  let fetchCalls = 0;
  let workspaceEvents = 0;
  let currentSnapshot = makeSnapshot(initialSeq, label);
  const streams: HarnessStream[] = [];
  let nextBootstrap: (() => Promise<void>) | null = null;
  let nextFetch: (() => Promise<Snapshot>) | null = null;

  const deps: SharedSnapshotTransportDeps = {
    bootstrap: async () => {
      bootstrapCalls += 1;
      if (nextBootstrap) {
        const fn = nextBootstrap;
        nextBootstrap = null;
        return fn();
      }
    },
    fetchSnapshot: async () => {
      fetchCalls += 1;
      if (nextFetch) {
        const fn = nextFetch;
        nextFetch = null;
        return fn();
      }
      return currentSnapshot;
    },
    subscribe: (after, accept, connectivity, reconnect) => {
      const stream: HarnessStream = { after, accept, connectivity, reconnect, stopped: false };
      streams.push(stream);
      return () => { stream.stopped = true; };
    },
    onWorkspaceEvent: event => {
      if (event.type.startsWith('workspace.')) workspaceEvents += 1;
    },
  };

  return {
    deps,
    streams,
    setSnapshot(next: Snapshot) { currentSnapshot = next; },
    setNextBootstrap(fn: () => Promise<void>) { nextBootstrap = fn; },
    setNextFetch(fn: () => Promise<Snapshot>) { nextFetch = fn; },
    counts: () => ({
      bootstrapCalls,
      fetchCalls,
      subscribeCalls: streams.length,
      activeStreams: streams.filter(s => !s.stopped).length,
      workspaceEvents,
    }),
  };
}

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

describe('Shared snapshot transport across split conversation panes (#3711)', () => {
  it('shares one bootstrap, one snapshot fetch, and one EventSource across multiple split panes', async () => {
    const registry = createSharedSnapshotRegistry();
    const mock = createMockTransportDeps(10, 'session-1');
    const gate = deferred<void>();
    mock.setNextBootstrap(() => gate.promise);

    const received: Record<string, Snapshot[]> = { main: [], pane1: [], pane2: [], late: [] };
    const loadedFlags: Record<string, number> = { main: 0, pane1: 0, pane2: 0, late: 0 };

    const makeConsumer = (id: string): SharedSnapshotConsumer => ({
      onSnapshot: snap => { received[id]!.push(snap); },
      onLoaded: () => { loadedFlags[id]! += 1; },
    });

    const transport = registry.get('origin-a|win-1', mock.deps);
    // Mount 3 panes concurrently while startup is still in flight.
    const detachMain = transport.attach(makeConsumer('main'));
    const detachPane1 = transport.attach(makeConsumer('pane1'));
    const detachPane2 = transport.attach(makeConsumer('pane2'));

    expect(transport.consumerCount).toBe(3);
    expect(mock.counts().bootstrapCalls).toBe(1);
    expect(mock.counts().subscribeCalls).toBe(0);

    gate.resolve();
    await flush();

    // Only 1 bootstrap, 1 initial snapshot fetch, and 1 EventSource opened for all 3 panes.
    expect(mock.counts()).toEqual({
      bootstrapCalls: 1,
      fetchCalls: 1,
      subscribeCalls: 1,
      activeStreams: 1,
      workspaceEvents: 0,
    });
    expect(loadedFlags.main).toBe(1);
    expect(loadedFlags.pane1).toBe(1);
    expect(loadedFlags.pane2).toBe(1);
    expect(received.main.at(-1)?.seq).toBe(10);
    expect(received.pane2.at(-1)?.seq).toBe(10);

    // Late 4th split pane attaches after startup: receives cached snapshot immediately with 0 new requests.
    const detachLate = transport.attach(makeConsumer('late'));
    expect(transport.consumerCount).toBe(4);
    expect(loadedFlags.late).toBe(1);
    expect(received.late.at(-1)?.seq).toBe(10);
    expect(mock.counts()).toEqual({
      bootstrapCalls: 1,
      fetchCalls: 1,
      subscribeCalls: 1,
      activeStreams: 1,
      workspaceEvents: 0,
    });

    // Patchable runtime delta updates all 4 panes with 0 snapshot refetches.
    const stream = mock.streams[0]!;
    stream.accept({
      seq: 11,
      id: 'ev-11',
      type: 'runtime.assistant.delta',
      threadId: 't1',
      occurredAt: '2026-12-13T00:00:01Z',
      payload: {
        result: {
          message: {
            id: 'm1',
            threadId: 't1',
            role: 'assistant',
            content: 'hello split panes',
            createdAt: '2026-12-13T00:00:01Z',
            runId: 'r1',
          },
        },
      },
    });
    expect(mock.counts().fetchCalls).toBe(1);
    for (const id of ['main', 'pane1', 'pane2', 'late']) {
      expect(received[id]!.at(-1)?.seq).toBe(11);
      expect(received[id]!.at(-1)?.messages).toHaveLength(1);
    }

    // Structural workspace event triggers ONE shared refetch and ONE workspace-changed dispatch.
    mock.setSnapshot(makeSnapshot(12, 'updated'));
    stream.accept({
      seq: 12,
      id: 'ev-12',
      type: 'workspace.updated',
      threadId: null,
      occurredAt: '2026-12-13T00:00:02Z',
      payload: { result: {} },
    });
    await flush();
    expect(mock.counts().fetchCalls).toBe(2);
    expect(mock.counts().workspaceEvents).toBe(1);
    for (const id of ['main', 'pane1', 'pane2', 'late']) {
      expect(received[id]!.at(-1)?.seq).toBe(12);
    }

    // Closing split panes while main stays open keeps the single stream alive (0 reconnects).
    detachPane1();
    detachPane2();
    detachLate();
    expect(transport.consumerCount).toBe(1);
    expect(mock.counts().activeStreams).toBe(1);
    expect(registry.size()).toBe(1);

    // Closing the last pane tears down the stream and evicts the registry entry.
    detachMain();
    expect(transport.consumerCount).toBe(0);
    expect(mock.counts().activeStreams).toBe(0);
    expect(registry.size()).toBe(0);
  });

  it('handles reconnect without storming and fences stale generations after last unmount', async () => {
    const registry = createSharedSnapshotRegistry();
    const mock = createMockTransportDeps(20, 'gen0');
    const onlineLog: Record<string, boolean[]> = { a: [], b: [] };
    const snapLog: Record<string, number[]> = { a: [], b: [] };

    const t1 = registry.get('origin-a|win-1', mock.deps);
    const detachA = t1.attach({
      onSnapshot: s => snapLog.a.push(s.seq),
      onOnline: v => onlineLog.a.push(v),
    });
    const detachB = t1.attach({
      onSnapshot: s => snapLog.b.push(s.seq),
      onOnline: v => onlineLog.b.push(v),
    });
    await flush();

    // Connectivity drop + single reconnect refreshes once for both panes.
    const stream = mock.streams[0]!;
    stream.connectivity(false);
    mock.setSnapshot(makeSnapshot(25, 'reconnected'));
    await stream.reconnect();
    stream.connectivity(true);

    expect(mock.counts().fetchCalls).toBe(2);
    expect(mock.counts().subscribeCalls).toBe(1);
    expect(onlineLog.a).toEqual([true, false, true]);
    expect(onlineLog.b).toEqual([true, false, true]);
    expect(snapLog.a.at(-1)).toBe(25);
    expect(snapLog.b.at(-1)).toBe(25);

    detachA();
    detachB();
    expect(mock.counts().activeStreams).toBe(0);

    // Stale async startup resolving after unmount must not open an orphan stream.
    const slowFetch = deferred<Snapshot>();
    mock.setNextFetch(() => slowFetch.promise);
    const t2 = registry.get('origin-a|win-1', mock.deps);
    const detachShortLived = t2.attach({ onSnapshot: () => {} });
    await flush();
    detachShortLived();
    slowFetch.resolve(makeSnapshot(30, 'stale-gen'));
    await flush();

    expect(mock.counts().activeStreams).toBe(0);
    expect(registry.size()).toBe(0);
  });

  it('isolates different authenticated session keys and supports startup failure retry recovery', async () => {
    const registry = createSharedSnapshotRegistry();
    const mockA = createMockTransportDeps(1, 'session-A');
    const mockB = createMockTransportDeps(100, 'session-B');

    const snapsA: Snapshot[] = [];
    const snapsB: Snapshot[] = [];
    const errorsA: Array<{ stage: string; retry: () => Promise<void> }> = [];

    // First bootstrap for session A fails; session B succeeds independently.
    mockA.setNextBootstrap(async () => { throw new Error('bootstrap offline'); });

    const transportA = registry.get('https://session-a|win-1', mockA.deps);
    const transportB = registry.get('https://session-b|win-1', mockB.deps);

    const detachA = transportA.attach({
      onSnapshot: s => snapsA.push(s),
      onError: (stage, _err, retry) => errorsA.push({ stage, retry }),
    });
    const detachB = transportB.attach({
      onSnapshot: s => snapsB.push(s),
    });
    await flush();

    expect(errorsA).toHaveLength(1);
    expect(errorsA[0]!.stage).toBe('startup');
    expect(snapsA).toHaveLength(0);
    expect(snapsB).toHaveLength(1);
    expect(snapsB[0]!.seq).toBe(100);
    expect(mockA.counts().activeStreams).toBe(0);
    expect(mockB.counts().activeStreams).toBe(1);

    // Retrying session A recovers without disturbing session B.
    await errorsA[0]!.retry();
    await flush();
    expect(snapsA.at(-1)?.seq).toBe(1);
    expect(mockA.counts().activeStreams).toBe(1);

    // Events on session B never leak into session A.
    mockB.setSnapshot(makeSnapshot(101, 'session-B-next'));
    mockB.streams[0]!.accept({
      seq: 101,
      id: 'ev-b-101',
      type: 'thread.updated',
      threadId: 't1',
      occurredAt: '2026-12-13T00:00:05Z',
      payload: { result: {} },
    });
    await flush();
    expect(snapsB.at(-1)?.seq).toBe(101);
    expect(snapsA.at(-1)?.seq).toBe(1);

    detachA();
    detachB();
    expect(registry.size()).toBe(0);
  });
});
