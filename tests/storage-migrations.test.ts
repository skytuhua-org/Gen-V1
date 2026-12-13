import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../packages/storage/store.ts";
import { applyMigrations, backupDatabaseSync, currentVersion, listBackups, restoreBackup, type Migration } from "../packages/storage/migrations.ts";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });
function dir() { const d = mkdtempSync(join(tmpdir(), "harness-migrations-")); cleanups.push(() => rmSync(d, { recursive: true, force: true })); return d; }
function database(d: string) { const db = new DatabaseSync(join(d, "harness.sqlite")); cleanups.push(() => { try { db.close(); } catch { /* already closed */ } }); return db; }

const v2: Migration = { version: 2, name: "add migration probe column", up: db => db.exec("ALTER TABLE entities ADD COLUMN probe TEXT") };

describe("crash-safe migrations", () => {
  it("opens a fresh store at version 1 with no backup or migration work", () => {
    const d = dir();
    const store = new Store(d);
    expect(currentVersion(store.db)).toBe(1);
    expect(store.lastBackupPath).toBeNull();
    expect(listBackups(d)).toEqual([]);
    store.close();
    const reopen = new Store(d);
    expect(reopen.lastBackupPath).toBeNull();
    expect(listBackups(d)).toEqual([]);
    reopen.close();
  });

  it("uses WAL mode and a busy timeout for file-backed stores", () => {
    const d = dir();
    const store = new Store(d);
    expect(store.db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(store.db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    store.close();
  });

  it("fails closed with STORAGE_INIT_FAILED when WAL journal mode cannot be verified for a file-backed store", () => {
    const d = dir();
    const originalPrepare = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql === "PRAGMA journal_mode=WAL") {
        return { get: () => ({ journal_mode: "delete" }) } as unknown as ReturnType<DatabaseSync["prepare"]>;
      }
      return originalPrepare.call(this, sql);
    });
    try {
      expect(() => new Store(d)).toThrowError(expect.objectContaining({ code: "STORAGE_INIT_FAILED" }));
    } finally {
      spy.mockRestore();
    }
  });

  it("rejects a newer store before initialization creates or replaces schema objects", () => {
    const d = dir();
    const seed = database(d);
    seed.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY); INSERT INTO migrations(version) VALUES (3)");
    seed.close();

    expect(() => new Store(d)).toThrowError(expect.objectContaining({ code: "STORAGE_DOWNGRADE_UNSUPPORTED" }));

    const probe = database(d);
    expect(currentVersion(probe)).toBe(3);
    expect(probe.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index') AND name IN ('entities','events','receipts','entities_thread','events_thread_type_seq','receipts_event_seq','wakeup_due','wakeup_invalid_json','wakeup_expired_claims','wakeup_backfill_turn')").all()).toEqual([]);
    probe.close();
  });

  it("keeps migrations above SCHEMA_VERSION dormant in Store and applies them only to an explicit target", () => {
    const d = dir();
    const store = new Store(d, { migrations: [v2] });
    expect(currentVersion(store.db)).toBe(1);
    expect(store.lastBackupPath).toBeNull();
    expect(listBackups(d)).toEqual([]);
    store.close();

    const db = database(d);
    expect(applyMigrations(db, d, [v2], 2).backupPath).toBe(join(d, "backups", listBackups(d)[0]));
    expect(currentVersion(db)).toBe(2);
    const backups = listBackups(d);
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^harness-v1-pre-v2-\d{8}T\d{9}Z-[0-9a-f]{8}\.sqlite$/);
    db.close();
    const backup = new DatabaseSync(join(d, "backups", backups[0]));
    expect(currentVersion(backup)).toBe(1);
    backup.close();
  });

  it("rolls back a crashed migration, stays readable at the old version and re-runs cleanly", () => {
    const d = dir();
    const seeded = new Store(d);
    seeded.close();
    const crashing: Migration = { version: 2, name: "crash after one write", up: db => { db.exec("CREATE TABLE scratch (id TEXT)"); throw new Error("boom"); } };
    const crashed = database(d);
    expect(() => applyMigrations(crashed, d, [crashing], 2)).toThrowError(expect.objectContaining({ code: "MIGRATION_FAILED" }));
    expect(currentVersion(crashed)).toBe(1);
    crashed.close();

    const plain = new Store(d);
    expect(currentVersion(plain.db)).toBe(1);
    expect(() => plain.db.prepare("SELECT id FROM scratch")).toThrow();
    plain.close();

    const fixed = database(d);
    expect(() => applyMigrations(fixed, d, [v2], 2)).not.toThrow();
    expect(currentVersion(fixed)).toBe(2);
    expect(listBackups(d).length).toBeGreaterThanOrEqual(1);
    fixed.close();
  });

  it("refuses a database newer than this binary without writing", () => {
    const d = dir();
    const db = database(d);
    db.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY); INSERT INTO migrations(version) VALUES (3)");
    expect(() => applyMigrations(db, d, [])).toThrowError(expect.objectContaining({ code: "STORAGE_DOWNGRADE_UNSUPPORTED" }));
    expect(currentVersion(db)).toBe(3);
    db.close();
  });

  it("restores a pre-migration backup over a corrupted store", () => {
    const d = dir();
    const seeded = new Store(d);
    seeded.internal("fixture", null, () => seeded.put("data", "kept", null, { id: "kept", revision: 1, value: "before" }));
    seeded.close();
    const migrating = database(d);
    applyMigrations(migrating, d, [v2], 2);
    const backup = listBackups(d)[0];
    migrating.close();

    const corrupted = database(d);
    corrupted.exec("DELETE FROM entities; INSERT INTO migrations(version) VALUES (9)");
    corrupted.close();
    restoreBackup(d, backup);
    const reopened = new Store(d);
    expect(reopened.get<{ value: string }>("data", "kept")?.value).toBe("before");
    expect(currentVersion(reopened.db)).toBe(1);
    reopened.close();
  });

  it("restores a valid backup when the current store header is damaged", () => {
    const d = dir();
    const seeded = new Store(d);
    seeded.internal("fixture", null, () => seeded.put("data", "kept", null, { id: "kept", revision: 1, value: "before" }));
    seeded.close();
    const migrating = database(d);
    applyMigrations(migrating, d, [v2], 2);
    const backup = listBackups(d)[0];
    migrating.close();

    writeFileSync(join(d, "harness.sqlite"), "not a sqlite database");
    restoreBackup(d, backup);
    const reopened = new Store(d);
    expect(reopened.get<{ value: string }>("data", "kept")?.value).toBe("before");
    reopened.close();
  });

  it.each(["../evil", "harness.sqlite", "harness-v1-pre-v1-badname.sqlite", "harness-v9-pre-v9-20990101T000000Z.sqlite"])(
    "rejects invalid or missing backup names: %s", name => {
      const d = dir();
      expect(() => restoreBackup(d, name)).toThrowError(expect.objectContaining({ code: "RESTORE_INVALID_BACKUP" }));
    });

  it.each([
    ["skipped interior version", [{ version: 2, name: "v2", up: () => {} }, { version: 4, name: "skipped v3", up: () => {} }]],
    ["missing target version", [{ version: 2, name: "v2", up: () => {} }, { version: 3, name: "v3", up: () => {} }]],
  ])("rejects a non-contiguous registry before any write: %s", (_name, migrations) => {
    const d = dir();
    const seeded = new Store(d);
    seeded.close();
    const db = database(d);
    expect(() => applyMigrations(db, d, migrations, 4)).toThrowError(expect.objectContaining({ code: "MIGRATION_FAILED" }));
    expect(currentVersion(db)).toBe(1);
    expect(listBackups(d)).toEqual([]);
    db.close();
  });

  it("backs up writes that were still in the WAL", () => {
    const d = dir();
    const seeded = new Store(d);
    seeded.close();
    const db = database(d);
    db.exec("CREATE TABLE wal_probe (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.prepare("INSERT INTO wal_probe(id, value) VALUES (?, ?)").run("wal-row", "checkpointed");
    const backup = backupDatabaseSync(db, d, 2);
    db.close();
    const probe = new DatabaseSync(backup, { readOnly: true });
    expect(probe.prepare("SELECT value FROM wal_probe WHERE id = ?").get("wal-row")).toEqual({ value: "checkpointed" });
    expect(currentVersion(probe)).toBe(1);
    probe.close();
  });

  it("fails closed when the WAL checkpoint cannot complete", () => {
    const d = dir();
    const seeded = new Store(d);
    seeded.close();
    const db = database(d);
    db.exec("CREATE TABLE wal_probe (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.prepare("INSERT INTO wal_probe(id, value) VALUES (?, ?)").run("wal-row", "pinned");
    const reader = new DatabaseSync(join(d, "harness.sqlite"));
    cleanups.push(() => { try { reader.close(); } catch { /* already closed */ } });
    reader.exec("BEGIN");
    reader.prepare("SELECT value FROM wal_probe WHERE id = ?").get("wal-row");
    expect(() => backupDatabaseSync(db, d, 2)).toThrowError(expect.objectContaining({ code: "BACKUP_FAILED" }));
    reader.exec("ROLLBACK");
    reader.close();
    db.close();
    expect(listBackups(d)).toEqual([]);
  });

  it("does not list an interrupted temporary backup as a valid backup", () => {
    const d = dir();
    mkdirSync(join(d, "backups"), { recursive: true });
    writeFileSync(join(d, "backups", ".harness-v1-pre-v2-20260101T000000000Z-deadbeef.sqlite.interrupted.tmp"), "partial");
    expect(listBackups(d)).toEqual([]);
  });

  it("creates distinct intact snapshots even within one millisecond", () => {
    const d = dir();
    const seeded = new Store(d);
    seeded.close();
    const db = database(d);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 0, 1, 0, 0, 0, 25));
      backupDatabaseSync(db, d, 2);
      backupDatabaseSync(db, d, 2);
    } finally { vi.useRealTimers(); }
    const backups = listBackups(d);
    expect(backups).toHaveLength(2);
    expect(backups[0]).not.toBe(backups[1]);
    for (const backup of backups) {
      const probe = new DatabaseSync(join(d, "backups", backup), { readOnly: true });
      expect(currentVersion(probe)).toBe(1);
      probe.close();
    }
    db.close();
  });

  it("rejects a corrupt backup before replacing the live store", () => {
    const d = dir();
    const seeded = new Store(d);
    seeded.internal("fixture", null, () => seeded.put("data", "kept", null, { id: "kept", revision: 1, value: "live" }));
    seeded.close();
    mkdirSync(join(d, "backups"), { recursive: true });
    writeFileSync(join(d, "backups", "harness-v1-pre-v2-20260101T000000000Z.sqlite"), "not sqlite");
    writeFileSync(join(d, "backups", "harness-v1-pre-v2-20260101T000000001Z.sqlite"), "");
    expect(() => restoreBackup(d, "harness-v1-pre-v2-20260101T000000000Z.sqlite")).toThrowError(expect.objectContaining({ code: "RESTORE_INVALID_BACKUP" }));
    expect(() => restoreBackup(d, "harness-v1-pre-v2-20260101T000000001Z.sqlite")).toThrowError(expect.objectContaining({ code: "RESTORE_INVALID_BACKUP" }));
    const reopened = new Store(d);
    expect(reopened.get<{ value: string }>("data", "kept")?.value).toBe("live");
    reopened.close();
  });

  it("keeps at most five backups", () => {
    const d = dir();
    const seeded = new Store(d);
    seeded.close();
    const db = database(d);
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 7; i++) { vi.setSystemTime(new Date(2026, 0, 1, 0, 0, i)); backupDatabaseSync(db, d, 2); }
    } finally { vi.useRealTimers(); }
    expect(listBackups(d)).toHaveLength(5);
    db.close();
  });

  it("creates hot event/receipt indexes used by EXPLAIN QUERY PLAN and tolerates malformed receipt JSON", () => {
    const d = dir();
    // Simulate an older v1 database that lacks the new indexes before Store opens it.
    const legacy = database(d);
    legacy.exec(`
      CREATE TABLE migrations (version INTEGER PRIMARY KEY);
      CREATE TABLE entities (kind TEXT NOT NULL, id TEXT NOT NULL, thread_id TEXT, body TEXT NOT NULL, PRIMARY KEY(kind,id));
      CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, type TEXT NOT NULL, thread_id TEXT, payload TEXT NOT NULL, occurred_at TEXT NOT NULL);
      CREATE TABLE receipts (id TEXT PRIMARY KEY, hash TEXT NOT NULL, body TEXT NOT NULL);
      INSERT INTO migrations(version) VALUES (1);
      INSERT INTO receipts(id, hash, body) VALUES ('malformed-receipt', 'h0', '{not-valid-json');
    `);
    legacy.close();

    const store = new Store(d);
    try {
      const sqlJson = (column: string, path: string) => `CASE WHEN json_valid(${column})=1 THEN json_extract(${column},'${path}') END`;
      const planOf = (sql: string, ...params: (string | number)[]) =>
        (store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map(row => row.detail);

      const indexes = (store.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name IN ('events_thread_type_seq','receipts_event_seq') ORDER BY name").all() as { name: string }[]).map(row => row.name);
      expect(indexes).toEqual(["events_thread_type_seq", "receipts_event_seq"]);

      // 1. Tool-effect capture filter uses events_thread_type_seq.
      const toolEffectPlan = planOf(
        "SELECT seq FROM events WHERE seq <= ? AND thread_id = ? AND type LIKE 'toolEffect.%'",
        10, "t1",
      );
      expect(toolEffectPlan.some(detail => detail.includes("events_thread_type_seq"))).toBe(true);

      // 2. Native compaction protection uses events_thread_type_seq without table scan.
      const nativeProtectionPlan = planOf(
        "SELECT seq, payload FROM events WHERE type='input.processing' AND thread_id=? ORDER BY seq",
        "t1",
      );
      expect(nativeProtectionPlan.some(detail => detail.includes("events_thread_type_seq"))).toBe(true);
      expect(nativeProtectionPlan.some(detail => detail.includes("SCAN events"))).toBe(false);

      // 3. Compaction witness join uses BOTH events_thread_type_seq and receipts_event_seq.
      const witnessPlan = planOf(
        `SELECT e.seq,e.payload,r.id,r.body FROM events e JOIN receipts r ON ${sqlJson("r.body", "$.eventSeq")}=+e.seq
         WHERE e.type='run.compact' AND e.thread_id=? AND json_valid(e.payload) AND json_valid(r.body) ORDER BY e.seq LIMIT 2`,
        "t1",
      );
      expect(witnessPlan.some(detail => detail.includes("events_thread_type_seq"))).toBe(true);
      expect(witnessPlan.some(detail => detail.includes("receipts_event_seq"))).toBe(true);
      expect(witnessPlan.some(detail => detail.includes("SCAN r"))).toBe(false);

      // 4. Retention sweep receipt selection uses receipts_event_seq without scanning receipts.
      const retentionPlan = planOf(
        `SELECT id FROM receipts WHERE ${sqlJson("body", "$.eventSeq")}<=? AND COALESCE(${sqlJson("body", "$.expired")},0)!=1 LIMIT ?`,
        5, 100,
      );
      expect(retentionPlan.some(detail => detail.includes("receipts_event_seq"))).toBe(true);
      expect(retentionPlan.some(detail => detail.includes("SCAN receipts"))).toBe(false);

      // Malformed JSON row does not break index creation, and retentionSweep fails closed with STORE_INVALID until repaired.
      store.db.prepare("INSERT INTO receipts(id, hash, body) VALUES (?, ?, ?)").run(
        "old-valid", "h1", JSON.stringify({ commandId: "old-valid", eventSeq: 1, result: { ok: true } }),
      );
      store.db.prepare("INSERT INTO receipts(id, hash, body) VALUES (?, ?, ?)").run(
        "fresh-valid", "h2", JSON.stringify({ commandId: "fresh-valid", eventSeq: 50, result: { ok: true } }),
      );
      for (let i = 0; i < 6; i++) store.internal("fixture.tick", "t1", () => {});
      expect(() => store.retentionSweep({ keepEvents: 2 })).toThrowError(expect.objectContaining({ code: "STORE_INVALID" }));

      // Once the malformed row is removed, retentionSweep expires eligible receipts while preserving fresh ones.
      store.db.prepare("DELETE FROM receipts WHERE id='malformed-receipt'").run();
      const sweep = store.retentionSweep({ keepEvents: 2 });
      expect(sweep.removedReceipts).toBe(1);
      const oldBody = JSON.parse((store.db.prepare("SELECT body FROM receipts WHERE id='old-valid'").get() as { body: string }).body);
      expect(oldBody.expired).toBe(true);
      const freshBody = JSON.parse((store.db.prepare("SELECT body FROM receipts WHERE id='fresh-valid'").get() as { body: string }).body);
      expect(freshBody.expired).toBeUndefined();
    } finally {
      store.close();
    }
  });
});
