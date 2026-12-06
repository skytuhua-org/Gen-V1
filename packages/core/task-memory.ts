import { z } from 'zod';
import { HarnessError, type TaskMemory } from '../contracts/index.ts';
import type { Store } from '../storage/store.ts';
import { memoryContainsSecret, redactMemorySecrets } from './memory-publication.ts';

export const MEMORY_LIMITS = { entries: 12, entryBytes: 768, totalBytes: 4096 } as const;

function invalidMemoryState(): never {
  throw new HarnessError('MEMORY_STORE_INVALID', 'Durable task memory state is invalid.');
}
function memoryJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidMemoryState(); }
}
function memoryRow(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  return row === undefined ? null : { threadId: row.threadId, value: memoryJson(row.body) };
}
function checkedMemoryState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidMemoryState();
  return parsed.data;
}
const taskMemoryStateSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), key: z.string().min(1), content: z.string(),
  revision: z.number().int().positive(), author: z.enum(['user', 'agent']), updatedAt: z.string(),
});
function storedTaskMemory(store: Store, id: string): TaskMemory | null {
  const row = memoryRow(store, 'taskMemory', id);
  if (!row) return null;
  const note = checkedMemoryState(taskMemoryStateSchema, row.value) as TaskMemory;
  if (note.id !== id || note.threadId !== row.threadId) invalidMemoryState();
  return note;
}
const memoryVersionStateSchema = z.looseObject({ revision: z.number().int().nonnegative() });
function storedMemoryVersion(store: Store, id: string, threadId: string): { revision: number } | null {
  const row = memoryRow(store, 'memoryVersion', id);
  if (!row) return null;
  if (row.threadId !== threadId) invalidMemoryState();
  return checkedMemoryState(memoryVersionStateSchema, row.value) as { revision: number };
}
function storedTaskMemories(store: Store, threadId: string): TaskMemory[] {
  const rows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=?').all('taskMemory', threadId) as { id: string; threadId: string | null; body: string }[];
  return rows.map(row => {
    const note = checkedMemoryState(taskMemoryStateSchema, memoryJson(row.body)) as TaskMemory;
    if (note.id !== row.id || note.threadId !== threadId || row.threadId !== threadId) invalidMemoryState();
    return note;
  });
}

const idFor = (threadId: string, key: string) => `${threadId}:${key}`;
export function taskMemories(store: Store, threadId: string): TaskMemory[] {
  return storedTaskMemories(store, threadId).sort((a, b) => a.key.localeCompare(b.key));
}
/** Invoke inside the owning command transaction. Notes never grant capabilities. */
export function changeTaskMemory(store: Store, threadId: string, action: 'save' | 'delete', args: Record<string, unknown>, author: 'user' | 'agent'): TaskMemory | { deleted: true } {
  const key = args.key;
  if (typeof key !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(key)) throw new HarnessError('INVALID_MEMORY', 'Choose a short note key using letters, digits, periods or dashes.');
  const old = storedTaskMemory(store, idFor(threadId, key));
  if (action === 'delete' && !old) throw new HarnessError('NOT_FOUND', 'This thread has no note with that key.');
  if (!Number.isSafeInteger(args.baseRevision) || args.baseRevision !== (old?.revision ?? 0)) throw new HarnessError('STALE_MEMORY', 'This note changed. Inspect it before saving again.');
  if (action === 'delete') { store.put('memoryVersion', idFor(threadId, key), threadId, { revision: old!.revision }); store.remove('taskMemory', idFor(threadId, key)); return { deleted: true }; }
  const content = args.content;
  if (typeof content !== 'string' || !content.trim() || Buffer.byteLength(content) > MEMORY_LIMITS.entryBytes || memoryContainsSecret(content)) throw new HarnessError('INVALID_MEMORY', 'Keep notes brief and omit passwords, tokens and private keys.');
  const normalized = content.trim();
  const others = taskMemories(store, threadId).filter(note => note.key !== key);
  if (others.length >= MEMORY_LIMITS.entries || Buffer.byteLength(JSON.stringify([...others.map(({ key, content }) => ({ key, content })), { key, content: normalized }])) > MEMORY_LIMITS.totalBytes) throw new HarnessError('MEMORY_FULL', 'Thread notes are full. Shorten or forget an older note first.');
  const previousRevision = old?.revision ?? storedMemoryVersion(store, idFor(threadId, key), threadId)?.revision ?? 0;
  const note: TaskMemory = { id: idFor(threadId, key), threadId, key, content: normalized, revision: previousRevision + 1, author, updatedAt: new Date().toISOString() };
  store.put('taskMemory', note.id, threadId, note);
  return note;
}
export function taskMemoryContext(store: Store, threadId: string): string | undefined {
  const notes = taskMemories(store, threadId);
  return notes.length ? JSON.stringify(notes.map(({ key, content }) => ({ key, content: redactMemorySecrets(content) }))) : undefined;
}
