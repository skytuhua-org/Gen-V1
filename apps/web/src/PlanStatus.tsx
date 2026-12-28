import { useEffect, useId, useMemo, useState } from 'react';
import { ListTodo, Loader2, RefreshCw } from 'lucide-react';
import type { Snapshot, Thread } from '../../../packages/contracts';
import type { AgentJob } from '../../../packages/contracts/planning';
import {
  isNewerPlanSnapshot,
  projectPlanTimeline,
  type PlanSnapshot,
} from '../../../packages/core/plan-timeline';
import { PanelEmptyState, plainErrorText, useDelayedLoading } from './PanelEmptyState';
import { PlanMeter, planProgress } from './plan-timeline/PlanMeter';
import { AgentLane, TimelineStep } from './plan-timeline/TimelineRows';
import { ReadingPosition } from './plan-timeline/ReadingPosition';
import { readString, storageKeys, writeJson } from './local-store';
import './plan-status.css';

export interface PlanStatusProps {
  snapshot: Snapshot;
  threadId?: string;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  focusAgentId?: string;
  onOpenAgentTranscript?: (job: AgentJob, threadId: string) => void;
}
type PlanContext = Pick<Thread, 'runId' | 'epoch' | 'status'>;

export const collapseStorageKey = storageKeys.planCollapseV2;
const legacyCollapseStorageKey = 'harness:plan-collapse:v1';
const maxKeyLength = 400;
const maxEntries = 128;
const maxRecordBytes = 65536;

export const planDefaultCollapsed = (kind: string, status: string | undefined): boolean =>
  kind === 'step' ? status === 'completed' || status === 'accepted' : status === 'completed';

export const boundPlanCollapse = (value: unknown): Record<string, boolean> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key, collapsed]) => key.length <= maxKeyLength && typeof collapsed === 'boolean')
      .slice(-maxEntries),
  ) as Record<string, boolean>;
};

const readStoredRecord = (get: (key: string) => string | null, key: string): Record<string, boolean> => {
  let raw: string | null = null;
  try {
    raw = get(key);
  } catch {
    return {};
  }
  if (!raw || raw.length > maxRecordBytes) return {};
  try {
    return boundPlanCollapse(JSON.parse(raw) as unknown);
  } catch {
    return {};
  }
};

export const readPlanCollapse = (get: (key: string) => string | null): Record<string, boolean> => ({
  ...Object.fromEntries(
    Object.entries(readStoredRecord(get, legacyCollapseStorageKey)).filter(([, collapsed]) => collapsed === true),
  ),
  ...readStoredRecord(get, collapseStorageKey),
});

export const resolvePlanOpen = (
  record: Record<string, boolean>,
  key: string,
  kind: string,
  status: string | undefined,
): boolean => (key in record ? !record[key] : !planDefaultCollapsed(kind, status));

export const togglePlanCollapse = (
  record: Record<string, boolean>,
  key: string,
  kind: string,
  status: string | undefined,
): Record<string, boolean> => {
  const next = { ...record };
  delete next[key];
  next[key] = resolvePlanOpen(record, key, kind, status);
  return next;
};

export function PlanStatus({
  snapshot,
  threadId,
  loading,
  error,
  onRetry,
  focusAgentId,
  onOpenAgentTranscript,
}: PlanStatusProps) {
  const prefix = useId();
  const showLoading = useDelayedLoading(Boolean(loading));
  const incoming = snapshot.data
    .filter(
      row =>
        row.threadId === threadId && row.id === `plan:${threadId}` && row.provenance === 'harness:plan',
    )
    .sort((a, b) => b.revision - a.revision)[0] as PlanSnapshot | undefined;
  const [retained, setRetained] = useState<{
    threadId?: string;
    record: PlanSnapshot | null;
    owner?: PlanContext;
    unavailable?: boolean;
  }>({
    threadId,
    record: null,
  });
  const previous = retained.threadId === threadId ? retained.record : null;
  const previousOwner = retained.threadId === threadId ? retained.owner : undefined;
  let owner: PlanContext | undefined = snapshot.threads.find(thread => thread.id === threadId);
  const unavailable =
    !loading &&
    !error &&
    !owner &&
    Boolean(previousOwner || incoming || (retained.threadId === threadId && retained.unavailable));
  if (
    previousOwner &&
    ((!owner && (loading || error)) ||
      (owner &&
        (owner.epoch < previousOwner.epoch ||
          (owner.epoch === previousOwner.epoch && owner.runId !== null && owner.runId !== previousOwner.runId))))
  ) {
    owner = previousOwner;
  }
  if (
    previousOwner &&
    owner?.epoch === previousOwner.epoch &&
    owner.runId === previousOwner.runId &&
    owner.status === previousOwner.status
  ) {
    owner = previousOwner;
  }
  let record = incoming && isNewerPlanSnapshot(previous, incoming) ? incoming : previous;
  if (unavailable) record = null;
  let invalidLinks = false;
  if (record && record !== previous) {
    try {
      projectPlanTimeline(record, owner);
    } catch {
      record = previous;
      invalidLinks = true;
    }
  }
  if (
    retained.threadId !== threadId ||
    retained.record !== record ||
    retained.owner !== owner ||
    retained.unavailable !== unavailable
  ) {
    setRetained({ threadId, record, owner, unavailable });
  }
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => readPlanCollapse(readString));
  useEffect(() => {
    try {
      writeJson(collapseStorageKey, boundPlanCollapse(collapsed));
    } catch {
      /* Optional disclosure preferences never block the plan. */
    }
  }, [collapsed]);
  const identity = (kind: string, id: string) => JSON.stringify([threadId, kind, id]);
  const open = (kind: string, id: string, status?: string) =>
    resolvePlanOpen(collapsed, identity(kind, id), kind, status);
  const toggle = (kind: string, id: string, status?: string) =>
    setCollapsed(old => togglePlanCollapse(old, identity(kind, id), kind, status));
  const projection = useMemo(() => {
    if (!record) return null;
    try {
      return { timeline: projectPlanTimeline(record, owner) };
    } catch {
      return { timeline: null };
    }
  }, [record, owner]);
  const invalid =
    unavailable ||
    invalidLinks ||
    Boolean(incoming && (!record || incoming.revision > record.revision) && !isNewerPlanSnapshot(null, incoming)) ||
    projection?.timeline === null;

  if (!record || !projection?.timeline) {
    if (loading) {
      return (
        <section className="plan-surface" aria-label="Task plan" aria-busy="true">
          <PanelEmptyState
            role="status"
            icon={showLoading ? <Loader2 size={20} className="spinning" /> : undefined}
            message={showLoading ? 'Loading plan…' : ''}
          />
        </section>
      );
    }
    return (
      <section className="plan-surface" aria-label="Task plan">
        <PanelEmptyState
          role={invalid || error ? 'alert' : undefined}
          icon={<ListTodo size={22} />}
          message={
            error
              ? plainErrorText(error, 'Could not load the plan.')
              : invalid
                ? 'This plan is unavailable. Ask the agent to refresh it.'
                : 'Steps appear here when the agent creates a plan.'
          }
          action={
            onRetry && (invalid || error) ? (
              <button type="button" className="secondary" onClick={onRetry}>
                Retry
              </button>
            ) : undefined
          }
        />
      </section>
    );
  }

  const timeline = projection.timeline;
  const stepDomId = (id: string) => `${prefix}-step-${id}`;
  const agentProps = { open, toggle, snapshot, threadId: timeline.threadId, onOpenAgentTranscript };
  if (focusAgentId) {
    const lanes = [...timeline.steps.flatMap(step => step.agents), ...timeline.unassignedAgents];
    for (const lane of lanes) lanes.push(...lane.children);
    const lane = lanes.find(item => item.job.id === focusAgentId);
    return lane ? (
      <section className="plan-surface" aria-label={`Agent plan: ${lane.job.name}`}>
        <div className="plan-status">
          <ul className="plan-agent-lanes">
            <AgentLane lane={lane} {...agentProps} />
          </ul>
        </div>
      </section>
    ) : (
      <PanelEmptyState role="status" message="This agent's details are no longer available." />
    );
  }

  const summaryLabel = timeline.steps.length > 0 ? planProgress(timeline.steps) : '';

  return (
    <section className="plan-surface" aria-label="Task plan" aria-busy={loading || undefined}>
      {(summaryLabel || onRetry) && (
        <div className="panel-toolbar plan-toolbar">
          <span className="panel-toolbar-main">
            <strong className="plan-toolbar-summary">{summaryLabel}</strong>
            {timeline.authority === 'approved' && <span className="plan-approved">Approved</span>}
          </span>
          {onRetry && (
            <span className="panel-toolbar-actions">
              <button
                type="button"
                className="icon-button"
                aria-label="Refresh plan"
                title="Refresh plan"
                onClick={onRetry}
              >
                <RefreshCw size={14} aria-hidden="true" />
              </button>
            </span>
          )}
          {timeline.steps.length > 0 && <PlanMeter steps={timeline.steps} />}
        </div>
      )}
      {timeline.steps.length === 0 && !timeline.unassignedAgents.length ? (
        <PanelEmptyState
          icon={<ListTodo size={22} />}
          message="No steps in this plan yet."
          action={
            onRetry ? (
              <button type="button" className="secondary" onClick={onRetry}>
                Refresh
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="plan-scroll">
          <ReadingPosition updateKey={`${record.revision}:${owner?.runId}:${owner?.epoch}`} key={threadId}>
            <div className="plan-status">
              {(error || invalid) && (
                <div className="changes-error-banner" role="alert">
                  <p className="plan-update-error">
                    {error
                      ? plainErrorText(error, 'Could not refresh the plan.')
                      : 'The latest plan is invalid. Showing the last valid revision; ask the agent to refresh it.'}
                  </p>
                  {onRetry && (
                    <button type="button" className="quiet" onClick={onRetry}>
                      Retry
                    </button>
                  )}
                </div>
              )}
              {timeline.steps.length > 0 && (
                <ol
                  className="plan-steps"
                  aria-label={timeline.authority === 'approved' ? 'Approved plan' : 'Proposed plan'}
                >
                  {timeline.steps.map((step, index) => (
                    <TimelineStep
                      key={step.id}
                      step={step}
                      index={index}
                      steps={timeline.steps}
                      domId={stepDomId(step.id)}
                      stepDomId={stepDomId}
                      {...agentProps}
                    />
                  ))}
                </ol>
              )}
              {timeline.unassignedAgents.length > 0 && (
                <section className="plan-unassigned" aria-label="Available agents">
                  <h4>
                    Available agents <span>No assigned step</span>
                  </h4>
                  <ul className="plan-agents">
                    {timeline.unassignedAgents.map(lane => (
                      <AgentLane key={lane.job.id} lane={lane} {...agentProps} />
                    ))}
                  </ul>
                </section>
              )}
            </div>
          </ReadingPosition>
        </div>
      )}
    </section>
  );
}
