import { z } from 'zod';
import { HarnessError, type DataRecord, type ResourceGrant, type Thread } from '../contracts/index.ts';
import { Sha256Hex } from '../contracts/hashing.ts';
import { AgentJobSchema, PLAN_LIMITS, PLANNING_PROVENANCE, PlanRecordSchema, PlanRunSchema, planDataId,
  type AgentJob, type PlanRecord, type PlanStep } from '../contracts/planning.ts';
import { PlanExtensionV1Schema, type PlanExtensionV1 } from '../contracts/agent-work.ts';
import type { AgentInputTicket } from '../contracts/agent-input.ts';
import type { Store } from '../storage/store.ts';

export interface CanonicalPlanJobs {
  threadId: string; runId: string; epoch: number; jobs: AgentJob[];
}
/** Personal host only. Private providers must supply their own explicit scoped adapter. */
export interface CanonicalPlanJobProvider { read(threadId: string): CanonicalPlanJobs }
export interface PlanAgentLane { job: AgentJob; children: PlanAgentLane[] }
export type PlanTimelineStep = Omit<PlanStep, 'status' | 'state' | 'dependsOn' | 'checks'> & {
  status: NonNullable<PlanStep['state']>; reportedStatus: NonNullable<PlanStep['state']>;
  dependsOn: string[]; checks: NonNullable<PlanStep['checks']>; agents: PlanAgentLane[];
};
export interface PlanTimeline {
  id: string; threadId: string; revision: number; run?: PlanRecord['run']; authority: 'proposal' | 'approved';
  steps: PlanTimelineStep[]; unassignedAgents: PlanAgentLane[];
}
export type PlanSnapshot = DataRecord & { value: PlanRecord };
const invalid = () => new HarnessError('INVALID_CANONICAL_PLAN_JOBS', 'Canonical plan jobs must be bounded, scoped and consistently linked');
export const stepState = (step: PlanStep): NonNullable<PlanStep['state']> =>
  step.state ?? (step.status === 'pending' ? 'proposed' : step.status === 'working' ? 'running' : step.status);
export const legacyStepStatus = (state: NonNullable<PlanStep['state']>): PlanStep['status'] =>
  state === 'running' ? 'working' : state === 'completed' || state === 'accepted' ? 'completed' : state === 'proposed' ? 'pending' : 'blocked';

/** No job writes or execution: this validates and joins the host's existing records. */
export function canonicalPlanJobs(plan: PlanRecord, threadId: string, source?: CanonicalPlanJobs): AgentJob[] {
  if (source && (source.threadId !== threadId || !PlanRunSchema.safeParse({ runId: source.runId, epoch: source.epoch }).success
    || !Array.isArray(source.jobs) || source.jobs.length > PLAN_LIMITS.jobs)) throw invalid();
  const jobs = new Map(plan.agents.map(job => [job.id, job]));
  const provided = new Set<string>();
  for (const value of source?.jobs ?? []) {
    const parsed = AgentJobSchema.safeParse(value);
    if (!parsed.success || provided.has(parsed.data.id)) throw invalid();
    const job = parsed.data, old = jobs.get(job.id); provided.add(job.id);
    if (job.stepId && !plan.steps.some(step => step.id === job.stepId)) throw invalid();
    if (old && ['commandId', 'taskId', 'stepId', 'childThreadId', 'parentJobId'].some(key => old[key as keyof AgentJob] !== job[key as keyof AgentJob])) throw invalid();
    if (old && JSON.stringify(old.parentRun) !== JSON.stringify(job.parentRun)) throw invalid();
    jobs.set(job.id, job);
  }
  if (jobs.size > PLAN_LIMITS.jobs || new TextEncoder().encode(JSON.stringify([...jobs.values()])).byteLength > 128 * 1024) throw invalid();
  for (const job of jobs.values()) {
    let current = job, depth = 1; const seen = new Set([job.id]);
    while (current.parentJobId) {
      const parent = jobs.get(current.parentJobId);
      if (!parent || seen.has(parent.id) || ++depth > PLAN_LIMITS.agentDepth || (current.stepId && parent.stepId && current.stepId !== parent.stepId)) throw invalid();
      seen.add(parent.id); current = parent;
    }
  }
  const all = [...jobs.values()];
  for (const job of all) if (job.parentJobId && jobStepId(job, all, plan.steps) !== jobStepId(jobs.get(job.parentJobId)!, all, plan.steps)) throw invalid();
  return all;
}

/** Canonical stepId takes precedence; old host assignment lists remain readable. */
export function jobStepId(job: AgentJob, jobs: AgentJob[], steps: PlanStep[]): string | undefined {
  let current: AgentJob | undefined = job;
  while (current) {
    if (current.stepId) return current.stepId;
    const assigned = steps.find(step => step.agentIds?.includes(current!.id));
    if (assigned) return assigned.id;
    current = jobs.find(parent => parent.id === current!.parentJobId);
  }
  return undefined;
}

export function projectPlanTimeline(record: PlanSnapshot, thread?: Pick<Thread, 'runId' | 'epoch' | 'status'> | null, source?: CanonicalPlanJobs): PlanTimeline {
  const plan = record.value, jobs = canonicalPlanJobs(plan, record.threadId, source);
  const sourceIds = new Set(source?.jobs.map(job => job.id));
  const jobRun = (job: AgentJob) => job.parentRun ?? (sourceIds.has(job.id) ? source : plan.run);
  const lanes = new Map<string, PlanAgentLane>();
  for (const job of jobs) {
    const run = jobRun(job);
    const stale = (plan.runState && plan.runState !== 'running') || (thread && (!thread.runId || (run && (run.runId !== thread.runId || run.epoch !== thread.epoch))));
    lanes.set(job.id, { job: stale && (job.status === 'queued' || job.status === 'working') ? { ...job, status: 'interrupted' } : job, children: [] });
  }
  for (const lane of lanes.values()) if (lane.job.parentJobId) lanes.get(lane.job.parentJobId)!.children.push(lane);
  const assignedTo = (id: string) => jobs.filter(job => jobStepId(job, jobs, plan.steps) === id).map(job => lanes.get(job.id)!);
  const legacyLinear = plan.steps.every(step => step.dependsOn === undefined);
  const ordered: PlanStep[] = [], remaining = [...plan.steps];
  while (remaining.length) {
    const index = remaining.findIndex(step => (step.dependsOn ?? []).every(id => ordered.some(previous => previous.id === id)));
    if (index < 0) throw new HarnessError('INVALID_PLAN_ARGUMENTS', 'Invalid dependency graph');
    ordered.push(remaining.splice(index, 1)[0]);
  }
  const steps = ordered.map((step, index): PlanTimelineStep => {
    const all = assignedTo(step.id), reportedStatus = stepState(step);
    const current = all.filter(lane => { const run = jobRun(lane.job); return !run || !plan.run ||
      run.runId === plan.run.runId && run.epoch === plan.run.epoch; });
    // Model completion cannot hide live, failed or unreviewed canonical work.
    const status = plan.runState === 'failed' && reportedStatus === 'failed' || current.some(lane => lane.job.status === 'failed') ? 'failed'
      : current.some(lane => lane.job.status === 'working' || lane.job.status === 'queued') ? 'running'
      : current.some(lane => lane.job.status === 'cancelled') ? 'cancelled'
      : current.some(lane => lane.job.status === 'interrupted') ? 'interrupted'
      : current.some(lane => lane.job.status === 'needs_review') ? 'review_required' : reportedStatus;
    return { ...step, status, reportedStatus, dependsOn: step.dependsOn ?? (legacyLinear && index ? [plan.steps[index - 1].id] : []),
      checks: step.checks ?? step.requirements.map(check => ({ id: check.id, label: check.label, status: check.completed ? 'reported_passed' : 'pending' })),
      agents: all.filter(lane => !lane.job.parentJobId) };
  });
  return { id: record.id, threadId: record.threadId, revision: record.revision, run: plan.run, authority: plan.authority ?? 'proposal', steps,
    unassignedAgents: [...lanes.values()].filter(lane => !lane.job.parentJobId && !plan.steps.some(step => step.id === jobStepId(lane.job, jobs, plan.steps))) };
}

/** Reconnect/SSE consumers coalesce renders only after this identity/revision/epoch check. */
export function isNewerPlanSnapshot(current: PlanSnapshot | null, incoming: PlanSnapshot): boolean {
  if (incoming.id !== planDataId(incoming.threadId) || incoming.provenance !== PLANNING_PROVENANCE || !Number.isSafeInteger(incoming.revision) || incoming.revision < 1 || !PlanRecordSchema.safeParse(incoming.value).success) return false;
  if (!current) return true;
  if (incoming.id !== current.id || incoming.threadId !== current.threadId || incoming.revision <= current.revision) return false;
  const old = current.value.run, next = incoming.value.run;
  return !old || !!next && (next.epoch > old.epoch || next.epoch === old.epoch && next.runId === old.runId);
}

/* Durable planning-state custody validation. */
const id = z.string().min(1).max(160).regex(/^[\w:.-]+$/);
const storeId = z.string().min(1).max(200);
const boundedText = z.string();
const seq = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
// Runtime adapters may pass the full start input where a structural RunContext is
// typed. Durable parent custody depends only on the three exact run fields.
const durableParentRunSchema = z.looseObject({ threadId: id, runId: id, epoch: seq });

export interface PlanningBatch {
  id: string; threadId: string; parent: z.infer<typeof durableParentRunSchema>; hash: string; jobIds: string[];
  status: 'pending' | 'completed' | 'interrupted';
  result?: { commandId: string; jobs: z.infer<typeof AgentJobSchema>[] };
}

const dataRecordSchema = z.strictObject({
  id: storeId, threadId: id, revision, value: PlanRecordSchema,
  provenance: z.string().min(1), createdAt: boundedText.optional(),
});
const threadSchema = z.looseObject({
  id, title: boundedText.optional(), threadId: z.string().optional(), projectName: z.string().nullable().optional(),
  createdAt: boundedText.optional(), updatedAt: boundedText.optional(),
  status: z.enum(['ready', 'working', 'awaiting_input', 'stopped', 'interrupted', 'completed', 'failed']).optional(),
  epoch: seq.optional(), runId: z.string().nullable().optional(),
  modelId: z.string().nullable().optional(), sessionPath: z.string().nullable().optional(),
  accountId: z.string().nullable().optional(), mode: z.enum(['plan', 'build']).optional(),
  kind: z.enum(['main', 'side', 'delegate']).optional(), parentThreadId: z.string().optional(),
  jobId: z.string().optional(), projectId: z.string().nullable().optional(), workspaceId: z.string().optional(),
  sideParentId: z.string().nullable().optional(), thinkingLevel: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  presentation: z.strictObject({ pinned: z.boolean().optional(), unread: z.boolean().optional(), settled: z.boolean().optional(), order: z.number().finite().optional() }).optional(),
});
const resourceGrantSchema = z.strictObject({
  id: storeId, threadId: id, kind: z.enum(['project', 'file', 'database', 'export', 'attachment']),
  path: z.string().min(1), label: z.string(), writable: z.boolean(), createdAt: boundedText,
  identity: z.strictObject({ dev: z.string().min(1), ino: z.string().min(1) }).optional(),
});
const agentInputSchema = z.strictObject({
  id, messageId: storeId, parentThreadId: id, jobId: id,
  parentRun: PlanRunSchema, childRun: PlanRunSchema.extend({ threadId: id }).strict(),
  status: z.enum(['queued', 'processing', 'handled', 'rejected', 'interrupted', 'delivery_uncertain']),
  createdAt: boundedText, updatedAt: boundedText, error: z.string().optional(),
});
const planningBatchSchema = z.strictObject({
  id, threadId: id, parent: durableParentRunSchema, hash: Sha256Hex,
  jobIds: z.array(id).max(3), status: z.enum(['pending', 'completed', 'interrupted']),
  result: z.strictObject({ commandId: id, jobs: z.array(AgentJobSchema).max(3) }).optional(),
}).refine(batch => batch.threadId === batch.parent.threadId && (!batch.result || batch.result.commandId === batch.id) && (!batch.result || (batch.result.jobs.length === batch.jobIds.length && batch.result.jobs.every((job, index) => job.id === batch.jobIds[index]))));

export function invalidPlanningState(): never {
  throw new HarnessError('PLAN_STORE_INVALID', 'Durable planning state is invalid.');
}
function checkedPlanningState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidPlanningState();
  return parsed.data;
}
function parsePlanningJson(body: string): unknown {
  try { return JSON.parse(body); }
  catch { invalidPlanningState(); }
}
export function planningStoreRow(store: Store, kind: string, rowId: string): { threadId: string | null; value: unknown } | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, rowId) as { threadId: string | null; body: string } | undefined;
  return row === undefined ? null : { threadId: row.threadId, value: parsePlanningJson(row.body) };
}
export function planningStoreRows(store: Store, kind: string, threadId?: string): { id: string; threadId: string | null; value: unknown }[] {
  const rows = threadId === undefined
    ? store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind)
    : store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all(kind, threadId);
  return (rows as { id: string; threadId: string | null; body: string }[]).map(row => ({ id: row.id, threadId: row.threadId, value: parsePlanningJson(row.body) }));
}

export function storedPlanningThread(store: Store, threadId: string): Thread | null {
  const row = planningStoreRow(store, 'thread', threadId);
  if (row === null) return null;
  const thread = checkedPlanningState(threadSchema, row.value);
  if (thread.id !== threadId || row.threadId !== threadId || (thread.threadId !== undefined && thread.threadId !== threadId)) invalidPlanningState();
  return thread as Thread;
}

function checkedPlanData(value: unknown, planId: string, threadId: string, rowThreadId: string | null): DataRecord & { value: PlanRecord } {
  const record = checkedPlanningState(dataRecordSchema, value) as DataRecord & { value: PlanRecord };
  if (record.id !== planId || record.threadId !== threadId || rowThreadId !== threadId || record.provenance !== PLANNING_PROVENANCE) invalidPlanningState();
  return record;
}
export function storedPlanningData(store: Store, threadId: string): (DataRecord & { value: PlanRecord }) | null {
  const planId = planDataId(threadId), row = planningStoreRow(store, 'data', planId);
  return row === null ? null : checkedPlanData(row.value, planId, threadId, row.threadId);
}
export function storedPlanningDataRows(store: Store): (DataRecord & { value: PlanRecord })[] {
  const rows = store.db.prepare("SELECT id, thread_id AS threadId, body FROM entities WHERE kind='data' AND substr(id,1,5)='plan:' ORDER BY rowid").all() as { id: string; threadId: string | null; body: string }[];
  return rows.map(row => checkedPlanData(parsePlanningJson(row.body), row.id, row.id.slice(5), row.threadId));
}

function checkedAgentInput(value: unknown, rowId: string, rowThreadId: string | null): AgentInputTicket {
  const ticket = checkedPlanningState(agentInputSchema, value) as AgentInputTicket;
  if (ticket.id !== rowId || ticket.parentThreadId !== rowThreadId) invalidPlanningState();
  return ticket;
}
export function storedAgentInput(store: Store, inputId: string): AgentInputTicket | null {
  const row = planningStoreRow(store, 'agentInput', inputId);
  return row === null ? null : checkedAgentInput(row.value, inputId, row.threadId);
}
export function storedAgentInputs(store: Store, parentThreadId?: string): AgentInputTicket[] {
  return planningStoreRows(store, 'agentInput', parentThreadId).map(row => checkedAgentInput(row.value, row.id, row.threadId));
}

function checkedPlanningBatch(value: unknown, rowId: string, rowThreadId: string | null): PlanningBatch {
  const batch = checkedPlanningState(planningBatchSchema, value) as PlanningBatch;
  if (batch.id !== rowId || batch.threadId !== rowThreadId || !batch.jobIds.length) invalidPlanningState();
  return batch;
}
export function storedPlanningBatch(store: Store, commandId: string): PlanningBatch | null {
  const row = planningStoreRow(store, 'planningBatch', commandId);
  return row === null ? null : checkedPlanningBatch(row.value, commandId, row.threadId);
}
export function storedPlanningBatches(store: Store): PlanningBatch[] {
  return planningStoreRows(store, 'planningBatch').map(row => checkedPlanningBatch(row.value, row.id, row.threadId));
}

function checkedResourceGrant(value: unknown, rowId: string, rowThreadId: string | null): ResourceGrant {
  const grant = checkedPlanningState(resourceGrantSchema, value) as ResourceGrant;
  if (grant.id !== rowId || grant.threadId !== rowThreadId) invalidPlanningState();
  return grant;
}
export function storedPlanningResource(store: Store, resourceId: string): ResourceGrant | null {
  const row = planningStoreRow(store, 'resource', resourceId);
  return row === null ? null : checkedResourceGrant(row.value, resourceId, row.threadId);
}
export function storedPlanningResources(store: Store, threadId: string): ResourceGrant[] {
  return planningStoreRows(store, 'resource', threadId).map(row => checkedResourceGrant(row.value, row.id, row.threadId));
}

export function storedPlanExtension(store: Store, planId: string): PlanExtensionV1 | null {
  const row = planningStoreRow(store, 'planExtension', planId);
  if (row === null) return null;
  const extension = checkedPlanningState(PlanExtensionV1Schema, row.value);
  const threadId = planId.startsWith('plan:') ? planId.slice(5) : '';
  if (extension.planId !== planId || row.threadId !== threadId) invalidPlanningState();
  return extension;
}
