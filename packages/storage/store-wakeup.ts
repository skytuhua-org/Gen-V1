import type { DatabaseSync } from "node:sqlite";

export const sqliteJson = (column: string, path: string): string => `CASE WHEN json_valid(${column})=1 THEN json_extract(${column},'${path}') END`;
export const sqliteJsonType = (column: string, path: string): string => `CASE WHEN json_valid(${column})=1 THEN json_type(${column},'${path}') END`;
const wakeupDueTime = sqliteJson('body', '$.nextDueAtMs');
// Exclude known inactive states; unrecognized values on an otherwise due row
// must reach the scheduler's schema validation.
const activeWakeup = (column: string) => `${sqliteJsonType(column, '$.paused')} IS NOT 'true'
  AND COALESCE(${sqliteJson(column, '$.state')}, '') NOT IN ('CANCELLED','DELIVERED','BLOCKED')`;
const timedWakeup = `kind='backgroundWakeup' AND ${activeWakeup('body')}
  AND ${sqliteJson('body', '$.trigger.kind')} IS NOT 'HOST_EVENT'`;
const invalidSchedulerJson = `kind IN ('backgroundWakeup','backgroundOccurrence','backgroundOccurrenceBackfill')
  AND CASE WHEN json_valid(body)<>1 THEN 1 WHEN json_type(body)<>'object' THEN 1 ELSE 0 END=1`;
export type SchedulerRow = { id: string; body: string; rowId: number };

/** Owns the wakeup partial-index definitions. Replacement happens inside one
 * immediate transaction per index so a concurrently ticking host sees either
 * complete index definition; initialization closes the connection (rolling
 * back) if the DDL fails. */
export function ensureWakeupIndexes(connection: DatabaseSync): void {
  const existing = new Map((connection.prepare("SELECT name,sql FROM sqlite_master WHERE type='index' AND name IN ('wakeup_due','wakeup_invalid_json','wakeup_expired_claims','wakeup_backfill_turn')").all() as {name:string;sql:string}[]).map(row => [row.name, row.sql]));
  const replace = (name: string, create: string): void => {
    if (existing.get(name) === create) return;
    connection.exec(`BEGIN IMMEDIATE; DROP INDEX IF EXISTS ${name}; ${create}; COMMIT`);
  };
  replace('wakeup_due', `CREATE INDEX wakeup_due ON entities(${wakeupDueTime}) WHERE ${timedWakeup}`);
  replace('wakeup_invalid_json', `CREATE INDEX wakeup_invalid_json ON entities(kind) WHERE ${invalidSchedulerJson}`);
  replace('wakeup_expired_claims', `CREATE INDEX wakeup_expired_claims ON entities(${sqliteJson('body','$.state')},${sqliteJson('body','$.leaseExpiresAtMs')}) WHERE kind='backgroundOccurrence'`);
  replace('wakeup_backfill_turn', `CREATE INDEX wakeup_backfill_turn ON entities(${sqliteJson('body','$.turn')}) WHERE kind='backgroundOccurrenceBackfill'`);
}

export function dueWakeupRows(db: DatabaseSync, stamp: number, limit: number, after: { dueAt: number; rowId: number } | null): (SchedulerRow & { dueAt: number })[] {
  const cursor = after ? `AND (${wakeupDueTime}, rowid) > (?, ?)` : '';
  return db.prepare(`SELECT id, body, rowid AS rowId, ${wakeupDueTime} AS dueAt
    FROM entities INDEXED BY wakeup_due WHERE ${timedWakeup} AND ${wakeupDueTime} <= ? ${cursor}
    ORDER BY ${wakeupDueTime}, rowid LIMIT ?`).all(stamp, ...(after ? [after.dueAt, after.rowId] : []), limit) as (SchedulerRow & { dueAt: number })[];
}

export function expiredWakeupOccurrenceRows(db: DatabaseSync, stamp: number, limit: number, cursor: number | null): SchedulerRow[] {
  const query = db.prepare(`
    SELECT occurrence.id, occurrence.body, occurrence.rowid AS rowId FROM entities AS occurrence INDEXED BY wakeup_expired_claims
    JOIN entities AS wakeup ON wakeup.kind = 'backgroundWakeup'
      AND wakeup.id = ${sqliteJson('occurrence.body', '$.wakeupId')}
    WHERE occurrence.kind = 'backgroundOccurrence'
      AND ${sqliteJson('occurrence.body', '$.state')} = 'CLAIMED'
      AND ${sqliteJson('occurrence.body', '$.leaseExpiresAtMs')} <= ?
      AND ${activeWakeup('wakeup.body')}
      ${cursor === null ? '' : 'AND occurrence.rowid > ?'}
    ORDER BY occurrence.rowid LIMIT ?
  `);
  return query.all(stamp, ...(cursor === null ? [] : [cursor]), limit) as SchedulerRow[];
}

export function hasInvalidSchedulerJson(db: DatabaseSync): boolean {
  return db.prepare(`SELECT 1 FROM entities INDEXED BY wakeup_invalid_json WHERE ${invalidSchedulerJson} LIMIT 1`).get() !== undefined;
}
