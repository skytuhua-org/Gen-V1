import { z } from 'zod';
import { HarnessError } from '../../packages/contracts/index.ts';
import {
  deviceGrantV1Schema,
  pairingRequestV1Schema,
  type DeviceGrantV1,
  type PairingRequestV1,
} from '../../packages/contracts/paired-device.ts';
import type { Store } from '../../packages/storage/store.ts';

function invalidPairingState(): never { throw new HarnessError('DEVICE_PAIRING_STORE_INVALID', 'Durable device pairing state is invalid.'); }
function parsePairingJson(body: string): unknown {
  try { return JSON.parse(body); }
  catch { invalidPairingState(); }
}
export function pairingRows(store: Store, kind: string): { id: string; threadId: string | null; value: unknown }[] {
  return (store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind) as { id: string; threadId: string | null; body: string }[])
    .map(row => ({ id: row.id, threadId: row.threadId, value: parsePairingJson(row.body) }));
}
function pairingRow(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  return row === undefined ? null : { threadId: row.threadId, value: parsePairingJson(row.body) };
}
function checkedPairingState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidPairingState();
  return parsed.data as T;
}
export function checkedPairingRequest(value: unknown, pairingId: string, threadId: string | null): PairingRequestV1 {
  const parsed = pairingRequestV1Schema.safeParse(value);
  if (!parsed.success || parsed.data.pairingId !== pairingId || threadId !== null) invalidPairingState();
  return parsed.data;
}
export function checkedDeviceGrant(value: unknown, grantId: string, threadId: string | null): DeviceGrantV1 {
  const parsed = deviceGrantV1Schema.safeParse(value);
  if (!parsed.success || parsed.data.grantId !== grantId || threadId !== null) invalidPairingState();
  return parsed.data;
}
export function storedPairingRequest(store: Store, pairingId: string): PairingRequestV1 | null {
  const row = pairingRow(store, 'pairingRequest', pairingId);
  return row === null ? null : checkedPairingRequest(row.value, pairingId, row.threadId);
}
export function storedDeviceGrant(store: Store, grantId: string): DeviceGrantV1 | null {
  const row = pairingRow(store, 'deviceGrant', grantId);
  return row === null ? null : checkedDeviceGrant(row.value, grantId, row.threadId);
}

const pairingProjectSchema = z.looseObject({id: z.string().min(1), authority: z.looseObject({kind: z.string().min(1)})});
export function storedPairingProject(store: Store, projectId: string): {id: string; authority: {kind?: string}} | null {
  const row = pairingRow(store, 'workspaceProject', projectId);
  if (!row) return null;
  const project = checkedPairingState(pairingProjectSchema, row.value) as {id: string; authority: {kind?: string}};
  if (project.id !== projectId || row.threadId !== null) invalidPairingState();
  return project;
}
