import { useMemo } from 'react';
import type { Snapshot, Thread } from '../../../../packages/contracts';
import { isNewerPlanSnapshot, projectPlanTimeline, type PlanSnapshot, type PlanTimelineStep } from '../../../../packages/core/plan-timeline';

/** The steps of a chat's plan for a short summary. The Plan panel explains a plan that cannot be read. */
export function usePlanSteps(snapshot: Pick<Snapshot, 'data'>, thread: Thread): PlanTimelineStep[] {
  const record = snapshot.data.find(row => row.id === `plan:${thread.id}`) as PlanSnapshot | undefined;
  const { runId, epoch, status } = thread;
  return useMemo(() => {
    if (!record || !isNewerPlanSnapshot(null, record)) return [];
    try { return projectPlanTimeline(record, { runId, epoch, status }).steps; } catch { return []; }
  }, [record, runId, epoch, status]);
}

/** A window on a long plan that starts just above the step that matters now. */
export function nearbySteps<T extends { status: PlanTimelineStep['status'] }>(steps: T[], limit: number): { step: T; number: number }[] {
  const numbered = steps.map((step, index) => ({ step, number: index + 1 }));
  const now = steps.findIndex(step => step.status !== 'completed' && step.status !== 'accepted');
  const start = Math.max(0, Math.min((now < 0 ? steps.length : now) - 1, steps.length - limit));
  return numbered.slice(start, start + limit);
}
