import { z } from 'zod';
import type { Store } from './store.ts';

export type InvalidDurableState = () => never;
export type DurableStateRow = { threadId: string | null; value: unknown };
export type DurableStateRowWithId = DurableStateRow & { id: string };

export function parseDurableStateJson(body: string, invalid: InvalidDurableState): unknown {
  try { return JSON.parse(body); } catch { invalid(); }
}

export function checkedDurableState<T>(schema: z.ZodType<T>, value: unknown, invalid: InvalidDurableState): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalid();
  return parsed.data;
}

export function durableStateRow(store: Store, kind: string, id: string, invalid: InvalidDurableState): DurableStateRow | null {
  const found = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  return found === undefined ? null : { threadId: found.threadId, value: parseDurableStateJson(found.body, invalid) };
}

export function durableStateRows(store: Store, kind: string, invalid: InvalidDurableState, options: { threadId?: string; orderBy?: 'id' | 'rowid' } = {}): DurableStateRowWithId[] {
  let rows: { id: string; threadId: string | null; body: string }[];
  if (options.threadId === undefined) {
    rows = (options.orderBy === 'id'
      ? store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY id').all(kind)
      : store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind)) as { id: string; threadId: string | null; body: string }[];
  } else {
    rows = (options.orderBy === 'id'
      ? store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY id').all(kind, options.threadId)
      : store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all(kind, options.threadId)) as { id: string; threadId: string | null; body: string }[];
  }
  return rows.map(row => ({ id: row.id, threadId: row.threadId, value: parseDurableStateJson(row.body, invalid) }));
}
