import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
const MESSAGE_WINDOW = 300;

import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { HarnessError, type CommandReceipt, type HostCommand, type Message, type RuntimeUsage, type Snapshot, type Thread, type WorkspaceEvent } from "../contracts/index.ts";
import { applyMigrations, type Migration } from "./migrations.ts";
import type { CompactionCandidateV1, CompactionMetadataV1, CompactionProjectionV1 } from '../contracts/request-context.ts';
import type { NativeCompactionReceiptV1 } from '../contracts/native-compaction.ts';

/** Private admission record, never an authorization or a native replay request. */
export interface CompactionAttemptRecord {
  id: string; threadId: string; ownerKey: string;
  metadata: CompactionMetadataV1; candidate: CompactionCandidateV1;
  verdict: CompactionProjectionV1['candidates'][number]['verdict'];
}
export function compactionOwnerKey(thread: Thread, modelId: string, accountId: string | null): string {
  return digest([thread.id, thread.projectId ?? null, thread.workspaceId ?? null, modelId, accountId, thread.sessionPath]);
}

function normalized(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalized);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => [k, normalized(v)]));
  return value;
}
export function digest(value: unknown): string { return createHash("sha256").update(JSON.stringify(normalized(value))).digest("hex"); }
function invalidStoreJson(details: Record<string, unknown>): never {
  throw new HarnessError('STORE_INVALID', 'Durable store JSON is invalid.', details);
}
function parseDurableJson(body: string, details: Record<string, unknown>): unknown {
  try { return JSON.parse(body); }
  catch { invalidStoreJson(details); }
}
export const sqliteJson = (column: string, path: string): string => `CASE WHEN json_valid(${column})=1 THEN json_extract(${column},'${path}') END`;
const sqliteJsonType = (column: string, path: string): string => `CASE WHEN json_valid(${column})=1 THEN json_type(${column},'${path}') END`;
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

/** Joins an existing transaction; otherwise records one private host event atomically. */
export function writeStoreEvent<T>(store: Store, type: string, apply: () => T): T {
  return store.inTransaction ? apply() : store.internal(type, null, apply) as T;
}

const COMPACTION_JOINED = `FROM entities a LEFT JOIN entities u ON u.kind='compactionUsage' AND u.id=a.id AND u.thread_id=a.thread_id WHERE a.kind='compactionAttempt' AND a.thread_id=? AND ${sqliteJson('a.body','$.ownerKey')}=?`;
const PROVED = `(${sqliteJson('u.body','$.nativeReceipt.status')}='APPLIED' AND ${sqliteJson('u.body','$.nativeReceipt.candidateId')}=a.id)`;

export class Store {
  private readonly connection: DatabaseSync;
  /** The shared SQLite connection. Access reconciles an abandoned transaction
   * first, so callers can never observe uncommitted writes the next rollback
   * would discard. */
  get db(): DatabaseSync { this.reconcileIfNeeded(); return this.connection; }
  readonly dataDir: string;
  readonly lastBackupPath: string | null;
  private listeners = new Set<(event: WorkspaceEvent) => void>();
  private transactionOpen = false;
  /** True while an abandoned transaction is still open on this connection:
   * reads would observe writes the next reconcile discards, so every entry
   * point rolls the orphan back first and only reports STORE_INCONSISTENT
   * while the store stays unreconcilable. */
  private reconcileRequired = false;
  private committedEvents: WorkspaceEvent[] = [];
  private drainingEvents = false;
  private readonly statements: {
    get: ReturnType<DatabaseSync['prepare']>;
    allKind: ReturnType<DatabaseSync['prepare']>;
    allKindThread: ReturnType<DatabaseSync['prepare']>;
    messageCursor: ReturnType<DatabaseSync['prepare']>;
    messageTail: ReturnType<DatabaseSync['prepare']>;
    messageBefore: ReturnType<DatabaseSync['prepare']>;
    messageCount: ReturnType<DatabaseSync['prepare']>;
    messageCountBefore: ReturnType<DatabaseSync['prepare']>;
    snapshotMessages: ReturnType<DatabaseSync['prepare']>;
    put: ReturnType<DatabaseSync['prepare']>;
    remove: ReturnType<DatabaseSync['prepare']>;
    receipt: ReturnType<DatabaseSync['prepare']>;
    insertEvent: ReturnType<DatabaseSync['prepare']>;
    insertReceipt: ReturnType<DatabaseSync['prepare']>;
    eventsAfter: ReturnType<DatabaseSync['prepare']>;
    eventsAfterLimit: ReturnType<DatabaseSync['prepare']>;
    sequence: ReturnType<DatabaseSync['prepare']>;
    compactionCounts: ReturnType<DatabaseSync['prepare']>;
    compactionRows: ReturnType<DatabaseSync['prepare']>;
    validateEntityKind: ReturnType<DatabaseSync['prepare']>;
    validateEntityKindThread: ReturnType<DatabaseSync['prepare']>;
    validateLinkedCompactionUsage: ReturnType<DatabaseSync['prepare']>;
    validateReceipts: ReturnType<DatabaseSync['prepare']>;
  };
  constructor(dataDir: string, options?: { readonly migrations?: readonly Migration[] }) {
    mkdirSync(dataDir, { recursive: true });
    this.dataDir = realpathSync(dataDir);
    this.connection = new DatabaseSync(join(this.dataDir, "harness.sqlite"));
    try {
      const initialized = this.initialize(options?.migrations ?? []);
      this.statements = initialized.statements;
      this.lastBackupPath = initialized.backupPath;
    } catch (error) {
      try { this.connection.close(); } catch { /* Preserve the initialization error. */ }
      throw error;
    }
  }
  private ensureWakeupIndexes(): void {
    const existing = new Map((this.connection.prepare("SELECT name,sql FROM sqlite_master WHERE type='index' AND name IN ('wakeup_due','wakeup_invalid_json','wakeup_expired_claims','wakeup_backfill_turn')").all() as {name:string;sql:string}[]).map(row => [row.name, row.sql]));
    const replace = (name: string, create: string): void => {
      if (existing.get(name) === create) return;
      // A concurrently ticking host must see either complete index definition.
      // Initialization closes the connection (rolling back) if the DDL fails.
      this.connection.exec(`BEGIN IMMEDIATE; DROP INDEX IF EXISTS ${name}; ${create}; COMMIT`);
    };
    replace('wakeup_due', `CREATE INDEX wakeup_due ON entities(${wakeupDueTime}) WHERE ${timedWakeup}`);
    replace('wakeup_invalid_json', `CREATE INDEX wakeup_invalid_json ON entities(kind) WHERE ${invalidSchedulerJson}`);
    replace('wakeup_expired_claims', `CREATE INDEX wakeup_expired_claims ON entities(${sqliteJson('body','$.state')},${sqliteJson('body','$.leaseExpiresAtMs')}) WHERE kind='backgroundOccurrence'`);
    replace('wakeup_backfill_turn', `CREATE INDEX wakeup_backfill_turn ON entities(${sqliteJson('body','$.turn')}) WHERE kind='backgroundOccurrenceBackfill'`);
  }
  dueWakeupRows(stamp: number, limit: number, after: { dueAt: number; rowId: number } | null) {
    const cursor = after ? `AND (${wakeupDueTime}, rowid) > (?, ?)` : '';
    return this.db.prepare(`SELECT id, body, rowid AS rowId, ${wakeupDueTime} AS dueAt
      FROM entities INDEXED BY wakeup_due WHERE ${timedWakeup} AND ${wakeupDueTime} <= ? ${cursor}
      ORDER BY ${wakeupDueTime}, rowid LIMIT ?`).all(stamp, ...(after ? [after.dueAt, after.rowId] : []), limit) as (SchedulerRow & { dueAt: number })[];
  }
  expiredWakeupOccurrenceRows(stamp: number, limit: number, cursor: number | null): SchedulerRow[] {
    const query = this.db.prepare(`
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
  hasInvalidSchedulerJson(): boolean {
    return this.db.prepare(`SELECT 1 FROM entities INDEXED BY wakeup_invalid_json WHERE ${invalidSchedulerJson} LIMIT 1`).get() !== undefined;
  }
  private preflightSchemaVersion(): void {
    const table = this.connection.prepare("SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name='migrations'").get();
    if (!table) return;
    const row = this.connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM migrations").get() as { version: unknown };
    if (typeof row.version === "number" && row.version > 1) {
      throw new HarnessError("STORAGE_DOWNGRADE_UNSUPPORTED", `Database schema version ${row.version} is newer than this binary supports (1).`);
    }
  }

  private initialize(migrations: readonly Migration[]): { backupPath: string | null; statements: Store['statements'] } {
    this.connection.exec("PRAGMA busy_timeout=5000");
    this.preflightSchemaVersion();
    this.connection.exec("PRAGMA journal_mode=WAL");
    this.connection.exec("PRAGMA foreign_keys=ON");
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS entities (kind TEXT NOT NULL, id TEXT NOT NULL, thread_id TEXT, body TEXT NOT NULL, PRIMARY KEY(kind,id));
      CREATE INDEX IF NOT EXISTS entities_thread ON entities(kind,thread_id);
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, type TEXT NOT NULL, thread_id TEXT, payload TEXT NOT NULL, occurred_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, hash TEXT NOT NULL, body TEXT NOT NULL);
      INSERT OR IGNORE INTO migrations(version) VALUES (1);
    `);
    this.ensureWakeupIndexes();
    const backupPath = applyMigrations(this.connection, this.dataDir, migrations).backupPath;
    return { backupPath, statements: {
      get: this.connection.prepare("SELECT body FROM entities WHERE kind=? AND id=?"),
      // rowid order is insertion order: callers rely on chronological message
      // order for windowing, cursor paging, and tail slices.
      allKind: this.connection.prepare("SELECT body FROM entities WHERE kind=? ORDER BY rowid"),
      allKindThread: this.connection.prepare("SELECT body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid"),
      messageCursor: this.connection.prepare("SELECT rowid FROM entities WHERE kind='message' AND id=? AND thread_id=?"),
      messageTail: this.connection.prepare("SELECT body FROM entities WHERE kind='message' AND thread_id=? ORDER BY rowid DESC LIMIT ?"),
      messageBefore: this.connection.prepare("SELECT body FROM entities WHERE kind='message' AND thread_id=? AND rowid<? ORDER BY rowid DESC LIMIT ?"),
      messageCount: this.connection.prepare("SELECT count(*) AS count FROM entities WHERE kind='message' AND thread_id=?"),
      messageCountBefore: this.connection.prepare("SELECT count(*) AS count FROM entities WHERE kind='message' AND thread_id=? AND rowid<?"),
      snapshotMessages: this.connection.prepare(`
        WITH groups AS (
          SELECT thread_id, COUNT(*) AS total, MIN(rowid) AS first_row
          FROM entities
          WHERE kind='message' AND (thread_id IS NULL OR thread_id NOT IN (SELECT value FROM json_each(:archivedIds)))
          GROUP BY thread_id
        ), tails AS MATERIALIZED (
          SELECT thread_id, total, CASE WHEN total <= :windowSize THEN first_row ELSE (
            SELECT rowid FROM entities
            WHERE kind='message' AND thread_id IS groups.thread_id
            ORDER BY rowid DESC LIMIT 1 OFFSET (:windowSize - 1)
          ) END AS first_retained
          FROM groups
        )
        SELECT entity.body, tails.total
        FROM tails CROSS JOIN entities AS entity
        WHERE entity.kind='message' AND entity.thread_id IS tails.thread_id AND entity.rowid >= tails.first_retained
        ORDER BY entity.rowid
      `),
      put: this.connection.prepare("INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET thread_id=excluded.thread_id,body=excluded.body"),
      remove: this.connection.prepare("DELETE FROM entities WHERE kind=? AND id=?"),
      receipt: this.connection.prepare("SELECT hash,body FROM receipts WHERE id=?"),
      insertEvent: this.connection.prepare("INSERT INTO events(id,type,thread_id,payload,occurred_at) VALUES(?,?,?,?,?)"),
      insertReceipt: this.connection.prepare("INSERT INTO receipts(id,hash,body) VALUES(?,?,?)"),
      eventsAfter: this.connection.prepare("SELECT * FROM events WHERE seq>? ORDER BY seq"),
      eventsAfterLimit: this.connection.prepare("SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT ?"),
      sequence: this.connection.prepare("SELECT COALESCE(MAX(seq),0) AS seq FROM events"),
      // Prepared once: snapshot() evaluates a compaction projection per usage row.
      compactionCounts: this.connection.prepare(`SELECT COUNT(*) AS attempts, COALESCE(SUM(CASE WHEN ${sqliteJson('a.body','$.candidate.status')}='FAILED' AND COALESCE(${PROVED},0)=0 THEN 1 ELSE 0 END),0) AS failed, COALESCE(SUM(CASE WHEN ${sqliteJson('a.body','$.candidate.status')}='DISCARDED' AND COALESCE(${PROVED},0)=0 THEN 1 ELSE 0 END),0) AS discarded ${COMPACTION_JOINED}`),
      compactionRows: this.connection.prepare(`SELECT a.body, u.body AS usage ${COMPACTION_JOINED} ORDER BY a.rowid DESC LIMIT 8`),
      validateEntityKind: this.connection.prepare("SELECT 1 AS found FROM entities WHERE kind=? AND CASE WHEN json_valid(body)<>1 THEN 1 WHEN json_type(body)<>'object' THEN 1 ELSE 0 END = 1 LIMIT 1"),
      validateEntityKindThread: this.connection.prepare("SELECT 1 AS found FROM entities WHERE kind=? AND thread_id=? AND CASE WHEN json_valid(body)<>1 THEN 1 WHEN json_type(body)<>'object' THEN 1 ELSE 0 END = 1 LIMIT 1"),
      validateLinkedCompactionUsage: this.connection.prepare("SELECT 1 AS found FROM entities u WHERE u.kind='compactionUsage' AND u.thread_id=? AND CASE WHEN json_valid(u.body)<>1 THEN 1 WHEN json_type(u.body)<>'object' THEN 1 ELSE 0 END = 1 AND EXISTS (SELECT 1 FROM entities a WHERE a.kind='compactionAttempt' AND a.thread_id=u.thread_id AND a.id=u.id) LIMIT 1"),
      validateReceipts: this.connection.prepare("SELECT 1 AS found FROM receipts WHERE CASE WHEN json_valid(body)<>1 THEN 1 WHEN json_type(body)<>'object' THEN 1 ELSE 0 END = 1 LIMIT 1"),
    }};
  }
  get<T = unknown>(kind: string, id: string): T | null {
    this.reconcileIfNeeded();
    const row = this.statements.get.get(kind, id) as { body: string } | undefined;
    if (!row) return null;
    const value = parseDurableJson(row.body, { table: 'entities', kind, id }) as { value?: RuntimeUsage };
    if (kind === 'usage' && value?.value && typeof value.value === 'object') {
      // A cached projection cannot follow a changed project, account or session.
      // Pre-ledger projections remain stored, but their historical owner is unknown.
      const {compaction: _historical, ...usage} = value.value as RuntimeUsage;
      const compaction = this.compactionProjection(id);
      return {...value, value: {...usage, ...(compaction ? {compaction} : {})}} as T;
    }
    return value as T;
  }
  compactionProjection(threadId: string, threads?: Map<string, Thread>): CompactionProjectionV1 | undefined {
    this.reconcileIfNeeded();
    const thread = threads ? threads.get(threadId) : this.get<Thread>('thread', threadId);
    // A retained model/session is already account-bound. As in Service.binding,
    // its absent legacy field means null; it never uses the selected default.
    if (!thread?.modelId) return;
    const ownerKey = compactionOwnerKey(thread, thread.modelId, thread.accountId ?? null);
    this.assertValidEntityJson('compactionAttempt', threadId);
    if (this.statements.validateLinkedCompactionUsage.get(threadId)) invalidStoreJson({ table: 'entities', kind: 'compactionUsage', threadId });
    const counts = this.statements.compactionCounts.get(threadId, ownerKey) as {attempts: number; failed: number; discarded: number};
    if (!counts.attempts) return;
    const rows = this.statements.compactionRows.all(threadId, ownerKey) as {body: string; usage: string | null}[];
    const candidates = rows.reverse().map(row => {
      const entry = parseDurableJson(row.body, { table: 'entities', kind: 'compactionAttempt', threadId }) as CompactionAttemptRecord;
      const usage = row.usage ? parseDurableJson(row.usage, { table: 'entities', kind: 'compactionUsage', threadId }) as {nativeReceipt?: NativeCompactionReceiptV1} : null;
      const proof = usage?.nativeReceipt?.status === 'APPLIED' && usage.nativeReceipt.candidateId === entry.id ? usage.nativeReceipt : undefined;
      return {metadata: entry.metadata, status: proof ? 'APPLIED' as const : entry.candidate.status,
        verdict: proof ? 'APPLIED' as const : entry.verdict, retainedConstraints: [...entry.candidate.retained], toolPairs: entry.candidate.toolPairs.length,
        estimatedByteReduction: null, measuredBeforeBytes: proof?.beforeBytes ?? null, measuredAfterBytes: proof?.afterBytes ?? null};
    });
    return {version: 1, candidates, accounting: {...counts, costBytes: 0}};
  }
  all<T = unknown>(kind: string, threadId?: string): T[] {
    this.reconcileIfNeeded();
    const rows = (threadId === undefined ? this.statements.allKind.all(kind) : this.statements.allKindThread.all(kind, threadId)) as { body: string }[];
    return rows.map(row => parseDurableJson(row.body, { table: 'entities', kind }) as T);
  }
  private timelineStatements = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  /** One chronological read across entity kinds for thread export. Kind values
   * are allowlisted and bound as parameters; SQL text never carries input. */
  timelineFor(threadId: string, kinds: readonly string[]): { kind: string; value: unknown }[] {
    this.reconcileIfNeeded();
    const allowed = new Set(['message', 'dataVersion', 'operation', 'request', 'artifact', 'resource', 'toolEffect']);
    if (!kinds.length || kinds.some(kind => !allowed.has(kind))) throw new HarnessError('INVALID_INPUT', 'Unknown timeline entity kind');
    const normalizedKinds = [...new Set(kinds)].sort();
    const key = normalizedKinds.join(',');
    let statement = this.timelineStatements.get(key);
    if (!statement) {
      statement = this.db.prepare(`SELECT kind, body FROM entities WHERE thread_id=? AND kind IN (${normalizedKinds.map(() => '?').join(',')}) ORDER BY rowid`);
      this.timelineStatements.set(key, statement);
    }
    const rows = statement.all(threadId, ...normalizedKinds) as { kind: string; body: string }[];
    return rows.map(row => ({ kind: row.kind, value: parseDurableJson(row.body, { table: 'entities', kind: row.kind }) }));
  }
  put(kind: string, id: string, threadId: string | null, value: unknown): void {
    if (!this.transactionOpen) throw new Error("Projection writes require a command transaction");
    this.statements.put.run(kind, id, threadId, JSON.stringify(value));
  }
  remove(kind: string, id: string): void {
    if (!this.transactionOpen) throw new Error("Projection writes require a command transaction");
    this.statements.remove.run(kind, id);
  }
  /** Roll the abandoned transaction back before answering. A read must never
   * observe uncommitted writes the reconcile discards, and a retried command
   * is itself the recovery path, so healing is attempted lazily at entry and
   * only a still-open orphan fails closed. */
  private reconcileIfNeeded(): void {
    if (!this.reconcileRequired) return;
    if (this.connection.isTransaction) {
      try { this.connection.exec("ROLLBACK"); } catch { /* State is checked again below. */ }
    }
    if (this.connection.isTransaction) throw new HarnessError('STORE_INCONSISTENT', 'A previous transaction is still open and its uncommitted writes are visible; reopen the store.');
    this.reconcileRequired = false;
  }
  private assertValidEntityJson(kind: string, threadId?: string): void {
    const row = threadId === undefined ? this.statements.validateEntityKind.get(kind) : this.statements.validateEntityKindThread.get(kind, threadId);
    if (row) invalidStoreJson({ table: 'entities', kind, threadId: threadId ?? null });
  }
  private assertValidReceiptJson(): void {
    if (this.statements.validateReceipts.get()) invalidStoreJson({ table: 'receipts' });
  }
  receipt(command: HostCommand): CommandReceipt | null {
    this.reconcileIfNeeded();
    const row = this.statements.receipt.get(command.id) as { hash: string; body: string } | undefined;
    if (!row) return null;
    if (row.hash !== digest(command)) throw new HarnessError("DUPLICATE_COMMAND", "Command ID reused with different content");
    return parseDurableJson(row.body, { table: 'receipts', id: command.id }) as CommandReceipt;
  }
  command(command: HostCommand, apply: () => unknown): CommandReceipt {
    const existing = this.receipt(command); if (existing) return existing;
    try {
      const {event,result}=this.commit(command.type,command.threadId??null,apply,command);
      return {commandId:command.id,eventSeq:event.seq,result};
    } catch (error) {
      // A competing writer may have committed the same command while ours
      // failed; its durable receipt wins over our error. Re-check only once
      // our own transaction has actually closed: while it is still open the
      // row we read could be our own uncommitted insert, not durable proof.
      if (!this.connection.isTransaction) {
        const raced = this.receipt(command);
        if (raced) return raced;
      }
      throw error;
    }
  }
  /** SQLITE_BUSY (5) and SQLITE_LOCKED (6) classify as retryable store contention. */
  private static transactionError(error: unknown): unknown {
    const errcode = (error as { errcode?: number } | null | undefined)?.errcode;
    if (errcode === 5 || errcode === 6) return new HarnessError('STORE_BUSY', 'The store is busy with another writer. Retry the command.', { cause: (error as Error).message });
    return error;
  }
  private commit(type: string, threadId: string | null, apply: () => unknown, command?: HostCommand): {event:WorkspaceEvent;result:unknown};
  private commit(type: null, threadId: null, apply: () => unknown): {event:null;result:unknown};
  private commit(type: string | null, threadId: string | null, apply: () => unknown, command?: HostCommand): {event:WorkspaceEvent|null;result:unknown} {
    if (this.transactionOpen) throw new Error("Nested command transaction");
    if (this.connection.isTransaction) {
      // A failed rollback can leave this connection's own transaction open;
      // the store owns the connection, so reclaim it instead of wedging.
      try { this.connection.exec("ROLLBACK"); } catch { /* The orphan is closed on a best-effort basis. */ }
      if (this.connection.isTransaction) throw new HarnessError('STORE_INCONSISTENT', 'The store transaction could not be reconciled. Reopen the store.');
    }
    this.reconcileRequired = false;
    try { this.connection.exec("BEGIN IMMEDIATE"); }
    catch (error) { throw Store.transactionError(error); }
    this.transactionOpen = true;
    let event: WorkspaceEvent | null = null;
    let result: unknown;
    try {
      result = apply() ?? null;
      if (result && typeof (result as Promise<unknown>).then === "function") { void Promise.resolve(result).catch(() => {}); throw new Error("Async work cannot run in a SQLite transaction"); }
      if (type !== null) {
        const id = randomUUID(), occurredAt = new Date().toISOString();
        const inserted = this.statements.insertEvent.run(id, type, threadId, JSON.stringify({ result }), occurredAt);
        event = { seq: Number(inserted.lastInsertRowid), id, type, threadId, payload: { result }, occurredAt };
        if(command){const receipt:CommandReceipt={commandId:command.id,eventSeq:event.seq,result};this.statements.insertReceipt.run(command.id,digest(command),JSON.stringify(receipt));}
      }
      this.connection.exec("COMMIT");
    } catch (error) {
      // Preserve the causal failure: a rollback error must not replace it.
      try { this.connection.exec("ROLLBACK"); } catch { /* best-effort rollback */ }
      throw Store.transactionError(error);
    }
    finally {
      this.transactionOpen = false;
      // A still-open transaction here means the rollback failed; until a
      // later commit reconciles it, reads would see abandoned writes.
      if (this.connection.isTransaction) this.reconcileRequired = true;
    }
    if (event) {
      this.committedEvents.push(event);
      this.drainCommittedEvents();
    }
    return {event,result};
  }
  private drainCommittedEvents(): void {
    if (this.drainingEvents) return;
    this.drainingEvents = true;
    try {
      // Reentrant commits wait until every listener has seen the current event.
      while (this.committedEvents.length) {
        const event = this.committedEvents.shift()!;
        for (const listener of this.listeners) { try { listener(event); } catch { /* A subscriber cannot roll back a committed command. */ } }
      }
    } finally { this.drainingEvents = false; }
  }
  internal(type: string, threadId: string | null, apply: () => unknown): unknown {
    return this.commit(type,threadId,apply).result;
  }
  /** Atomically write private host evidence without a public workspace event. */
  privateDiagnosticTransaction(apply: () => void): void {
    if (this.inTransaction) apply();
    else this.commit(null, null, apply);
  }
  eventsAfter(seq: number, limit?: number): WorkspaceEvent[] {
    this.reconcileIfNeeded();
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)) throw new HarnessError('INVALID_INPUT', 'Event page size must be between 1 and 1000');
    const rows = (limit === undefined ? this.statements.eventsAfter.all(seq) : this.statements.eventsAfterLimit.all(seq, limit)) as unknown as { seq: number; id: string; type: string; thread_id: string | null; payload: string; occurred_at: string }[];
    return rows.map(row => ({ seq: row.seq, id: row.id, type: row.type, threadId: row.thread_id, payload: parseDurableJson(row.payload, { table: 'events', id: row.id, seq: row.seq }), occurredAt: row.occurred_at }));
  }
  get sequence(): number { this.reconcileIfNeeded(); return Number((this.statements.sequence.get() as { seq: number }).seq); }
  /** Oldest retained event seq; consumers holding a lower cursor have lost the
   * gap (read-sync resyncs against this floor). */
  retentionFloor(): number {
    return (this.db.prepare("SELECT COALESCE(MIN(seq),0) AS floor FROM events").get() as { floor: number }).floor;
  }
  /** Lowest seq a durable consumer may still replay: plan extensions keep a
   * persisted `reportWatermark` and read `seq > watermark`, so rows at or
   * below the minimum watermark are expendable. */
  private retentionWatermarkFloor(): number {
    this.assertValidEntityJson('planExtension');
    const row = this.db.prepare(`SELECT MIN(${sqliteJson('body','$.reportWatermark')}) AS watermark FROM entities WHERE kind='planExtension' AND ${sqliteJsonType('body','$.reportWatermark')}='integer'`).get() as { watermark: number | null };
    return row.watermark ?? Number.MAX_SAFE_INTEGER;
  }
  /** Bounded, resumable deletion of replayable event history and expiry of
   * command receipts. Keeps `seq > floor` where
   * `floor = min(headSeq - keepEvents, minWatermark)` so both the recency
   * window and every durable consumer cursor stay readable. Each batch is its
   * own committed transaction, so an interrupted sweep resumes safely on the
   * next call; a `store.retention.swept` audit event is recorded on success.
   * Receipts tied to retained events are kept. Receipts referenced by a live
   * `workspaceAction`/`workspaceActionOutcome` entity's command or by an
   * unresolved `intakeApprovalClaim` are always kept so crash recovery can
   * still resolve uncertain outcomes. An expired receipt is tombstoned, not
   * deleted: its `id`, `hash` and `eventSeq` survive so a replayed command
   * still dedupes and a reused ID with different content still raises
   * DUPLICATE_COMMAND, while the heavy `result` payload is dropped
   * (`result: null`, `expired: true`). */
  retentionSweep(options: { keepEvents?: number; batchSize?: number; maxBatches?: number; receipts?: 'with-events' | 'keep' } = {}): { floor: number; removedEvents: number; removedReceipts: number; batches: number } {
    if (this.transactionOpen) throw new HarnessError('TRANSACTION_OPEN', 'Retention sweep cannot run inside a command transaction');
    const keep = options.keepEvents ?? 50_000;
    if (!Number.isSafeInteger(keep) || keep < 1) throw new HarnessError('INVALID_INPUT', 'keepEvents must be a positive integer');
    const batch = Math.max(1, Math.min(10_000, options.batchSize ?? 5_000));
    const floor = Math.max(0, Math.min(this.sequence - keep, this.retentionWatermarkFloor()));
    if (floor <= 0) return { floor, removedEvents: 0, removedReceipts: 0, batches: 0 };
    const removeEvents = this.db.prepare("DELETE FROM events WHERE seq IN (SELECT seq FROM events WHERE seq<=? LIMIT ?)");
    this.assertValidReceiptJson();
    this.assertValidEntityJson('workspaceAction');
    this.assertValidEntityJson('workspaceActionOutcome');
    this.assertValidEntityJson('intakeApprovalClaim');
    const expireReceipts = this.db.prepare(`UPDATE receipts SET body=json_object('commandId',id,'eventSeq',${sqliteJson('body','$.eventSeq')},'result',null,'expired',json('true')) WHERE id IN (SELECT id FROM receipts WHERE ${sqliteJson('body','$.eventSeq')}<=? AND COALESCE(${sqliteJson('body','$.expired')},0)!=1 AND id NOT IN (SELECT ${sqliteJson('body','$.command.id')} FROM entities WHERE kind IN ('workspaceAction','workspaceActionOutcome') AND ${sqliteJsonType('body','$.command.id')}='text' UNION SELECT ${sqliteJson('body','$.threadCommandId')} FROM entities WHERE kind='intakeApprovalClaim' AND ${sqliteJsonType('body','$.threadCommandId')}='text' UNION SELECT ${sqliteJson('body','$.messageCommandId')} FROM entities WHERE kind='intakeApprovalClaim' AND ${sqliteJsonType('body','$.messageCommandId')}='text') LIMIT ?)`);
    let removedEvents = 0, removedReceipts = 0, batches = 0;
    while (options.maxBatches === undefined || batches < options.maxBatches) {
      this.db.exec("BEGIN IMMEDIATE"); this.transactionOpen = true;
      let batchEvents = 0, batchReceipts = 0;
      try {
        batchEvents = Number(removeEvents.run(floor, batch).changes);
        if (options.receipts !== 'keep') batchReceipts = Number(expireReceipts.run(floor, batch).changes);
        this.db.exec("COMMIT");
      } catch (error) {
        try { this.connection.exec("ROLLBACK"); } catch { /* Preserve the batch failure. */ }
        throw error;
      } finally {
        this.transactionOpen = false;
        // Reuse command recovery so readers never observe abandoned deletions.
        if (this.connection.isTransaction) this.reconcileRequired = true;
      }
      removedEvents += batchEvents; removedReceipts += batchReceipts; batches++;
      if (batchEvents < batch && batchReceipts < batch) break;
    }
    this.commit('store.retention.swept', null, () => ({ floor, removedEvents, removedReceipts, batches, keepEvents: keep }));
    return { floor, removedEvents, removedReceipts, batches };
  }
  /** True while a command/internal commit is open: host modules invoked from
   * a command write through the open transaction instead of opening a nested
   * one (Store rejects nested commits). */
  get inTransaction(): boolean { return this.transactionOpen; }
  /** Multi-statement projections need one committed view: a second
   * connection can commit between the archived-set read and the entity scan.
   * Inside a command transaction the write txn already pins the view. */
  private readConsistent<T>(read: () => T): T {
    if (this.transactionOpen) return read();
    this.reconcileIfNeeded();
    try { this.connection.exec("BEGIN DEFERRED"); }
    catch (error) { throw Store.transactionError(error); }
    try {
      const value = read();
      this.connection.exec("COMMIT");
      return value;
    } catch (error) {
      try { this.connection.exec("ROLLBACK"); } catch { /* Preserve the read failure. */ }
      throw Store.transactionError(error);
    } finally {
      // A still-open transaction here means rollback failed after the read
      // transaction was abandoned. Reconcile before any later read so that
      // uncommitted residue cannot become a stale committed view.
      if (this.connection.isTransaction) this.reconcileRequired = true;
    }
  }
  private visibleEntities() {
    const archivedRows = this.connection.prepare("SELECT id,body FROM entities WHERE kind=?").all("archivedThread") as { id: string; body: string }[];
    const archived = new Set(archivedRows.filter(row => parseDurableJson(row.body, { table: 'entities', kind: 'archivedThread', id: row.id })).map(row => row.id));
    const archivedIds = JSON.stringify([...archived]);
    const rows = this.connection.prepare("SELECT body FROM entities WHERE kind=? AND (thread_id IS NULL OR thread_id NOT IN (SELECT value FROM json_each(?))) ORDER BY rowid");
    const visible = <T>(kind: string): T[] => (rows.all(kind, archivedIds) as {body: string}[]).map(row => parseDurableJson(row.body, { table: 'entities', kind }) as T);
    return {archived, archivedIds, visible};
  }
  /** Inbox and desktop notification polling need no transcripts or artifact history. */
  attentionProjection(): Pick<Snapshot, "threads" | "requests" | "operations"> {
    return this.readConsistent(() => {
      const {archived, visible} = this.visibleEntities();
      return {
        threads: this.all<Snapshot["threads"][number]>("thread").filter(thread => !archived.has(thread.id)),
        requests: visible("request"),
        operations: visible("operation"),
      };
    });
  }
  snapshot(): Snapshot {
    return this.readConsistent(() => this.buildSnapshot());
  }
  private buildSnapshot(): Snapshot {
    const allThreads = this.all<Snapshot["threads"][number]>("thread");
    const {archived, archivedIds, visible} = this.visibleEntities();
    const threads = allThreads.filter(thread => !archived.has(thread.id));
    const artifacts = visible<Snapshot["artifacts"][number]>("artifact"), requests = visible<Snapshot["requests"][number]>("request");
    const data = visible<Snapshot["data"][number]>("data"), seen = new Set(data.map(d => d.id + "@" + d.revision));
    const refs = [...artifacts.flatMap(a => Object.values(a.bindings).flatMap(b => b.mode === "snapshot" ? [b.ref] : [])), ...requests.flatMap(r => r.basis)];
    for (const ref of refs) { const key = ref.id + "@" + ref.revision; if (!seen.has(key)) { const item = this.get<Snapshot["data"][number]>("dataVersion", key); if (item) { data.push(item); seen.add(key); } } }
    const skillUsage=new Map((this.connection.prepare('SELECT id,body FROM entities WHERE kind=?').all('skillUsage') as {id:string;body:string}[]).map(row=>[row.id,parseDurableJson(row.body, { table: 'entities', kind: 'skillUsage', id: row.id }) as {count:number;lastUsedAt:string}]));
    // Locate each visible thread's cutoff using the index, then read retained bodies.
    // Keep global insertion order for consumers that combine messages across threads.
    const rows = this.statements.snapshotMessages.all({archivedIds, windowSize: MESSAGE_WINDOW}) as {body:string; total:number}[];
    const messagesTruncated: Record<string, number> = {};
    const messages = rows.map(row => {
      const message = parseDurableJson(row.body, { table: 'entities', kind: 'message' }) as Message;
      if (row.total > MESSAGE_WINDOW) messagesTruncated[message.threadId] = row.total - MESSAGE_WINDOW;
      return message;
    });
    this.assertValidEntityJson('skillProposal');
    return {
      seq: this.sequence, threads, archivedThreads: allThreads.filter(thread => archived.has(thread.id)), messages, messagesTruncated, artifacts, userStates: visible("userState"),

      data, requests, accounts: this.all('account'), skills:this.all<import('../contracts/skills.ts').SkillSummary>('skill').map(skill=>{const usage=skillUsage.get(skill.name);return usage?{...skill,useCount:usage.count,lastUsedAt:usage.lastUsedAt}:skill;}),skillProposals:(this.db.prepare(`SELECT json_remove(CASE WHEN json_valid(body)=1 THEN body END,'$.operations') AS body FROM entities WHERE kind=? AND ${sqliteJson('body','$.status')}='pending'`).all('skillProposal') as {body:string}[]).map(row=>parseDurableJson(row.body, { table: 'entities', kind: 'skillProposal' }) as import('../contracts/skills.ts').SkillProposalSummary),learning:this.get('learningStatus','global')??{supported:false,status:'idle',lastReview:null},operations: visible("operation"), resources: visible("resource"), memory: visible('taskMemory'), turnTimings: visible('turnTiming'),
      usage: Object.fromEntries((() => {
        // Batch: reuse the loaded threads instead of a get()+projection per row.
        const threadsById = new Map(allThreads.map(thread => [thread.id, thread]));
        return visible<{ id: string; value: RuntimeUsage }>("usage").map(row => {
          const { compaction: _historical, ...value } = row.value as RuntimeUsage & { compaction?: unknown };
          const compaction = this.compactionProjection(row.id, threadsById);
          return [row.id, { ...value, ...(compaction ? { compaction } : {}) }];
        });
      })()) as Snapshot["usage"],
      modelRequests: visible<{ id: string; value: import('../contracts/model-request.ts').ModelRequestObservationV1 }>("modelRequest").reduce((grouped, item) => { const owner = item.value?.owner?.threadId; if (owner) (grouped[owner] ??= []).push(item.value); return grouped; }, {} as Record<string, import('../contracts/model-request.ts').ModelRequestObservationV1[]>),
      settings: this.get("settings", "global") ?? { theme: "dark", modelId: null },
      activeThreadId: threads.find(t => !t.sideParentId && t.runId !== null && (t.status === "working" || t.status === "awaiting_input"))?.id ?? null
    };
  }
  messagesFor(threadId: string, beforeId?: string, limit = 200): { messages: Message[]; truncated: number } {
    this.reconcileIfNeeded();
    const cap = Math.min(500, Math.max(1, Math.ceil(limit)));
    let rows: { body: string }[], count: { count: number };
    if (beforeId === undefined) {
      rows = this.statements.messageTail.all(threadId, cap) as { body: string }[];
      count = this.statements.messageCount.get(threadId) as { count: number };
    } else {
      const cursor = this.statements.messageCursor.get(beforeId, threadId) as { rowid: number } | undefined;
      if (!cursor) throw new HarnessError('INVALID_INPUT', 'Unknown message cursor');
      rows = this.statements.messageBefore.all(threadId, cursor.rowid, cap) as { body: string }[];
      count = this.statements.messageCountBefore.get(threadId, cursor.rowid) as { count: number };
    }
    return { messages: rows.reverse().map(row => parseDurableJson(row.body, { table: 'entities', kind: 'message', threadId }) as Message), truncated: count.count - rows.length };
  }
  subscribe(listener: (event: WorkspaceEvent) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  close(): void { this.listeners.clear(); this.committedEvents.length = 0; this.connection.close(); }
}
