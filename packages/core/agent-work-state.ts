import {z} from 'zod';
import type {Store} from '../storage/store.ts';
import {Sha256Hex} from '../contracts/hashing.ts';
import {HarnessError, type DataRecord, type ResourceGrant, type RunContext, type Thread} from '../contracts/index.ts';
import {
  AGENT_WORK_LIMITS,
  AgentWorkAdmissionV1Schema,
  AgentWorkV1Schema,
  type AgentWorkAdmissionV1,
  type AgentWorkV1,
} from '../contracts/agent-work.ts';

export interface BudgetLedger { reservedTokens: number; reservedMs: number; spentTokens: number; spentMs: number; admitted: number; completed: number; failed: number; cancelled: number; interrupted: number }
export type ChildSettlement = 'COMPLETED_REPORTED' | 'FAILED' | 'CANCELLED' | 'INTERRUPTED';
export interface ChildUsageEpoch {
  parentOwner: RunContext;
  childOwner: AgentWorkV1['childOwner'];
  modelId: string | null;
  accountId: string | null;
  requestedTokens: number | null;
  chargedTokens: number;
  knownTokens: number | null;
  actualTokens: number | null;
  budgetFloor: number;
  settlement: ChildSettlement | null;
  teardownConfirmed: boolean;
  attemptDigests: string[];
  census: string[] | null;
  overflow: boolean;
}
export interface AdmissionRecord { workId: string; commandId: string; admission: AgentWorkAdmissionV1; bindingDigest: string; grants: ResourceGrant[]; proofMeta: Record<string, unknown>; createdAt: string }
export interface WorkArtifact { id: string; workId: string; kind: 'raw-output' | 'late-output'; value: string; createdAt: string }

export const WORK_KIND = 'agentWork';
export const ADMISSION_KIND = 'agentWorkAdmission';
export const ARTIFACT_KIND = 'agentWorkArtifact';
export const BUDGET_KIND = 'agentWorkBudget';
export const BUDGET_ID = 'global';
export const CHILD_USAGE_KIND = 'privateAgentWorkUsageEpoch';
export const CHILD_ATTEMPT_LIMIT = 256;
export const childUsageId = (workId: string, epoch: number) => `${workId}:${epoch}`;
export const OUTPUT_PROVENANCE = 'harness:agent-output';
/** Host-authoritative M06 verification provenance. Only records written by a
 * trusted verifier may prove a reported output; model-authored records
 * (harness:agent-output) never prove themselves. */
export const VERIFICATION_PROVENANCE = 'harness:verification';
export const outId = (workId: string) => `agent-output:${workId}`;
const EMPTY_LEDGER: BudgetLedger = {reservedTokens: 0, reservedMs: 0, spentTokens: 0, spentMs: 0, admitted: 0, completed: 0, failed: 0, cancelled: 0, interrupted: 0};

/* Durable agent-work rows are authority for child custody, exactly-once
 * admission/resume, resource delegation, output evidence and budget accounting.
 * Validate interpreted fields plus exact storage key/custody before use. */
function invalidAgentWorkState(): never {
  throw new HarnessError('AGENT_WORK_STORE_INVALID', 'Durable agent work state is invalid.');
}
function checkedAgentWorkState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidAgentWorkState();
  return parsed.data;
}
function agentWorkJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidAgentWorkState(); }
}
function agentWorkRow(store: Store, kind: string, id: string): {threadId: string | null; value: unknown} | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as {threadId: string | null; body: string} | undefined;
  return row === undefined ? null : {threadId: row.threadId, value: agentWorkJson(row.body)};
}
function agentWorkRows(store: Store, kind: string, threadId?: string): {id: string; threadId: string | null; value: unknown}[] {
  const rows = (threadId === undefined
    ? store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind)
    : store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all(kind, threadId)) as {id: string; threadId: string | null; body: string}[];
  return rows.map(row => ({id: row.id, threadId: row.threadId, value: agentWorkJson(row.body)}));
}
const agentRowId = z.string().min(1).max(500);
const safeCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const agentThreadSchema = z.looseObject({
  id: z.string().min(1), epoch: z.number().int().nonnegative(), runId: z.string().nullable(), modelId: z.string().nullable(), sessionPath: z.string().nullable(),
  accountId: z.string().nullable().optional(), projectId: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(),
  kind: z.enum(['main', 'side', 'delegate']).optional(), parentThreadId: z.string().optional(), jobId: z.string().optional(), projectName: z.string().nullable(),
});
const agentResourceSchema = z.looseObject({
  id: agentRowId, threadId: z.string().min(1), kind: z.enum(['project', 'file', 'database', 'export', 'attachment']),
  path: z.string().min(1), label: z.string(), writable: z.boolean(), createdAt: z.string().min(1),
});
const agentDataSchema = z.looseObject({
  id: agentRowId, threadId: z.string().min(1), revision: z.number().int().positive(), value: z.unknown(), provenance: z.string().min(1), createdAt: z.string().min(1),
});
const agentBudgetLedgerSchema = z.strictObject({
  reservedTokens: safeCount, reservedMs: safeCount, spentTokens: safeCount, spentMs: safeCount,
  admitted: safeCount, completed: safeCount, failed: safeCount, cancelled: safeCount, interrupted: safeCount,
});
const agentParentOwnerSchema = z.strictObject({threadId: z.string().min(1), runId: z.string().min(1), epoch: z.number().int().nonnegative()});
const agentChildOwnerSchema = z.strictObject({threadId: z.string().min(1), runId: z.string().nullable(), epoch: z.number().int().nonnegative()});
const childUsageEpochSchema = z.strictObject({
  parentOwner: agentParentOwnerSchema, childOwner: agentChildOwnerSchema, modelId: z.string().nullable(), accountId: z.string().nullable(),
  requestedTokens: z.number().int().positive().nullable(), chargedTokens: safeCount, knownTokens: safeCount.nullable(), actualTokens: safeCount.nullable(),
  budgetFloor: safeCount, settlement: z.enum(['COMPLETED_REPORTED', 'FAILED', 'CANCELLED', 'INTERRUPTED']).nullable(), teardownConfirmed: z.boolean(),
  attemptDigests: z.array(z.string()).max(CHILD_ATTEMPT_LIMIT), census: z.array(z.string()).max(CHILD_ATTEMPT_LIMIT).nullable(), overflow: z.boolean(),
});
const admissionRecordSchema = z.strictObject({
  workId: agentRowId, commandId: z.string().min(1), admission: AgentWorkAdmissionV1Schema, bindingDigest: Sha256Hex,
  grants: z.array(agentResourceSchema).max(AGENT_WORK_LIMITS.grants), proofMeta: z.record(z.string(), z.unknown()), createdAt: z.string().min(1),
});
const workArtifactSchema = z.strictObject({
  id: agentRowId, workId: agentRowId, kind: z.enum(['raw-output', 'late-output']),
  value: z.string().refine(value => Buffer.byteLength(value, 'utf8') <= AGENT_WORK_LIMITS.rawOutputBytes), createdAt: z.string().min(1),
});
export function storedAgentThread(store: Store, threadId: string): Thread | null {
  const row = agentWorkRow(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedAgentWorkState(agentThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || row.threadId !== threadId) invalidAgentWorkState();
  return thread;
}
function checkedAgentWork(value: unknown, rowId: string, rowThreadId: string | null): AgentWorkV1 {
  const work = checkedAgentWorkState(AgentWorkV1Schema, value);
  if (work.workId !== rowId || rowThreadId !== work.parentOwner.threadId) invalidAgentWorkState();
  return work;
}
export function storedAgentWorkRecord(store: Store, workId: string): AgentWorkV1 | null {
  const row = agentWorkRow(store, WORK_KIND, workId);
  return row ? checkedAgentWork(row.value, workId, row.threadId) : null;
}
export function storedAgentWorkRecords(store: Store): AgentWorkV1[] {
  return agentWorkRows(store, WORK_KIND).map(row => checkedAgentWork(row.value, row.id, row.threadId));
}
export function storedAgentBudgetLedger(store: Store): BudgetLedger {
  const row = agentWorkRow(store, BUDGET_KIND, BUDGET_ID);
  if (!row) return {...EMPTY_LEDGER};
  if (row.threadId !== null) invalidAgentWorkState();
  return checkedAgentWorkState(agentBudgetLedgerSchema, row.value);
}
export function storedChildUsageEpoch(store: Store, workId: string, epoch: number): ChildUsageEpoch | null {
  const key = childUsageId(workId, epoch), row = agentWorkRow(store, CHILD_USAGE_KIND, key);
  if (!row) return null;
  const usage = checkedAgentWorkState(childUsageEpochSchema, row.value);
  if (row.threadId !== usage.parentOwner.threadId || childUsageId(workId, usage.childOwner.epoch) !== key) invalidAgentWorkState();
  return usage;
}
export function storedAgentAdmission(store: Store, workId: string, parentThreadId?: string): AdmissionRecord | null {
  const row = agentWorkRow(store, ADMISSION_KIND, workId);
  if (!row) return null;
  const admission = checkedAgentWorkState(admissionRecordSchema, row.value) as unknown as AdmissionRecord;
  if (admission.workId !== workId || admission.admission.workId !== workId || row.threadId === null || (parentThreadId !== undefined && row.threadId !== parentThreadId)) invalidAgentWorkState();
  return admission;
}
export function storedAgentData(store: Store, dataId: string): DataRecord | null {
  const row = agentWorkRow(store, 'data', dataId);
  if (!row) return null;
  const data = checkedAgentWorkState(agentDataSchema, row.value) as unknown as DataRecord;
  if (data.id !== dataId || row.threadId !== data.threadId) invalidAgentWorkState();
  return data;
}
export function storedAgentResource(store: Store, resourceId: string): ResourceGrant | null {
  const row = agentWorkRow(store, 'resource', resourceId);
  if (!row) return null;
  const grant = checkedAgentWorkState(agentResourceSchema, row.value) as unknown as ResourceGrant;
  if (grant.id !== resourceId || row.threadId !== grant.threadId) invalidAgentWorkState();
  return grant;
}
export function storedAgentResources(store: Store, threadId: string): ResourceGrant[] {
  return agentWorkRows(store, 'resource', threadId).map(row => {
    const grant = checkedAgentWorkState(agentResourceSchema, row.value) as unknown as ResourceGrant;
    if (grant.id !== row.id || row.threadId !== grant.threadId) invalidAgentWorkState();
    return grant;
  });
}
export function storedWorkArtifacts(store: Store): WorkArtifact[] {
  return agentWorkRows(store, ARTIFACT_KIND).map(row => {
    const artifact = checkedAgentWorkState(workArtifactSchema, row.value);
    if (artifact.id !== row.id || row.threadId !== null) invalidAgentWorkState();
    return artifact;
  });
}

export function serializeArtifactValue(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value) ?? 'undefined';
}
export function truncateUtf8ScalarSafe(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  let bytes = 0, end = 0;
  for (const char of value) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > maxBytes) break;
    bytes += size; end += char.length;
  }
  return value.slice(0, end);
}
