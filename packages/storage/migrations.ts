import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HarnessError } from "../contracts/index.ts";

/** One schema step. version must be a positive integer, applied strictly in
 * ascending order, each inside its own BEGIN IMMEDIATE transaction. */
export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly up: (db: DatabaseSync) => void;
}

/** Highest schema version this binary understands. Bump when adding a Migration. */
const SCHEMA_VERSION = 1;

const KEEP_BACKUPS = 5;
const BACKUP_NAME = /^harness-v\d+-pre-v\d+-\d{8}T\d{6}(?:\d{3})?Z(?:-(?:\d+|[0-9a-f]{8}))?\.sqlite$/;

export function currentVersion(db: DatabaseSync): number {
  const row = db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM migrations").get() as { v: number };
  return row.v;
}

/** Runs pending migrations up to targetVersion in ascending order, each inside
 * its own transaction. Returns the pre-migration backup path when one was taken. */
export function applyMigrations(db: DatabaseSync, dataDir: string, migrations: readonly Migration[], targetVersion = SCHEMA_VERSION): { backupPath: string | null } {
  const from = currentVersion(db);
  if (from > targetVersion) throw new HarnessError("STORAGE_DOWNGRADE_UNSUPPORTED", `Database schema version ${from} is newer than this binary supports (${targetVersion}).`);
  const seen = new Set<number>();
  for (const migration of migrations) {
    if (!Number.isSafeInteger(migration.version) || migration.version < 1 || seen.has(migration.version)) throw new HarnessError("MIGRATION_FAILED", "Migration registry has an invalid or duplicate version");
    seen.add(migration.version);
  }
  const pending = migrations.filter(migration => migration.version > from && migration.version <= targetVersion).sort((a, b) => a.version - b.version);
  // Pending steps must cover every version from `from + 1` through targetVersion.
  if (pending.length !== Math.max(0, targetVersion - from) || pending.some((migration, index) => migration.version !== from + index + 1)) throw new HarnessError("MIGRATION_FAILED", "Migration registry is not contiguous");
  let backupPath: string | null = null;
  if (pending.length && fileBacked(db)) backupPath = backupDatabaseSync(db, dataDir, targetVersion);
  for (const migration of pending) {
    try {
      db.exec("BEGIN IMMEDIATE");
      migration.up(db);
      db.prepare("INSERT INTO migrations(version) VALUES (?)").run(migration.version);
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* The failed transaction may have already released itself. */ }
      const message = error instanceof Error ? error.message : String(error);
      throw new HarnessError("MIGRATION_FAILED", `Migration ${migration.version} (${migration.name}) failed: ${message}`, { cause: error });
    }
  }
  return { backupPath };
}

function fileBacked(db: DatabaseSync): boolean {
  const rows = db.prepare("PRAGMA database_list").all() as { name: string; file: string }[];
  return rows.some(row => row.name === "main" && row.file !== "");
}

export function backupDatabaseSync(db: DatabaseSync, dataDir: string, toVersion: number): string {
  const backupsDir = join(dataDir, "backups");
  try {
    mkdirSync(backupsDir, { recursive: true });
    const sourceVersion = currentVersion(db);
    checkpointWal(db);
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(".", "");
    const base = `harness-v${sourceVersion}-pre-v${toVersion}-${stamp}`;
    let name: string, target: string;
    do {
      name = `${base}-${randomUUID().replace(/-/g, "").slice(0, 8)}.sqlite`;
      target = join(backupsDir, name);
    } while (existsSync(target));
    const temporary = join(backupsDir, `.${name}.${randomUUID()}.tmp`);
    try {
      // VACUUM INTO is SQLite's consistent online snapshot. It is still copied
      // through a random non-matching temporary name, fsynced and verified before
      // publication so a crash cannot create a partial valid-looking backup.
      db.exec(`VACUUM INTO '${temporary.replace(/'/g, "''")}'`);
      verifyBackupSnapshot(temporary, sourceVersion);
      renameSync(temporary, target);
    } finally {
      if (existsSync(temporary)) rmSync(temporary);
    }
    const backups = readdirSync(backupsDir).filter(file => BACKUP_NAME.test(file)).sort();
    for (const stale of backups.slice(0, Math.max(0, backups.length - KEEP_BACKUPS))) rmSync(join(backupsDir, stale));
    return target;
  } catch (error) {
    if (error instanceof HarnessError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new HarnessError("BACKUP_FAILED", `Could not back up the store before migration: ${message}`, { cause: error });
  }
}

function checkpointWal(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy?: unknown; log?: unknown; checkpointed?: unknown } | undefined;
  if (!row || row.busy !== 0 || typeof row.log !== "number" || typeof row.checkpointed !== "number" || row.log !== row.checkpointed) {
    throw new Error("WAL checkpoint did not complete before backup");
  }
}

function verifyBackupSnapshot(path: string, expectedVersion: number): void {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size < 100) throw new Error("backup snapshot is missing or truncated");
  const handle = openSync(path, "r+");
  try {
    const header = Buffer.alloc(16);
    if (readSync(handle, header, 0, 16, 0) !== 16 || header.toString("latin1") !== "SQLite format 3\0") throw new Error("backup snapshot does not have a SQLite header");
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  let probe: DatabaseSync | undefined;
  try {
    probe = new DatabaseSync(path, { readOnly: true });
    const checks = probe.prepare("PRAGMA quick_check").all() as { quick_check: string }[];
    if (checks.length !== 1 || checks[0].quick_check !== "ok") throw new Error("backup snapshot integrity check failed");
    if (currentVersion(probe) !== expectedVersion) throw new Error("backup snapshot schema version does not match the source store");
  } finally {
    try { probe?.close(); } catch { /* Preserve the snapshot verification error. */ }
  }
}

export function listBackups(dataDir: string): string[] {
  const backupsDir = join(dataDir, "backups");
  if (!existsSync(backupsDir)) return [];
  return readdirSync(backupsDir).filter(file => BACKUP_NAME.test(file)).sort();
}

/** Restore is destructive and must never run inside a live Store: close every
 * handle, call this, then reopen. */
export function restoreBackup(dataDir: string, backupFile: string): string {
  const backupsDir = join(dataDir, "backups");
  const source = join(backupsDir, backupFile);
  if (backupFile !== basename(backupFile) || !BACKUP_NAME.test(backupFile) || !resolve(source).startsWith(resolve(backupsDir) + sep) || !existsSync(source)) {
    throw new HarnessError("RESTORE_INVALID_BACKUP", "Select a backup file inside the store backups directory.");
  }
  const target = join(dataDir, "harness.sqlite");
  const temporary = join(dataDir, `.harness.sqlite.restore-${randomUUID()}.tmp`);
  try {
    copyFileSync(source, temporary);
    let probe: DatabaseSync | undefined;
    try {
      probe = new DatabaseSync(temporary, { readOnly: true });
      const checks = probe.prepare("PRAGMA quick_check").all() as { quick_check: string }[];
      if (checks.length !== 1 || checks[0].quick_check !== "ok") throw new Error("backup integrity check failed");
      const version = probe.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM migrations").get() as { v: unknown };
      if (typeof version.v !== "number" || !Number.isSafeInteger(version.v) || version.v < 1) throw new Error("backup is not an initialized harness store");
    } catch {
      throw new HarnessError("RESTORE_INVALID_BACKUP", "The selected backup is not a readable intact SQLite store.");
    } finally {
      try { probe?.close(); } catch { /* Preserve the restore validation error. */ }
    }
    // Restore intentionally discards the current store. Fold WAL writes into an
    // intact store before replacement; when the store is already corrupt, restore
    // must remain available as the recovery path instead of failing at that checkpoint.
    let checkpointed = false;
    if (existsSync(target)) {
      let current: DatabaseSync | undefined, intact = false;
      try {
        current = new DatabaseSync(target);
        const checks = current.prepare("PRAGMA quick_check").all() as { quick_check: string }[];
        intact = checks.length === 1 && checks[0].quick_check === "ok";
        if (intact) {
          current.exec("PRAGMA wal_checkpoint(TRUNCATE)");
          checkpointed = true;
        }
      } catch (error) {
        if (intact) {
          const message = error instanceof Error ? error.message : String(error);
          throw new HarnessError("RESTORE_FAILED", `Could not preserve the current store before restore: ${message}`, { cause: error });
        }
      } finally {
        try { current?.close(); } catch { /* Preserve the checkpoint error. */ }
      }
    }
    const recovery = randomUUID(), preserved: { original: string; aside: string }[] = [];
    let published = false;
    try {
      for (const suffix of ["-wal", "-shm"]) {
        const stray = target + suffix;
        if (!existsSync(stray)) continue;
        if (checkpointed) rmSync(stray);
        else {
          const aside = `${stray}.restore-${recovery}.tmp`;
          renameSync(stray, aside);
          preserved.push({ original: stray, aside });
        }
      }
      renameSync(temporary, target);
      published = true;
    } finally {
      if (!published) {
        for (const entry of [...preserved].reverse()) {
          if (existsSync(entry.aside) && !existsSync(entry.original)) {
            try { renameSync(entry.aside, entry.original); } catch { /* Retain the aside file for manual recovery. */ }
          }
        }
      }
    }
    for (const entry of preserved) if (existsSync(entry.aside)) try { rmSync(entry.aside); } catch { /* A retained recovery artifact does not invalidate the completed restore. */ }
  } catch (error) {
    if (existsSync(temporary)) rmSync(temporary);
    if (error instanceof HarnessError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new HarnessError("RESTORE_FAILED", `Could not restore the selected backup: ${message}`, { cause: error });
  }
  return target;
}
