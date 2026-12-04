import { z } from 'zod';
import { HarnessError, type DataRecord, type ResourceGrant, type Thread } from '../contracts/index.ts';
import { Sha256Hex } from '../contracts/hashing.ts';
import { AgentJobSchema, PlanRecordSchema, PlanRunSchema, PLANNING_PROVENANCE, planDataId, type PlanRecord } from '../contracts/planning.ts';
import { PlanExtensionV1Schema, type PlanExtensionV1 } from '../contracts/agent-work.ts';
import type { AgentInputTicket } from '../contracts/agent-input.ts';
import type { Store } from '../storage/store.ts';

const id = z.string().min(1).max(160).regex(/^[\w:.-]+$/);
const storeId = z.string().min(1).max(200);
const boundedText = z.string();
const seq = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const runContextSchema = z.strictObject({ threadId: id, runId: id, epoch: seq });

export interface PlanningBatch {
  id: string; threadId: string; parent: z.infer<typeof runContextSchema>; hash: string; jobIds: string[];
  status: 'pending' | 'completed' | 'interrupted';
  result?: { commandId: string; jobs: z.infer<typeof AgentJobSchema>[] };
}

const dataRecordSchema = z.strictObject({
  id: storeId, threadId: id, revision, value: PlanRecordSchema,
  provenance: z.string().min(1), createdAt: boundedText,
});
const threadSchema = z.strictObject({
  id, title: boundedText, threadId: z.string().optional(), projectName: z.string().nullable(),
  createdAt: boundedText, updatedAt: boundedText,
  status: z.enum(['ready', 'working', 'awaiting_input', 'stopped', 'interrupted', 'completed', 'failed']),
  epoch: seq, runId: z.string().nullable(),
  modelId: z.string().nullable().optional(), sessionPath: z.string().nullable().optional(),
  accountId: z.string().nullable().optional(), mode: z.enum(['plan', 'build']).optional(),
  kind: z.enum(['main', 'side', 'delegate']).optional(), parentThreadId: z.string().optional(),
  jobId: z.string().optional(), projectId: z.string().optional(), workspaceId: z.string().optional(),
  sideParentId: z.string().optional(), thinkingLevel: z.string().nullable().optional(),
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
  id, threadId: id, parent: runContextSchema, hash: Sha256Hex,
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
