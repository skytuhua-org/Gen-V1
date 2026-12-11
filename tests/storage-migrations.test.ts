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

  it("rejects a newer store before initialization creates or replaces schema objects", () => {
    const d = dir();
    const seed = database(d);
    seed.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY); INSERT INTO migrations(version) VALUES (3)");
    seed.close();

    expect(() => new Store(d)).toThrowError(expect.objectContaining({ code: "STORAGE_DOWNGRADE_UNSUPPORTED" }));

    const probe = database(d);
    expect(currentVersion(probe)).toBe(3);
    expect(probe.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index') AND name IN ('entities','events','receipts','entities_thread','wakeup_due','wakeup_invalid_json','wakeup_expired_claims','wakeup_backfill_turn')").all()).toEqual([]);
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
});
