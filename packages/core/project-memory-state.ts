import { lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { HarnessError } from '../contracts/index.ts';
import { PROJECT_MEMORY_LIMITS as LIMITS, memoryItemV1Schema, memoryRevisionRefSchema, memorySourceRefV1Schema, memoryTombstoneV1Schema, type MemoryTombstoneV1 } from '../contracts/project-memory.ts';
import { Store } from '../storage/store.ts';
import { checkedDurableState, parseDurableStateJson } from '../storage/durable-rows.ts';
import { memoryContainsSecret } from './memory-publication.ts';

export interface Config { id: string; revision: number; enabled: boolean; sourceThreadIds: string[]; watermark: number }
export interface Deletion { profileId: string; projectId: string; accountId: string | null; tombstone: MemoryTombstoneV1 }
export interface PhysicalRoot { path: string; identity: { dev: string; ino: string } }
export interface Derived { id: string; projectIdentity: string; accountId: string | null; refs: { itemId: string; revision: number }[]; valid: boolean }
export interface LedgerIdentity { path: string; dev: string; ino: string }
export const storedMemorySchema = z.strictObject({ item: memoryItemV1Schema, profileId: z.string().min(1), projectId: z.string().min(1), accountId: z.string().nullable(), lastUsedAt: z.string().nullable() });
export const deletionSchema = z.strictObject({ profileId: z.string().min(1), projectId: z.string().min(1), accountId: z.string().nullable(), tombstone: memoryTombstoneV1Schema });
export const configSchema = z.strictObject({ id: z.string().min(1), revision: z.number().int().nonnegative(), enabled: z.boolean(), sourceThreadIds: z.array(z.string().min(1)).max(200), watermark: z.number().int().nonnegative() });
export const memorySourceSnapshotSchema = z.strictObject({ ref: memorySourceRefV1Schema, projectIdentity: z.string().min(1), accountId: z.string().nullable(), content: z.string(), label: z.string(), fileGrant: z.strictObject({ resourceId: z.string().min(1), grantDigest: z.string().min(1) }).optional() });
export const derivedSchema = z.looseObject({ id: z.string().min(1), projectIdentity: z.string().min(1), accountId: z.string().nullable(), refs: z.array(memoryRevisionRefSchema).max(LIMITS.items), valid: z.boolean() });
export function fail(message: string, code = 'INVALID_MEMORY'): never { throw new HarnessError(code, message); }
export function invalidStoredMemory(): never { fail('Stored project memory is invalid.', 'INVALID_MEMORY'); }
export function parseStoredMemoryJson<T>(schema: z.ZodType<T>, body: string): T {
  return checkedDurableState(schema, parseDurableStateJson(body, invalidStoredMemory), invalidStoredMemory);
}
export const checkedStoredMemory = <T>(schema: z.ZodType<T>, value: unknown): T => checkedDurableState(schema, value, invalidStoredMemory);

const memoryAuxiliaryRecoverySchema = z.looseObject({
  id: z.string().min(1), status: z.string().min(1), settled: z.boolean(),
  interrupted: z.boolean().nullable().optional(),
  usage: z.looseObject({ modelCalls: z.number().int().nonnegative() }),
});
export type MemoryAuxiliaryRecoveryValue = z.infer<typeof memoryAuxiliaryRecoverySchema>;
/** Recovery scans every usage row without SQLite JSON extraction so malformed
 * authority reaches the controlled memory boundary instead of raw SQLite. */
export function projectMemoryAuxiliaryRecoveryRows(store: Store): { id: string; threadId: string | null; value: MemoryAuxiliaryRecoveryValue }[] {
  const rows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all('projectMemoryAuxiliaryUsage') as { id: string; threadId: string | null; body: string }[];
  const selected: { id: string; threadId: string | null; value: MemoryAuxiliaryRecoveryValue }[] = [];
  for (const row of rows) {
    const raw = parseStoredMemoryJson(z.unknown(), row.body);
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && ((raw as {settled?: unknown}).settled === true || (raw as {interrupted?: unknown}).interrupted === true)) continue;
    const value = checkedStoredMemory(memoryAuxiliaryRecoverySchema, raw);
    if (value.id !== row.id) invalidStoredMemory();
    if (value.settled === false && value.interrupted !== true) selected.push({ id: row.id, threadId: row.threadId, value });
  }
  return selected;
}
export const sqlJson = (path: string): string => `CASE WHEN json_valid(body)=1 THEN json_extract(body,'${path}') END`;
export const stamp = () => new Date().toISOString();
export function physicalMatches(root: PhysicalRoot, kind: 'directory' | 'file' = 'directory'): boolean {
  try { const info = lstatSync(root.path, { bigint: true }), normalize = (path: string) => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path); return (kind === 'directory' ? info.isDirectory() : info.isFile()) && !info.isSymbolicLink() && normalize(realpathSync(root.path)) === normalize(root.path) && String(info.dev) === root.identity.dev && String(info.ino) === root.identity.ino; } catch { return false; }
}
export const sqlEntityJson = (path: string): string => `CASE WHEN json_valid(entity.body)=1 THEN json_extract(entity.body,'${path}') END`;
export function checkedText(text: string): string {
  if (!text.trim() || Buffer.byteLength(text) > LIMITS.textBytes || memoryContainsSecret(text) || text.includes('\0')) fail('Keep memory under 2 KiB and omit credentials and private keys.');
  return text.trim();
}
