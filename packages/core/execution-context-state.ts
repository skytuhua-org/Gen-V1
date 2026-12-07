import { z } from 'zod';
import { HarnessError, type Operation, type ResourceGrant, type TaskMemory, type Thread } from '../contracts/index.ts';
import { projectTrustV1Schema } from '../contracts/execution-profile.ts';
import type { Store } from '../storage/store.ts';

/** Durable execution/context rows are authority for owner, grant and compaction
 * evidence decisions. Validate interpreted fields and exact storage custody
 * before use; uninterpreted legacy metadata may pass through. */
function invalidExecutionContextState(): never {
  throw new HarnessError('EXECUTION_CONTEXT_STORE_INVALID', 'Durable execution context state is invalid.');
}
function executionJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidExecutionContextState(); }
}
function executionRow(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  return row === undefined ? null : { threadId: row.threadId, value: executionJson(row.body) };
}
function checkedExecutionState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidExecutionContextState();
  return parsed.data;
}

const executionThreadSchema = z.looseObject({
  id: z.string().min(1), epoch: z.number().int().nonnegative().optional(), runId: z.string().nullable().optional(), modelId: z.string().nullable().optional(),
  sessionPath: z.string().nullable().optional(), accountId: z.string().nullable().optional(), projectId: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(),
  status: z.string().optional(), mode: z.enum(['plan', 'build']).optional(), kind: z.enum(['main', 'side', 'delegate']).optional(), sideParentId: z.string().nullable().optional(), thinkingLevel: z.string().nullable().optional(),
});
export function checkedExecutionThread(value: unknown): Thread {
  return checkedExecutionState(executionThreadSchema, value) as unknown as Thread;
}
export function storedExecutionThread(store: Store, threadId: string): Thread | null {
  const row = executionRow(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedExecutionThread(row.value);
  if (thread.id !== threadId || row.threadId !== threadId) invalidExecutionContextState();
  return thread;
}


/** Canonical archive rows store `true`; older compatible rows may retain the
 * archived thread object. Falsy rows mean unarchived, while any other truthy
 * shape or contradictory non-null SQL custody is invalid evidence. */
export function storedExecutionArchiveMarker(store: Store, threadId: string): boolean {
  const row = executionRow(store, 'archivedThread', threadId);
  if (!row) return false;
  if (row.threadId !== null && row.threadId !== threadId) invalidExecutionContextState();
  if (!row.value) return false;
  const marker = row.value;
  const legacyThreadMarker = typeof marker === 'object' && !Array.isArray(marker) && (marker as { id?: unknown }).id === threadId;
  if (marker !== true && !legacyThreadMarker) invalidExecutionContextState();
  return true;
}

const executionOperationSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().nonnegative(), kind: z.string().min(1), description: z.string(),
  args: z.record(z.string(), z.unknown()), resourceIds: z.array(z.string()), preconditions: z.record(z.string(), z.string()),
  status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']), approved: z.boolean(), createdAt: z.string(),
});
export function storedExecutionOperation(store: Store, operationId: string): Operation | null {
  const row = executionRow(store, 'operation', operationId);
  if (!row) return null;
  const operation = checkedExecutionState(executionOperationSchema, row.value) as unknown as Operation;
  if (operation.id !== operationId || operation.threadId !== row.threadId) invalidExecutionContextState();
  return operation;
}

const executionResourceSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), kind: z.enum(['project', 'file', 'database', 'export', 'attachment']), path: z.string(), label: z.string(),
  writable: z.boolean(), createdAt: z.string(), identity: z.looseObject({ dev: z.string(), ino: z.string() }).optional(),
});
export function storedExecutionResources(store: Store, threadId: string): ResourceGrant[] {
  const rows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY id LIMIT 257').all('resource', threadId) as { id: string; threadId: string | null; body: string }[];
  if (rows.length > 256) invalidExecutionContextState();
  return rows.map(row => {
    const resource = checkedExecutionState(executionResourceSchema, executionJson(row.body)) as unknown as ResourceGrant;
    if (resource.id !== row.id || resource.threadId !== threadId || row.threadId !== threadId) invalidExecutionContextState();
    return resource;
  });
}

const executionTaskMemorySchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), key: z.string().min(1), content: z.string(),
  revision: z.number().int().positive(), author: z.enum(['user', 'agent']), updatedAt: z.string(),
});
export function storedExecutionTaskMemories(store: Store, threadId: string): TaskMemory[] {
  const rows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY id LIMIT 13').all('taskMemory', threadId) as { id: string; threadId: string | null; body: string }[];
  return rows.map(row => {
    const note = checkedExecutionState(executionTaskMemorySchema, executionJson(row.body)) as unknown as TaskMemory;
    if (note.id !== row.id || note.threadId !== threadId || row.threadId !== threadId) invalidExecutionContextState();
    return note;
  });
}

const recoveryOperationSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']),
  foregroundTransfer: z.looseObject({ state: z.enum(['PENDING', 'CONTINUED', 'TERMINATED', 'SUPERSEDED', 'EXPIRED']), revision: z.number().int().nonnegative() }).optional(),
});
export function scanExecutionOperations(store: Store): Operation[] {
  const rows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all('operation') as { id: string; threadId: string | null; body: string }[];
  return rows.flatMap(row => {
    const value = executionJson(row.body);
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalidExecutionContextState();
    const candidate = value as { status?: unknown; foregroundTransfer?: unknown };
    const transfer = candidate.foregroundTransfer && typeof candidate.foregroundTransfer === 'object' && !Array.isArray(candidate.foregroundTransfer)
      ? candidate.foregroundTransfer as { state?: unknown }
      : undefined;
    if (candidate.status !== 'running' && transfer?.state !== 'PENDING') return [];
    const operation = checkedExecutionState(recoveryOperationSchema, value) as unknown as Operation;
    if (operation.id !== row.id || operation.threadId !== row.threadId) invalidExecutionContextState();
    return [operation];
  });
}

const operationTrustPublicationSchema = z.looseObject({ trustId: z.string().min(1), trustRevision: z.number().int().nonnegative() });
export function storedOperationTrustPublication(store: Store, operationId: string, threadId: string): { trustId: string; trustRevision: number } | null {
  const row = executionRow(store, 'operationProjectTrust', operationId);
  if (!row) return null;
  const publication = checkedExecutionState(operationTrustPublicationSchema, row.value);
  if (row.threadId !== threadId) invalidExecutionContextState();
  return publication;
}

const projectTrustEnvelopeSchema = z.looseObject({ version: z.literal(1).optional(), record: projectTrustV1Schema, revokedAt: z.string().nullable().optional() });
export function storedProjectTrustEnvelope(store: Store, trustId: string): { revokedAt?: string | null } | null {
  const row = executionRow(store, 'projectTrust', trustId);
  if (!row) return null;
  const envelope = checkedExecutionState(projectTrustEnvelopeSchema, row.value);
  if (envelope.record.trustId !== trustId || row.threadId !== null) invalidExecutionContextState();
  return envelope;
}

const compactionBindingStateSchema = z.looseObject({
  generation: z.number().int().nonnegative(), modelId: z.string().min(1), accountId: z.string().nullable(), workspaceId: z.string().min(1),
  instructionDigest: z.string().min(1), toolRegistryDigest: z.string().min(1), sourceCut: z.string().min(1),
});
const compactionAttemptStateSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), ownerKey: z.string().min(1),
  metadata: z.looseObject({ version: z.literal(1), candidateId: z.string().min(1), binding: compactionBindingStateSchema, summaryRef: z.string().nullable().optional(), sourceInterval: z.unknown().optional(), usageObservationRef: z.string().nullable().optional() }),
  candidate: z.looseObject({ binding: compactionBindingStateSchema, retained: z.array(z.string()), toolPairs: z.array(z.looseObject({ call: z.string(), result: z.string() })), status: z.enum(['PREPARING', 'READY', 'DISCARDED', 'APPLIED', 'FAILED']) }),
});
export function checkedCompactionAttempt<T>(value: unknown): T {
  return checkedExecutionState(compactionAttemptStateSchema, value) as T;
}
export function parseExecutionJson(body: string): unknown {
  return executionJson(body);
}
export function storedExecutionValue(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  return executionRow(store, kind, id);
}
