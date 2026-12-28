import { useEffect, useMemo, useRef, useState } from 'react';
import type { Snapshot, Thread } from '../../../packages/contracts';
import { formatTurnDuration } from './time-format';
import { useTurnElapsed } from './TurnDuration';
import { plainSummary } from './plain-summary';

export const RUN_ACTIVITY_LABELS: Record<string, string> = {
  queued: 'Queued for account…',
  starting: 'Starting runtime…',
  generating: 'Generating…',
  tool: 'Running tool…',
  cleanup: 'Cleaning up…',
  compacting: 'Compacting context…',
};

export const threadWorking = (thread: Thread | undefined | null) =>
  Boolean(thread?.runId) || thread?.status === 'working';

export const runProgressSpeechText = (stalled: boolean, label: string | undefined, fallback: string) =>
  stalled ? 'Still working.' : label ?? fallback;

export function formatElapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// When a run started as far as this session can tell; keyed per run so a new
// run on the same thread resets the clock.
const firstSeen = new Map<string, number>();
let latestSnapshotSequence = -1;

// Progress views unmount when work finishes. Retire their clocks from accepted
// complete snapshots, while keeping live clocks across view changes. Nested
// workspaces may receive an older snapshot after another view accepted a newer one.
export function reconcileRunProgress(snapshot: Pick<Snapshot, 'seq' | 'threads'>) {
  if (snapshot.seq < latestSnapshotSequence) return;
  latestSnapshotSequence = snapshot.seq;
  const active = new Set(snapshot.threads.filter(threadWorking).map(thread => `${thread.id}:${thread.runId ?? ''}`));
  for (const key of firstSeen.keys()) if (!active.has(key)) firstSeen.delete(key);
}

export function useRunProgress(thread: Thread | undefined, snapshot: Snapshot) {
  const working = threadWorking(thread);
  const id = thread?.id;
  const runKey = id ? `${id}:${thread?.runId ?? ''}` : undefined;
  const [now, setNow] = useState(() => Date.now());

  const activity = id ? snapshot.usage[id]?.activity : undefined;
  const label = activity ? RUN_ACTIVITY_LABELS[activity] : undefined;

  const lastActivity = useRef(activity);
  const lastEvent = useRef(0);
  if (working && runKey && snapshot.seq >= latestSnapshotSequence && !firstSeen.has(runKey)) firstSeen.set(runKey, Date.now());
  if (lastActivity.current !== activity) {
    lastActivity.current = activity;
    lastEvent.current = Date.now();
  }

  const lastMessageAt = useMemo(() => {
    if (!id) return 0;
    let latest = 0;
    for (const message of snapshot.messages)
      if (message.threadId === id) {
        const at = Date.parse(message.createdAt);
        if (at > latest) latest = at;
      }
    return latest;
  }, [id, snapshot.messages]);

  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [working, runKey]);

  const timingStartedAt = thread?.runId ? snapshot.turnTimings?.find(item => item.runId === thread.runId && !item.endedAt)?.startedAt : undefined;
  const storedElapsed = useTurnElapsed(timingStartedAt);
  const startedAt = runKey ? firstSeen.get(runKey) ?? now : now;
  const eventAt = Math.max(lastEvent.current, lastMessageAt, startedAt);
  const quietFor = Math.max(0, now - eventAt);
  const stalled = working && quietFor >= 30_000;

  return {
    working,
    stalled,
    activity,
    activityLabel: label,
    statusText: (fallback: string) =>
      stalled ? `Still working, no update for ${formatElapsed(quietFor)}` : label ?? fallback,
    elapsed: working ? Math.max(0, storedElapsed ?? now - startedAt) : 0,
  };
}

/** The step the agent is on, or nothing while it thinks or writes. */
export function currentStep(thread: Thread, snapshot: Pick<Snapshot, 'messages'>) {
  const last = snapshot.messages.findLast(message => message.threadId === thread.id);
  return last?.role === 'activity' && last.runId === thread.runId && last.step?.state !== 'done' && last.step?.state !== 'failed' ? last : undefined;
}

/** What the agent does between its steps. */
export function restingWords(thread: Thread, snapshot: Pick<Snapshot, 'messages'>) {
  const last = snapshot.messages.findLast(message => message.threadId === thread.id);
  return last?.role === 'assistant' && last.runId === thread.runId && last.content ? 'Writing' : 'Thinking';
}

/** The last line of the conversation while a run works. The composer owns Stop. */
export function RunStrip({ thread, snapshot }: { thread: Thread; snapshot: Snapshot }) {
  const progress = useRunProgress(thread, snapshot);
  const step = currentStep(thread, snapshot);
  // The step list above already names a running step.
  const fallback = step?.step ? 'Working' : step ? plainSummary(step.content) : restingWords(thread, snapshot);
  return (
    <div className="run-strip" role="status">
      <span className="run-dot" aria-hidden="true" />
      <span className="run-strip-label"><span className="live-text" aria-hidden="true">{progress.stalled || progress.activityLabel && progress.activity !== 'tool' && progress.activity !== 'generating' ? progress.statusText(fallback) : fallback}</span><span className="sr-only">{`Agent is working · ${runProgressSpeechText(progress.stalled, progress.activityLabel, 'Working…')}`}</span></span>
      <span className="run-strip-elapsed turn-elapsed" aria-hidden="true">{formatTurnDuration(progress.elapsed)}</span>
    </div>
  );
}
