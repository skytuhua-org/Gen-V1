import { useEffect, useId, useMemo, useRef, useState } from "react";
import { GitBranch, TriangleAlert } from "lucide-react";
import type { Snapshot, Thread } from "../../../packages/contracts";
import type { AgentJob } from "../../../packages/contracts/planning";
import {
  isNewerPlanSnapshot,
  projectPlanTimeline,
  type PlanSnapshot,
} from "../../../packages/core/plan-timeline";
import { LoadingState } from "./LoadingState";
import { TimelineStep, AgentLane } from "./plan-timeline/TimelineRows";
import { ReadingPosition } from "./plan-timeline/ReadingPosition";
import "./plan-status.css";

export interface PlanStatusProps {
  snapshot: Snapshot;
  threadId?: string;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  focusAgentId?: string;
  onOpenAgentTranscript?: (job: AgentJob, threadId: string) => void;
}
type PlanContext = Pick<Thread, "runId" | "epoch" | "status">;
import { storageKeys, readString, writeJson } from './local-store';
export const collapseStorageKey = storageKeys.planCollapseV2;
const legacyCollapseStorageKey = "harness:plan-collapse:v1";
const maxKeyLength = 400, maxEntries = 128, maxRecordBytes = 65536;
export const planDefaultCollapsed = (kind: string, status: string | undefined): boolean =>
  kind === "step" ? status === "completed" || status === "accepted" : status === "completed";
export const boundPlanCollapse = (value: unknown): Record<string, boolean> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key, collapsed]) => key.length <= maxKeyLength && typeof collapsed === "boolean")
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
  // v1 stored only explicit closed choices (its default was open); keep both
  // true and false explicit in v2, and let v2 win once the user re-chooses.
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
  // Refresh insertion order so the bounded record retains this latest choice.
  delete next[key];
  // The stored collapsed value is the resolved visibility before the toggle.
  next[key] = resolvePlanOpen(record, key, kind, status);
  return next;
};

export function PlanStatus({ snapshot, threadId, loading, error, onRetry, focusAgentId, onOpenAgentTranscript }: PlanStatusProps) {
  const prefix = useId();
  const incoming = snapshot.data
    .filter(
      (row) =>
        row.threadId === threadId && row.id === `plan:${threadId}` && row.provenance === "harness:plan",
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
  let owner: PlanContext | undefined = snapshot.threads.find((thread) => thread.id === threadId);
  const unavailable = !loading && !error && !owner && Boolean(previousOwner || incoming || retained.threadId === threadId && retained.unavailable);
  if (
    previousOwner &&
    ((!owner && (loading || error)) ||
      owner && (owner.epoch < previousOwner.epoch ||
      (owner.epoch === previousOwner.epoch && owner.runId !== null && owner.runId !== previousOwner.runId)))
  )
    owner = previousOwner;
  if (
    previousOwner &&
    owner?.epoch === previousOwner.epoch &&
    owner.runId === previousOwner.runId &&
    owner.status === previousOwner.status
  )
    owner = previousOwner;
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
  // A revision belongs to one thread. Clear the fence before accepting its replacement.
  if (retained.threadId !== threadId || retained.record !== record || retained.owner !== owner || retained.unavailable !== unavailable)
    setRetained({ threadId, record, owner, unavailable });
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() =>
    readPlanCollapse(readString),
  );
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
    setCollapsed((old) => togglePlanCollapse(old, identity(kind, id), kind, status));
  const projection = useMemo(() => {
    if (!record) return null;
    try {
      return { timeline: projectPlanTimeline(record, owner) };
    } catch {
      return { timeline: null };
    }
  }, [record, owner]);
  const sectionRef = useRef<HTMLElement | null>(null);
  const invalid =
    unavailable || invalidLinks ||
    Boolean(
      incoming && (!record || incoming.revision > record.revision) && !isNewerPlanSnapshot(null, incoming),
    ) ||
    projection?.timeline === null;

  if (!record || !projection?.timeline)
    return (
      <section className="plan-status plan-empty" aria-label="Task plan" aria-busy={loading || undefined}>
        {loading ? (
          <LoadingState pending hasContent={false} label="Loading plan">
            {null}
          </LoadingState>
        ) : (
          <>
            {invalid || error ? (
              <TriangleAlert size={22} aria-hidden="true" />
            ) : (
              <GitBranch size={22} aria-hidden="true" />
            )}
            <h3>{invalid || error ? "Plan unavailable" : "No plan yet"}</h3>
            <p role={invalid || error ? "alert" : undefined}>
              {error ||
                (invalid
                  ? "Ask the agent to refresh the plan."
                  : "Steps appear here when the agent creates a plan.")}
            </p>
            {onRetry && (
              <button type="button" className="secondary" onClick={onRetry}>
                {invalid || error ? "Retry" : "Refresh"}
              </button>
            )}
          </>
        )}
      </section>
    );

  const timeline = projection.timeline;
  const stepDomId = (id: string) => `${prefix}-step-${id}`;
  const agentProps = { open, toggle, snapshot, threadId: timeline.threadId, onOpenAgentTranscript };
  if (focusAgentId) {
    const lanes = [...timeline.steps.flatMap(step => step.agents), ...timeline.unassignedAgents];
    for (const lane of lanes) lanes.push(...lane.children);
    const lane = lanes.find(item => item.job.id === focusAgentId);
    return lane ? <section className="plan-status" aria-label={`Agent plan: ${lane.job.name}`}><ul className="plan-agent-lanes"><AgentLane lane={lane} {...agentProps}/></ul></section> : <p role="status">This subagent record is no longer available.</p>;
  }
  return (
    <ReadingPosition updateKey={`${record.revision}:${owner?.runId}:${owner?.epoch}`} key={threadId}>
      <section
        ref={sectionRef}
        className="plan-status"
        aria-label="Task plan"
        aria-busy={loading || undefined}
      >
        {(error || invalid) && (
          <div className="changes-error-banner" role="alert">
            <p className="plan-update-error">
              {error ||
                "The latest plan is invalid. Showing the last valid revision; ask the agent to refresh it."}
            </p>
            {onRetry && (
              <button type="button" onClick={onRetry}>
                Retry
              </button>
            )}
          </div>
        )}
        {timeline.steps.length ? (
          <ol className="plan-steps" aria-label={timeline.authority === "approved" ? "Approved plan" : "Proposed plan"}>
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
        ) : (
          <div className="plan-empty">
            <p className="plan-status-note">No steps yet.</p>
            {onRetry && (
              <button type="button" className="secondary" onClick={onRetry}>
                Refresh
              </button>
            )}
          </div>
        )}
        {timeline.unassignedAgents.length > 0 && (
          <section className="plan-unassigned" aria-label="Available agents">
            <h4>
              Available agents <span>No assigned step</span>
            </h4>
            <ul className="plan-agents">
              {timeline.unassignedAgents.map((lane) => (
                <AgentLane key={lane.job.id} lane={lane} {...agentProps} />
              ))}
            </ul>
          </section>
        )}
      </section>
    </ReadingPosition>
  );
}
