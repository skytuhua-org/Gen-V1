import { constants, closeSync, existsSync, fstatSync, fsyncSync, lstatSync, openSync, readSync, renameSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { memoryTombstoneV1Schema } from '../contracts/project-memory.ts';
import { digest } from '../storage/store.ts';
import { deletionSchema, fail, stamp, type Deletion, type LedgerIdentity } from './project-memory-state.ts';

const DELETION_LEDGER_MAX_BYTES = 64 * 1024 * 1024, DELETION_LEDGER_LINE_MAX_BYTES = 2 * 1024 * 1024;

export function ledgerIdentity(path: string, fd: number): LedgerIdentity {
  const file = fstatSync(fd, { bigint: true });
  if (!file.isFile() || file.nlink !== 1n || file.size > BigInt(DELETION_LEDGER_MAX_BYTES) || (process.platform !== 'win32' && ((file.mode & 0o077n) !== 0n || (process.getuid && file.uid !== BigInt(process.getuid()))))) fail('The memory deletion ledger is unavailable.', 'MEMORY_DELETION_LEDGER');
  return { path, dev: String(file.dev), ino: String(file.ino) };
}
export function ordinaryLedger(path: string): void {
  const file = lstatSync(path);
  if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1) fail('The memory deletion ledger must be an ordinary private file.', 'MEMORY_DELETION_LEDGER');
}
export function assertDeletionFence(fencePath: string, fenceIdentity: LedgerIdentity | null): void {
  if (!fenceIdentity) return;
  let fd: number | undefined;
  try {
    ordinaryLedger(fencePath);
    fd = openSync(fencePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    if (digest(ledgerIdentity(fencePath, fd)) !== digest(fenceIdentity)) fail('The enrolled deletion ledger changed.', 'MEMORY_DELETION_LEDGER');
  } catch { fail('The enrolled memory deletion ledger needs recovery.', 'MEMORY_DELETION_LEDGER'); }
  finally { if (fd !== undefined) closeSync(fd); }
}
export function syncLedgerDirectory(path: string): void {
  if (process.platform !== 'win32') { const directory = openSync(dirname(path), constants.O_RDONLY); try { fsyncSync(directory); } finally { closeSync(directory); } }
}
export function readDeletionLedger(path: string): { entries: Deletion[]; corrupt: boolean } {
  ordinaryLedger(path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const entries: Deletion[] = [];
  try {
    ledgerIdentity(path, fd);
    const before = fstatSync(fd);
    let position = 0, pending = Buffer.alloc(0), corrupt = false;
    const parseLine = (line: Buffer) => {
      if (!line.length) return;
      if (line.length > DELETION_LEDGER_LINE_MAX_BYTES) { corrupt = true; return; }
      try { entries.push(deletionSchema.parse(JSON.parse(line.toString('utf8')))); }
      catch { corrupt = true; }
    };
    const chunk = Buffer.allocUnsafe(64 * 1024);
    while (!corrupt && position < before.size) {
      const count = readSync(fd, chunk, 0, Math.min(chunk.length, before.size - position), position);
      if (!count) break;
      position += count;
      pending = pending.length ? Buffer.concat([pending, chunk.subarray(0, count)]) : Buffer.from(chunk.subarray(0, count));
      let newline = pending.indexOf(0x0a);
      while (!corrupt && newline >= 0) {
        parseLine(pending.subarray(0, newline));
        pending = pending.subarray(newline + 1);
        newline = pending.indexOf(0x0a);
      }
      if (pending.length > DELETION_LEDGER_LINE_MAX_BYTES) corrupt = true;
    }
    if (!corrupt && position === before.size) parseLine(pending);
    const after = fstatSync(fd);
    if (corrupt || position !== before.size || after.size !== before.size || !after.isFile() || after.nlink !== 1) return { entries, corrupt: true };
    return { entries, corrupt: false };
  } finally { closeSync(fd); }
}
export function mergeDeletion(deletions: Map<string, Deletion>, entry: Deletion): void {
  const old = deletions.get(entry.tombstone.itemId);
  if (!old || old.tombstone.deletionRevision < entry.tombstone.deletionRevision) deletions.set(entry.tombstone.itemId, entry);
  else if (old.tombstone.deletionRevision === entry.tombstone.deletionRevision) deletions.set(entry.tombstone.itemId, { ...old, tombstone: memoryTombstoneV1Schema.parse({ ...old.tombstone,
    sourceExclusions: [...new Map([...old.tombstone.sourceExclusions, ...entry.tombstone.sourceExclusions].map(ref => [digest(ref), ref])).values()],
    affectedDerivedArtifacts: [...new Set([...old.tombstone.affectedDerivedArtifacts, ...entry.tombstone.affectedDerivedArtifacts])],
    purgeStatus: old.tombstone.purgeStatus === 'COMPLETE' || entry.tombstone.purgeStatus === 'COMPLETE' ? 'COMPLETE' : 'PENDING',
  }) });
}
export function quarantineDamagedDeletionMirror(deletionPath: string): void {
  const suffix = `${stamp().replace(/[:.]/g, '-')}-${randomUUID()}`;
  renameSync(deletionPath, `${deletionPath}.damaged-${suffix}`);
  syncLedgerDirectory(deletionPath);
}
export function writeDeletion(path: string, entry: Deletion, expected?: LedgerIdentity): void {
  const current = existsSync(path) ? lstatSync(path) : null;
  if (current && (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1 || current.size > DELETION_LEDGER_MAX_BYTES)) fail('The memory deletion ledger is unavailable.', 'MEMORY_DELETION_LEDGER');
  const fd = openSync(path, constants.O_WRONLY | (expected ? 0 : constants.O_CREAT) | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
  try {
    const identity = ledgerIdentity(path, fd);
    if (expected && digest(identity) !== digest(expected)) fail('The enrolled deletion ledger changed.', 'MEMORY_DELETION_LEDGER');
    const bytes = Buffer.from(JSON.stringify(entry) + '\n');
    if (fstatSync(fd).size + bytes.length > DELETION_LEDGER_MAX_BYTES) fail('The deletion ledger needs bounded maintenance before more writes.', 'MEMORY_DELETION_LEDGER');
    let offset = 0; while (offset < bytes.length) offset += writeSync(fd, bytes, offset); fsyncSync(fd);
  } finally { closeSync(fd); }
  if (!current) syncLedgerDirectory(path);
}
