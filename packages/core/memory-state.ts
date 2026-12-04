import { z } from 'zod';
import { HarnessError, type Thread } from '../contracts/index.ts';
import { memoryItemV1Schema, memoryRecallV1Schema, memoryRevisionRefSchema, type StoredMemory } from '../contracts/project-memory.ts';
import type { Store } from '../storage/store.ts';

/** Durable auxiliary memory rows control extraction ownership, consolidation
 * leases, derived evidence reuse and request accounting. Validate interpreted
 * fields plus exact storage key/custody before those decisions. */
function invalidMemoryAuxiliaryState(): never {
  throw new HarnessError('MEMORY_AUXILIARY_STORE_INVALID', 'Durable project-memory auxiliary state is invalid.');
}
function memoryAuxiliaryJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidMemoryAuxiliaryState(); }
}
function memoryAuxiliaryRow(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  return row === undefined ? null : { threadId: row.threadId, value: memoryAuxiliaryJson(row.body) };
}
export function assertMemoryAuxiliaryJsonRows(store: Store, kind: string, threadId: string): void {
  const malformed = store.db.prepare("SELECT 1 AS found FROM entities WHERE kind=? AND thread_id=? AND CASE WHEN json_valid(body)<>1 THEN 1 WHEN json_type(body)<>'object' THEN 1 ELSE 0 END = 1 LIMIT 1").get(kind, threadId);
  if (malformed) invalidMemoryAuxiliaryState();
}
function checkedMemoryAuxiliaryState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidMemoryAuxiliaryState();
  return parsed.data;
}

const memoryThreadSchema = z.looseObject({
  id: z.string().min(1), projectId: z.string().nullable().optional(), sideParentId: z.string().nullable().optional(), kind: z.enum(['main', 'side', 'delegate']).optional(),
  modelId: z.string().nullable().optional(), thinkingLevel: z.string().nullable().optional(), accountId: z.string().nullable().optional(), sessionPath: z.string().nullable().optional(),
  epoch: z.number().int().nonnegative().optional(), runId: z.string().nullable().optional(), status: z.string().optional(),
});
export function storedMemoryThread(store: Store, threadId: string): Thread | null {
  const row = memoryAuxiliaryRow(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedMemoryAuxiliaryState(memoryThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || row.threadId !== threadId) invalidMemoryAuxiliaryState();
  return thread;
}

const storedMemoryRevisionSchema = z.strictObject({
  item: memoryItemV1Schema, profileId: z.string().min(1), projectId: z.string().min(1), accountId: z.string().nullable(), lastUsedAt: z.string().nullable(),
});
export function storedMemoryRevision(store: Store, key: string): StoredMemory | null {
  const row = memoryAuxiliaryRow(store, 'projectMemoryRevision', key);
  if (!row) return null;
  const value = checkedMemoryAuxiliaryState(storedMemoryRevisionSchema, row.value) as StoredMemory;
  if (row.threadId !== null || `${value.item.id}@${value.item.revision}` !== key) invalidMemoryAuxiliaryState();
  return value;
}

const memoryOutboxSchema = z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), status: z.string() });
export function storedMemoryOutboxes(store: Store, threadId: string): { status: string }[] {
  const rows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=?').all('outbox', threadId) as { id: string; threadId: string | null; body: string }[];
  return rows.map(row => {
    const input = checkedMemoryAuxiliaryState(memoryOutboxSchema, memoryAuxiliaryJson(row.body)) as { id: string; threadId: string; status: string };
    if (input.id !== row.id || input.threadId !== threadId || row.threadId !== threadId) invalidMemoryAuxiliaryState();
    return { status: input.status };
  });
}

const memoryUsageNumbersSchema = z.strictObject({
  modelCalls: z.number().int().nonnegative(), inputBytes: z.number().nonnegative(), outputBytes: z.number().nonnegative(),
  inputTokens: z.number().nonnegative().nullable(), outputTokens: z.number().nonnegative().nullable(), cost: z.number().nonnegative().nullable(),
});
const memoryAuxiliaryUsageSchema = z.looseObject({
  id: z.string().min(1), phase: z.enum(['EXTRACTION', 'CONSOLIDATION']), profileId: z.string().min(1), projectId: z.string().min(1), projectIdentity: z.string().min(1),
  accountId: z.string().nullable(), providerId: z.string().nullable().optional(), status: z.string().min(1), settled: z.boolean(), startedAt: z.string(), finishedAt: z.string().nullable().optional(), usage: memoryUsageNumbersSchema,
});
export function storedMemoryAuxiliaryUsage<T extends { id: string }>(store: Store, id: string): T | null {
  const row = memoryAuxiliaryRow(store, 'projectMemoryAuxiliaryUsage', id);
  if (!row) return null;
  const value = checkedMemoryAuxiliaryState(memoryAuxiliaryUsageSchema, row.value) as T;
  if (value.id !== id) invalidMemoryAuxiliaryState();
  return value;
}

export const memoryPreparedReceiptStateSchema = z.looseObject({
  profileId: z.string().min(1), projectId: z.string().min(1), projectIdentity: z.string().min(1), accountId: z.string().nullable(),
  threadId: z.string().min(1), runId: z.string().min(1), epoch: z.number().int().nonnegative(), inputId: z.string().min(1), requestId: z.string().min(1),
  contextGeneration: z.number().int().nonnegative(), recall: memoryRecallV1Schema, injectedBytes: z.number().int().nonnegative(), latencyMs: z.number().nonnegative(),
  expiresAt: z.string(), accepted: z.boolean(),
});
export type StoredMemoryPreparedReceipt = z.infer<typeof memoryPreparedReceiptStateSchema>;
export function checkedMemoryPreparedReceipt(value: unknown, key: string, threadId: string | null): StoredMemoryPreparedReceipt {
  const receipt = checkedMemoryAuxiliaryState(memoryPreparedReceiptStateSchema, value);
  if (receipt.requestId !== key || receipt.threadId !== threadId) invalidMemoryAuxiliaryState();
  return receipt;
}
export function parseMemoryPreparedReceipt(body: string, key: string, threadId: string | null): StoredMemoryPreparedReceipt {
  return checkedMemoryPreparedReceipt(memoryAuxiliaryJson(body), key, threadId);
}

const memoryLeaseStateSchema = z.strictObject({ id: z.string().min(1), token: z.string().min(1), expiresAt: z.number().finite(), inputDigest: z.string().min(1), watermark: z.number().int().nonnegative() });
export type StoredMemoryLease = z.infer<typeof memoryLeaseStateSchema>;
export function storedMemoryLease(store: Store, leaseId: string): StoredMemoryLease | null {
  const row = memoryAuxiliaryRow(store, 'projectMemoryLease', leaseId);
  if (!row) return null;
  const lease = checkedMemoryAuxiliaryState(memoryLeaseStateSchema, row.value);
  if (lease.id !== leaseId || row.threadId !== null) invalidMemoryAuxiliaryState();
  return lease;
}

const memoryDerivedIndexStateSchema = z.strictObject({
  id: z.string().min(1), projectIdentity: z.string().min(1), accountId: z.string().nullable(), refs: z.array(memoryRevisionRefSchema), valid: z.boolean(),
  // Older derived rows predate consolidation digests and owner metadata. They
  // remain valid inputs to recomputation, but malformed present fields are not.
  profileId: z.string().min(1).optional(), projectId: z.string().min(1).optional(), inputDigest: z.string().min(1).optional(), outputDigest: z.string().min(1).optional(), watermark: z.number().int().nonnegative().optional(),
});
export type StoredMemoryDerivedIndex = z.infer<typeof memoryDerivedIndexStateSchema>;
export function storedMemoryDerivedIndex(store: Store, indexId: string): StoredMemoryDerivedIndex | null {
  const row = memoryAuxiliaryRow(store, 'projectMemoryDerived', indexId);
  if (!row) return null;
  const index = checkedMemoryAuxiliaryState(memoryDerivedIndexStateSchema, row.value);
  if (index.id !== indexId || row.threadId !== null) invalidMemoryAuxiliaryState();
  return index;
}
