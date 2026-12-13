import type { CompactionOutcomeV1, Message, RuntimeUsage, Snapshot, WorkspaceEvent } from '../../../packages/contracts';
import { MODEL_REQUEST_OBSERVATION_LIMIT, modelRequestObservationV1Schema, type ModelRequestObservationV1 } from '../../../packages/contracts/model-request';

const usageActivities = new Set<RuntimeUsage['activity']>(['idle', 'running', 'compacting', 'retrying', 'queued', 'starting', 'generating', 'tool', 'cleanup']);
const finiteOrNull = (value: unknown): boolean => value === null || typeof value === 'number' && Number.isFinite(value);

// Validate only the renderer-critical invariant paths. Unknown extension
// fields intentionally pass through unchanged; malformed identity or scalar
// types must never enter the last-good snapshot.
function validMessage(value: unknown): value is Message {
  if (!value || typeof value !== 'object') return false;
  const message = value as Record<string, unknown>;
  return typeof message.id === 'string' && message.id.length > 0
    && typeof message.threadId === 'string' && message.threadId.length > 0
    && (message.role === 'user' || message.role === 'assistant' || message.role === 'activity')
    && typeof message.content === 'string'
    && typeof message.createdAt === 'string'
    && (message.runId === undefined || message.runId === null || typeof message.runId === 'string');
}

function validUsage(value: unknown): value is RuntimeUsage {
  if (!value || typeof value !== 'object') return false;
  const usage = value as Record<string, unknown>;
  for (const key of ['contextTokens', 'contextWindow', 'inputTokens', 'outputTokens', 'cost', 'sessionPercent', 'weeklyPercent'] as const)
    if (!finiteOrNull(usage[key])) return false;
  for (const key of ['cacheReadTokens', 'cacheWriteTokens'] as const)
    if (key in usage && !finiteOrNull(usage[key])) return false;
  return typeof usage.activity === 'string' && usageActivities.has(usage.activity as RuntimeUsage['activity']);
}

const compactionOutcomeStatuses = new Set<CompactionOutcomeV1['status']>(['completed', 'cancelled', 'failed']);
const tokenOrNull = (value: unknown): value is number | null => value === null || typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Extract the typed ephemeral compaction outcome without changing snapshot patching. */
export function compactionOutcomeFromRuntimeEvent(event: WorkspaceEvent): CompactionOutcomeV1 | undefined {
  if (event.type !== 'runtime.compaction.end' || !event.threadId) return;
  const compaction = (event.payload as { result?: { compaction?: unknown } } | null)?.result?.compaction;
  if (!compaction || typeof compaction !== 'object') return;
  const value = compaction as Record<keyof CompactionOutcomeV1, unknown>;
  if (value.version !== 1 || !compactionOutcomeStatuses.has(value.status as CompactionOutcomeV1['status']) || typeof value.reason !== 'string' || !value.reason ||
    typeof value.runId !== 'string' || !value.runId || value.threadId !== event.threadId || typeof value.completedAt !== 'string' || !value.completedAt ||
    !tokenOrNull(value.beforeContextTokens) || !tokenOrNull(value.afterContextTokens)) return;
  return compaction as CompactionOutcomeV1;
}

/** Return the owning compaction run id projected with a start/end event. */
export function compactionRunIdFromRuntimeEvent(event: WorkspaceEvent): string | undefined {
  const runId = (event.payload as { result?: { runId?: unknown } } | null)?.result?.runId;
  return typeof runId === 'string' && runId ? runId : undefined;
}

export interface CompactionFeed { activeRunId?: string; sessionPath?: string | null; outcome?: CompactionOutcomeV1 }
export interface CompactionFeedReduction { feeds: Record<string, CompactionFeed>; outcome?: CompactionOutcomeV1 }

/** Reduce compaction lifecycle events into exact per-thread ephemeral outcome state. */
export function reduceCompactionFeeds(current: Record<string, CompactionFeed>, event: WorkspaceEvent, thread?: { sessionPath?: string | null; runId?: string | null }): CompactionFeedReduction {
  if (!event.threadId || event.type !== 'runtime.compaction.start' && event.type !== 'runtime.compaction.end') return { feeds: current };
  const threadId = event.threadId;
  if (event.type === 'runtime.compaction.start') {
    const activeRunId = compactionRunIdFromRuntimeEvent(event), sessionPath = thread?.sessionPath;
    const existing = current[threadId];
    if (existing && existing.activeRunId === activeRunId && existing.sessionPath === sessionPath && !existing.outcome) return { feeds: current };
    return { feeds: { ...current, [threadId]: { activeRunId, sessionPath } } };
  }
  const outcome = compactionOutcomeFromRuntimeEvent(event);
  if (!outcome) return { feeds: current };
  const active = current[threadId];
  const activeRunId = active ? active.activeRunId : thread?.runId;
  const sessionPath = active ? active.sessionPath : thread?.sessionPath;
  if (!activeRunId || activeRunId !== outcome.runId) return { feeds: current };
  if (sessionPath !== thread?.sessionPath) return { feeds: current };
  return { feeds: { ...current, [threadId]: { sessionPath: thread?.sessionPath, outcome } }, outcome };
}

// Patch the cached snapshot for the streaming-runtime event kinds whose
// payloads carry the upserted entity. Anything structural (thread status,
// artifacts, requests, outbox, settled) returns null so the caller refetches
// the whole snapshot once per real change instead of once per chunk.
export function applyRuntimeEvent(snapshot: Snapshot, event: WorkspaceEvent): Snapshot | null {
  if (!event.threadId || !event.type.startsWith('runtime.')) return null;
  // A snapshot already past this event carries its change. Patching anyway
  // would regress seq, letting an older refresh clobber a newer one.
  if (event.seq <= snapshot.seq) return snapshot;
  const result = (event.payload as { result?: unknown } | null)?.result;
  if (!result || typeof result !== 'object') return null;
  if (event.type === 'runtime.assistant.delta' || event.type === 'runtime.assistant.message' || event.type === 'runtime.activity') {
    const message = (result as { message?: unknown }).message;
    if (!validMessage(message) || message.threadId !== event.threadId) return null;
    const known = snapshot.messages.some(item => item.id === message.id);
    const messages = known ? snapshot.messages.map(item => item.id === message.id ? message : item) : insertByCreatedAt(snapshot.messages, message);
    // A stream append retains the current rows. Only a fresh host snapshot
    // replaces the window and can change how many older rows are hidden.
    // A late event for an earlier row is inserted in createdAt order so the
    // transcript stays ordered and paging does not develop a permanent gap.
    return { ...snapshot, seq: event.seq, messages };
  }
  if (event.type === 'runtime.usage' || event.type === 'runtime.context.request' || event.type === 'runtime.context.host' || event.type === 'runtime.compaction.start' || event.type === 'runtime.compaction.end') {
    const usage = (result as { usage?: unknown }).usage;
    if (!validUsage(usage)) return null;
    return { ...snapshot, seq: event.seq, usage: { ...snapshot.usage, [event.threadId]: usage } };
  }
  if (event.type === 'runtime.model.observation') {
    const parsed = modelRequestObservationV1Schema.safeParse((result as { modelRequest?: unknown }).modelRequest);
    if (!parsed.success || parsed.data.owner.threadId !== event.threadId) return null;
    const observation: ModelRequestObservationV1 = parsed.data;
    const requests = { ...(snapshot.modelRequests ?? {}) };
    const list = requests[event.threadId] ?? [];
    const exists = list.some(item => item.requestId === observation.requestId);
    // SQLite updates the existing row in place. The event projection must
    // retain that order so the same request ages out on update and reload.
    requests[event.threadId] = exists
      ? list.map(item => item.requestId === observation.requestId ? observation : item)
      : [...list, observation].slice(-MODEL_REQUEST_OBSERVATION_LIMIT);
    return { ...snapshot, seq: event.seq, modelRequests: requests };
  }
  return null;
}

// Compare createdAt only. Ids are random, not chronological: tiebreaking on
// id would invert the stream order of same-timestamp appends. Ties insert
// after the existing row, which is the streaming order they arrived in.
const compareByCreatedAt = (left: Message, right: Message) =>
  left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0;

function insertByCreatedAt(messages: Message[], message: Message): Message[] {
  let index = messages.length;
  while (index > 0 && compareByCreatedAt(messages[index - 1]!, message) > 0) index--;
  return [...messages.slice(0, index), message, ...messages.slice(index)];
}

// Coalesced snapshot refresh with bounded stale re-fetch. A structural event
// invalidates the cached snapshot and starts one shared fetch. When a patchable
// delta lands mid-flight it advances the applied sequence past whatever the
// fetch captured, so the arriving snapshot is dropped as stale — and with it
// the structural change that triggered the refresh. Dropping must not consume
// the invalidation: re-fetch instead, bounded so a continuously streaming
// thread cannot starve the loop. A structural change persists in the store, so
// each retry converges once the stream leaves a gap.
export function createSnapshotRefresh(options: {
  fetchSnapshot: () => Promise<Snapshot>;
  applySnapshot: (value: Snapshot) => void;
  currentSeq: () => number;
  maxStaleRefetches?: number;
}): { refresh: () => Promise<void> } {
  const maxStaleRefetches = options.maxStaleRefetches ?? 3;
  let pending: Promise<void> | null = null;
  let again = false;
  const refresh = (): Promise<void> => {
    if (pending) { again = true; return pending; }
    const run = (async () => {
      let staleRefetches = 0;
      do {
        again = false;
        const fetched = await options.fetchSnapshot();
        options.applySnapshot(fetched);
        if (options.currentSeq() > fetched.seq && staleRefetches < maxStaleRefetches) {
          staleRefetches += 1;
          again = true;
        }
      } while (again);
    })();
    pending = run;
    return run.finally(() => { if (pending === run) pending = null; });
  };
  return { refresh };
}

export interface SharedSnapshotConsumer {
  onSnapshot: (snapshot: Snapshot) => void;
  onLoaded?: () => void;
  onEvent?: (event: WorkspaceEvent) => void;
  onOnline?: (online: boolean) => void;
  onError?: (stage: 'startup' | 'sync', error: unknown, retry: () => Promise<void>) => void;
}

export interface SharedSnapshotTransportDeps {
  bootstrap: () => Promise<void>;
  fetchSnapshot: () => Promise<Snapshot>;
  subscribe: (
    after: number,
    accept: (event: WorkspaceEvent | null) => void,
    connectivity: (online: boolean) => void,
    reconnect: () => Promise<void>,
  ) => () => void;
  onWorkspaceEvent?: (event: WorkspaceEvent) => void;
  maxStaleRefetches?: number;
}

interface SharedSnapshotTransport {
  readonly sessionKey: string;
  readonly generation: number;
  readonly consumerCount: number;
  readonly loaded: boolean;
  readonly online: boolean;
  readonly snapshot: Snapshot | null;
  attach: (consumer: SharedSnapshotConsumer) => () => void;
  refresh: (value?: Snapshot) => Promise<void>;
  apply: (value: Snapshot) => void;
  dispose: () => void;
}

/**
 * Reference-counted snapshot bootstrap + SSE transport scoped to one
 * authenticated session key. Multiple split conversation panes share one
 * bootstrap, one coalesced snapshot refresh loop, and one EventSource stream
 * while keeping per-pane selection, drafts, and local UI state isolated.
 */
function createSharedSnapshotTransport(
  sessionKey: string,
  deps: SharedSnapshotTransportDeps,
  onEmpty?: () => void,
): SharedSnapshotTransport {
  const consumers = new Set<SharedSnapshotConsumer>();
  let snapshot: Snapshot | null = null;
  let loaded = false;
  let online = true;
  let generation = 0;
  let startupPromise: Promise<void> | null = null;
  let stopStream: (() => void) | null = null;

  const broadcastSnapshot = (value: Snapshot) => {
    for (const consumer of [...consumers]) consumer.onSnapshot(value);
  };
  const broadcastLoaded = () => {
    for (const consumer of [...consumers]) consumer.onLoaded?.();
  };
  const broadcastOnline = (value: boolean) => {
    if (online === value) return;
    online = value;
    for (const consumer of [...consumers]) consumer.onOnline?.(value);
  };
  const broadcastError = (stage: 'startup' | 'sync', error: unknown, retry: () => Promise<void>) => {
    for (const consumer of [...consumers]) consumer.onError?.(stage, error, retry);
  };

  const apply = (value: Snapshot) => {
    if (snapshot && value.seq < snapshot.seq) return;
    snapshot = value;
    broadcastSnapshot(value);
  };

  let refresher = createSnapshotRefresh({
    fetchSnapshot: deps.fetchSnapshot,
    applySnapshot: apply,
    currentSeq: () => snapshot?.seq ?? 0,
    maxStaleRefetches: deps.maxStaleRefetches,
  });

  const refresh = async (value?: Snapshot): Promise<void> => {
    if (value) { apply(value); return; }
    await refresher.refresh();
  };

  const openStream = (activeGeneration: number) => {
    if (activeGeneration !== generation || consumers.size === 0 || stopStream) return;
    stopStream = deps.subscribe(
      snapshot?.seq ?? 0,
      event => {
        if (activeGeneration !== generation || consumers.size === 0) return;
        if (event === null) {
          void refresh().catch(cause => {
            if (activeGeneration === generation && consumers.size > 0) broadcastError('sync', cause, () => refresh());
          });
          return;
        }
        deps.onWorkspaceEvent?.(event);
        for (const consumer of [...consumers]) consumer.onEvent?.(event);
        const patched = snapshot ? applyRuntimeEvent(snapshot, event) : null;
        if (patched) apply(patched);
        else void refresh().catch(cause => {
          if (activeGeneration === generation && consumers.size > 0) broadcastError('sync', cause, () => refresh());
        });
      },
      value => {
        if (activeGeneration === generation && consumers.size > 0) broadcastOnline(value);
      },
      async () => {
        if (activeGeneration !== generation || consumers.size === 0) return;
        await refresh();
      },
    );
  };

  const start = (): Promise<void> => {
    if (loaded) return Promise.resolve();
    if (startupPromise) return startupPromise;
    const activeGeneration = generation;
    const run = (async () => {
      await deps.bootstrap();
      if (activeGeneration !== generation || consumers.size === 0) return;
      await refresh();
      if (activeGeneration !== generation || consumers.size === 0) return;
      loaded = true;
      broadcastLoaded();
      openStream(activeGeneration);
    })();
    startupPromise = run;
    return run.finally(() => {
      if (startupPromise === run) startupPromise = null;
    });
  };

  const teardown = () => {
    generation += 1;
    const stop = stopStream;
    stopStream = null;
    startupPromise = null;
    loaded = false;
    snapshot = null;
    online = true;
    refresher = createSnapshotRefresh({
      fetchSnapshot: deps.fetchSnapshot,
      applySnapshot: apply,
      currentSeq: () => snapshot?.seq ?? 0,
      maxStaleRefetches: deps.maxStaleRefetches,
    });
    stop?.();
  };

  const attach = (consumer: SharedSnapshotConsumer): (() => void) => {
    consumers.add(consumer);
    consumer.onOnline?.(online);
    if (snapshot) consumer.onSnapshot(snapshot);
    if (loaded) {
      consumer.onLoaded?.();
    } else {
      const retry = async () => {
        await start();
      };
      void start().catch(cause => {
        if (consumers.has(consumer)) consumer.onError?.('startup', cause, retry);
      });
    }
    return () => {
      if (!consumers.delete(consumer)) return;
      if (consumers.size === 0) {
        teardown();
        onEmpty?.();
      }
    };
  };

  return {
    sessionKey,
    get generation() { return generation; },
    get consumerCount() { return consumers.size; },
    get loaded() { return loaded; },
    get online() { return online; },
    get snapshot() { return snapshot; },
    attach,
    refresh,
    apply,
    dispose() {
      consumers.clear();
      teardown();
      onEmpty?.();
    },
  };
}

export interface SharedSnapshotRegistry {
  get: (sessionKey: string, deps: SharedSnapshotTransportDeps) => SharedSnapshotTransport;
  size: () => number;
  clear: () => void;
}

/** Session-keyed registry isolating transports across different authenticated sessions. */
export function createSharedSnapshotRegistry(): SharedSnapshotRegistry {
  const transports = new Map<string, SharedSnapshotTransport>();
  return {
    get(sessionKey, deps) {
      let existing = transports.get(sessionKey);
      if (!existing) {
        const created = createSharedSnapshotTransport(sessionKey, deps, () => {
          if (transports.get(sessionKey) === created) transports.delete(sessionKey);
        });
        transports.set(sessionKey, created);
        existing = created;
      }
      return existing;
    },
    size: () => transports.size,
    clear() {
      for (const transport of [...transports.values()]) transport.dispose();
      transports.clear();
    },
  };
}

export const defaultSharedSnapshotRegistry = createSharedSnapshotRegistry();
