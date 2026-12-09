import { z } from 'zod';
import { HarnessError } from '../contracts/index.ts';
import { Sha256Hex } from '../contracts/hashing.ts';
import { PERSONAL_PROJECT_SCOPE, deviceGrantV1Schema, type DeviceGrantV1 } from '../contracts/paired-device.ts';
import type { Store } from '../storage/store.ts';
import { checkedDurableState, durableStateRow, durableStateRows } from '../storage/durable-rows.ts';

export interface CursorKey { keyId: string; material: string }
export interface CursorKeyRecord { version: number; current: CursorKey; previous: CursorKey | null }
export const CURSOR_KEY_ENTITY = 'readSyncCursorKey';

const cursorKeySchema = z.strictObject({ keyId: z.string().regex(/^[a-f0-9]{16}$/), material: Sha256Hex });
const cursorKeyRecordSchema = z.strictObject({ version: z.number().int().positive(), current: cursorKeySchema, previous: cursorKeySchema.nullable() });
const syncThreadProjectionSchema = z.object({
  id: z.string().min(1), title: z.string(), status: z.string().min(1), epoch: z.number().int().nonnegative(),
  projectId: z.string().min(1).nullish(), projectName: z.string().nullable(), kind: z.enum(['main', 'side', 'delegate']).optional(), updatedAt: z.string().min(1),
});
const syncArtifactProjectionSchema = z.object({
  id: z.string().min(1), threadId: z.string().min(1), title: z.string(), kind: z.string().min(1),
  revision: z.number().int().positive(), lifecycle: z.string().min(1), updatedAt: z.string().min(1),
});
const syncOperationProjectionSchema = z.object({ id: z.string().min(1), threadId: z.string().min(1) });

export function invalidReadSyncState(): never { throw new HarnessError('READ_SYNC_STORE_INVALID', 'Durable read synchronization state is invalid.'); }
const checkedReadSyncState = <T>(schema: z.ZodType<T>, value: unknown): T => checkedDurableState(schema, value, invalidReadSyncState);

export function cursorKeyRecordState(store: Store): { state: 'missing' | 'invalid' | 'valid'; record?: CursorKeyRecord } {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get('hostSecret', CURSOR_KEY_ENTITY) as {threadId: string | null; body: string} | undefined;
  if (row === undefined) return { state: 'missing' };
  if (row.threadId !== null) return { state: 'invalid' };
  try {
    const parsed = cursorKeyRecordSchema.safeParse(JSON.parse(row.body));
    return parsed.success ? { state: 'valid', record: parsed.data } : { state: 'invalid' };
  } catch { return { state: 'invalid' }; }
}

export function storedCursorKeyRecord(store: Store): CursorKeyRecord | null {
  const row = cursorKeyRecordState(store);
  return row.state === 'valid' ? row.record! : null;
}

export function storedDeviceGrant(store: Store, grantId: string): DeviceGrantV1 | null {
  const row = durableStateRow(store, 'deviceGrant', grantId, invalidReadSyncState);
  if (row === null) return null;
  const grant = checkedReadSyncState(deviceGrantV1Schema, row.value);
  if (grant.grantId !== grantId || row.threadId !== null) invalidReadSyncState();
  return grant;
}

/** A visibly foreign/unapproved projection has no positive authority for this
 * grant, so malformed details there must not reject synchronization. Rows that
 * may belong to an approved scope still enter strict validation. */
export function unapprovedSyncThreadScope(store: Store, threadId: string, approvedProjects: readonly string[]): boolean {
  const row = store.db.prepare('SELECT body FROM entities WHERE kind=? AND id=?').get('thread', threadId) as {body: string} | undefined;
  if (!row) return false;
  let value: unknown;
  try { value = JSON.parse(row.body); } catch { return false; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const projectId = (value as {projectId?: unknown}).projectId;
  if (projectId === null || projectId === undefined) return !approvedProjects.includes(PERSONAL_PROJECT_SCOPE);
  return typeof projectId === 'string' && projectId.length > 0 && !approvedProjects.includes(projectId);
}

export function storedSyncThread(store: Store, threadId: string): z.infer<typeof syncThreadProjectionSchema> | null {
  const row = durableStateRow(store, 'thread', threadId, invalidReadSyncState);
  if (row === null) return null;
  const thread = checkedReadSyncState(syncThreadProjectionSchema, row.value);
  if (thread.id !== threadId || row.threadId !== threadId) invalidReadSyncState();
  return thread;
}

export function storedSyncArtifacts(store: Store, threadId: string): z.infer<typeof syncArtifactProjectionSchema>[] {
  return durableStateRows(store, 'artifact', invalidReadSyncState, { threadId }).map(({id, threadId: storedThreadId, value}) => {
    const artifact = checkedReadSyncState(syncArtifactProjectionSchema, value);
    if (artifact.id !== id || artifact.threadId !== storedThreadId) invalidReadSyncState();
    return artifact;
  });
}

export function storedSyncOperation(store: Store, operationId: string): z.infer<typeof syncOperationProjectionSchema> | null {
  const row = durableStateRow(store, 'operation', operationId, invalidReadSyncState);
  if (row === null) return null;
  const operation = checkedReadSyncState(syncOperationProjectionSchema, row.value);
  if (operation.id !== operationId || row.threadId !== operation.threadId) invalidReadSyncState();
  return operation;
}
