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

const BULK_ID_CHUNK_SIZE = 200;

export function durableStateRowsByIds(
  store: Store,
  kind: string,
  ids: readonly string[],
  invalid: InvalidDurableState,
): Map<string, DurableStateRowWithId> {
  const unique = [...new Set(ids)];
  const result = new Map<string, DurableStateRowWithId>();
  if (!unique.length) return result;
  for (let start = 0; start < unique.length; start += BULK_ID_CHUNK_SIZE) {
    const chunk = unique.slice(start, start + BULK_ID_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = store.db
      .prepare(`SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND id IN (${placeholders})`)
      .all(kind, ...chunk) as { id: string; threadId: string | null; body: string }[];
    for (const row of rows) {
      result.set(row.id, { id: row.id, threadId: row.threadId, value: parseDurableStateJson(row.body, invalid) });
    }
  }
  return result;
}
