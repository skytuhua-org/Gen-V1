import type { DatabaseSync } from "node:sqlite";

export const sqliteJson = (column: string, path: string): string => `CASE WHEN json_valid(${column})=1 THEN json_extract(${column},'${path}') END`;
export const sqliteJsonType = (column: string, path: string): string => `CASE WHEN json_valid(${column})=1 THEN json_type(${column},'${path}') END`;
const wakeupDueTime = sqliteJson('body', '$.nextDueAtMs');
const activeWakeup = (column: string) => `${sqliteJsonType(column, '$.paused')} IS NOT 'true'
  AND COALESCE(${sqliteJson(column, '$.state')}, '') NOT IN ('CANCELLED','DELIVERED','BLOCKED')`;
const timedWakeup = `kind='backgroundWakeup' AND ${activeWakeup('body')}
  AND ${sqliteJson('body', '$.trigger.kind')} IS NOT 'HOST_EVENT'`;
const invalidSchedulerJson = `kind IN ('backgroundWakeup','backgroundOccurrence','backgroundOccurrenceBackfill')
  AND CASE WHEN json_valid(body)<>1 THEN 1 WHEN json_type(body)<>'object' THEN 1 ELSE 0 END=1`;

/** Replace legacy unguarded expression indexes atomically. SQLite evaluates
 * these indexes on writes even though the scheduled jobs have been retired. */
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
