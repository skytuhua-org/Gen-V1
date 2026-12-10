import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, lstat, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { HarnessError } from "../contracts/index.ts";
import { checkpointV1Schema, editReceiptV1Schema } from "../contracts/workspace-checkpoints.ts";
import type { Store } from "../storage/store.ts";
import { EDIT_JOURNAL_BLOB_MAX_BYTES } from "./edit-journal-blobs.ts";

// #3700 (audit H14a,L-WS1) — production collection of expired checkpoint and
// edit-journal blob data. Blob roots are content-addressed: a digest-named
// object is live exactly while at least one durable record references it.
// Nothing collected here is reachable user data: AVAILABLE checkpoints and
// every journal receipt keep their blobs forever; only blobs referenced
// solely by EXPIRED/MISSING checkpoints, true orphans left by crashed
// writers, and abandoned staging files are candidates.
//
// Writer-race safety uses maturity plus mark/recheck rather than deletion of
// young objects: create() publishes blobs inside its guarded scan loop and
// only inserts the checkpoint record afterwards, so an in-flight writer's
// blobs can be unreferenced for many seconds. A candidate is therefore
// collectible only when its mtime is older than the maturity bound (no
// legitimate write can still be in flight beyond it), it is unreferenced in
// both the marking pass and the recheck pass a settle window later, and its
// file identity is unchanged between the passes. Objects whose bytes do not
// hash to their own name are uncertain ownership and are skipped, never
// deleted.

/** Bounded streaming digest: reads at most maxBytes+1 bytes of the file and
 *  resolves null when the file is unreadable or exceeds the bound, so callers
 *  never buffer unbounded content before a size limit can apply. */
function hashFileBounded(path: string, maxBytes: number): Promise<string | null> {
  return new Promise((resolvePromise) => {
    const hash = createHash("sha256");
    let total = 0;
    let settled = false;
    const done = (value: string | null) => {
      if (settled) return;
      settled = true;
      stream.destroy();
      resolvePromise(value);
    };
    const stream = createReadStream(path);
    stream.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) return done(null);
      hash.update(chunk);
    });
    stream.on("error", () => done(null));
    stream.on("end", () => done(hash.digest("hex")));
  });
}

const DIGEST_NAME = /^[0-9a-f]{64}$/;
const STAGING_NAME = /^\.[0-9a-f]{64}\.[0-9a-f-]+\.tmp$/;
const TRASH_NAME = /^\.trash\.[0-9a-f-]+$/;

export const STORAGE_GC_MATURITY_MS = 24 * 60 * 60 * 1000;
export const STORAGE_GC_SETTLE_MS = 5_000;
export const STORAGE_GC_BATCH_LIMIT = 512;

export interface StorageGcRootReport {
  scanned: number;
  live: number;
  candidates: number;
  collected: number;
  stagingCollected: number;
  /** Candidates spared because their bytes no longer hash to their name. */
  skipped: number;
  failed: number;
  bytesCollected: number;
  /** Candidates still uncollected because the batch limit was reached. */
  deferred: number;
}

export interface StorageGcReport {
  dryRun: boolean;
  startedAt: string;
  checkpointBlobs: StorageGcRootReport;
  journalBlobs: StorageGcRootReport;
}

const emptyRoot = (): StorageGcRootReport => ({ scanned: 0, live: 0, candidates: 0, collected: 0, stagingCollected: 0, failed: 0, bytesCollected: 0, deferred: 0, skipped: 0 });

const storedCheckpointEvidenceSchema = checkpointV1Schema.extend({
  label: z.string(),
  provenance: z.strictObject({ kind: z.enum(["guarded_write", "restore_backup", "manual_edit", "user_savepoint", "discard_backup"]), operationId: z.string() }),
  expiresAt: z.iso.datetime().nullable(),
});
const storedReceiptEvidenceSchema = editReceiptV1Schema.extend({ journalId: z.string().min(1).max(200) });

function invalidStorageGcState(): never {
  throw new HarnessError("STORAGE_GC_DURABLE_STATE_INVALID", "Durable workspace blob ownership state is invalid.");
}

/** Union of blob digests every durable record still depends on. Checkpoint
 *  blobs count through AVAILABLE records and through MISSING records whose
 *  intact sibling blobs remain review-visible recovery data; EXPIRED
 *  checkpoints no longer retain their blobs by contract. Journal blobs count through
 *  every receipt's bounded refs and bare pre/post digests, because receipt
 *  image resolution falls back to the bare digest ref. Durable rows are
 *  schema-checked before either inference: malformed or unknown retention /
 *  receipt shapes are uncertain ownership, so the collector fails closed and
 *  never treats corruption as permission to delete. */
export function liveBlobRefs(store: Store): { checkpointRefs: Set<string>; journalRefs: Set<string> } {
  const checkpointRefs = new Set<string>();
  for (const row of store.all<unknown>("workspaceCheckpoint")) {
    const parsed = storedCheckpointEvidenceSchema.safeParse(row);
    if (!parsed.success) invalidStorageGcState();
    if (parsed.data.retention !== "AVAILABLE" && parsed.data.retention !== "MISSING") continue;
    for (const file of parsed.data.files) checkpointRefs.add(file.blobRef);
  }
  const journalRefs = new Set<string>();
  for (const row of store.all<unknown>("workspaceEditReceipt")) {
    const parsed = storedReceiptEvidenceSchema.safeParse(row);
    if (!parsed.success) invalidStorageGcState();
    for (const ref of parsed.data.boundedBlobRefs) journalRefs.add(ref.ref);
    if (parsed.data.beforeDigest) journalRefs.add(parsed.data.beforeDigest);
    if (parsed.data.afterDigest) journalRefs.add(parsed.data.afterDigest);
  }
  return { checkpointRefs, journalRefs };
}

interface Candidate {
  name: string;
  mtimeMs: number;
  size: number;
  dev: number;
  ino: number;
}

async function scanRoot(root: string, live: ReadonlySet<string>, now: number, maturityMs: number, recoverTrash: boolean): Promise<{ candidates: Candidate[]; staging: Candidate[]; liveCount: number; scanned: number }> {
  let names: string[] = [];
  try {
    names = await readdir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { candidates: [], staging: [], liveCount: 0, scanned: 0 };
    throw error;
  }
  // Crash recovery for collector custody transfers. Older collectors used a
  // random `.trash.<uuid>` name, so the digest cannot be recovered from the
  // filename; hash the bounded object instead. When those bytes are the only
  // copy of a digest a durable record still references, restore them before
  // any staging deletion decision. COPYFILE_EXCL is non-overwriting, and the
  // restored copy is hash-verified before the trash name is removed, so a
  // concurrent publication is never replaced and an interrupted recovery never
  // leaves a multi-linked blob that the production bounded reader rejects. A
  // dry run performs no recovery writes; it conservatively leaves live trash
  // outside the disposable-staging lane.
  const protectedTrash = new Set<string>();
  const restoredDigests: string[] = [];
  for (const name of names) {
    if (!TRASH_NAME.test(name)) continue;
    const trashPath = join(root, name);
    const trashDigest = await hashFileBounded(trashPath, EDIT_JOURNAL_BLOB_MAX_BYTES);
    if (!trashDigest || !live.has(trashDigest)) continue;
    if (!recoverTrash) {
      protectedTrash.add(name);
      continue;
    }
    const target = join(root, trashDigest);
    if ((await hashFileBounded(target, EDIT_JOURNAL_BLOB_MAX_BYTES)) === trashDigest) {
      // The digest path is already valid, so this trash object is redundant
      // even when young. Removing only the duplicate name cannot destroy the
      // recovery bytes and cleans up an interrupted copy/remove pair promptly.
      try {
        await rm(trashPath, { force: true });
      } catch {
        // A later mature-debris pass can retry; the live digest remains intact.
      }
      continue;
    }
    try {
      await copyFile(trashPath, target, constants.COPYFILE_EXCL);
    } catch (error) {
      const replacementDigest = (error as NodeJS.ErrnoException).code === "EEXIST" ? await hashFileBounded(target, EDIT_JOURNAL_BLOB_MAX_BYTES) : null;
      if (replacementDigest === trashDigest) {
        try {
          await rm(trashPath, { force: true });
        } catch {
          // The valid digest path is authoritative; duplicate debris can retry later.
        }
      } else protectedTrash.add(name);
      continue;
    }
    if ((await hashFileBounded(target, EDIT_JOURNAL_BLOB_MAX_BYTES)) !== trashDigest) {
      // The source changed mid-copy or the copy is incomplete. The collector
      // created this destination in the exclusive lane, so remove that copy and
      // preserve the still-uncertain trash object for the next recovery pass.
      try {
        await rm(target, { force: true });
      } catch {
        // Both copies are retained whenever removal is denied.
      }
      protectedTrash.add(name);
      continue;
    }
    try {
      await rm(trashPath, { force: true });
    } catch {
      // The digest path is already restored; leftover duplicate trash is
      // redundant and is removed promptly on a later scan.
    }
    restoredDigests.push(trashDigest);
  }
  for (const digest of restoredDigests) if (!names.includes(digest)) names.push(digest);

  const candidates: Candidate[] = [];
  const staging: Candidate[] = [];
  let liveCount = 0;
  let scanned = 0;
  for (const name of names) {
    if (protectedTrash.has(name)) {
      scanned += 1;
      continue;
    }
    const isBlob = DIGEST_NAME.test(name);
    const isStaging = STAGING_NAME.test(name) || TRASH_NAME.test(name);
    if (!isBlob && !isStaging) continue;
    scanned += 1;
    let info;
    try {
      info = await lstat(join(root, name));
    } catch {
      continue;
    }
    if (!info.isFile() || info.isSymbolicLink()) continue;
    const entry: Candidate = { name, mtimeMs: info.mtimeMs, size: info.size, dev: info.dev, ino: info.ino };
    if (isStaging) {
      // Staging objects are never referenced; only maturity separates a
      // crashed writer's debris from a slow live write.
      if (info.mtimeMs <= now - maturityMs) staging.push(entry);
      continue;
    }
    if (live.has(name)) {
      liveCount += 1;
      continue;
    }
    if (info.mtimeMs <= now - maturityMs) candidates.push(entry);
  }
  return { candidates, staging, liveCount, scanned };
}

/** Delete one maturated candidate after rechecking it is still unreferenced
 *  and unchanged. Returns 'collected' | 'deferred' | 'skipped' | 'failed'. */
async function collectOne(root: string, candidate: Candidate, live: ReadonlySet<string>, dryRun: boolean, staging = false): Promise<"collected" | "deferred" | "skipped" | "failed"> {
  if (live.has(candidate.name)) return "deferred";
  const target = join(root, candidate.name);
  let info;
  try {
    info = await lstat(target);
  } catch {
    return "deferred"; // Already gone — nothing to do, nothing to report as failure.
  }
  // File identity, not just metadata: a same-size replacement preserving
  // mtime must not pass the recheck, so the inode/file id captured in the
  // marking pass has to match exactly.
  if (!info.isFile() || info.isSymbolicLink() || info.mtimeMs !== candidate.mtimeMs || info.size !== candidate.size || info.dev !== candidate.dev || info.ino !== candidate.ino) return "deferred";
  // Ownership proof: a digest-named object is collectible only when its bytes
  // still hash to its own name. Torn or tampered content is uncertain
  // ownership and is skipped, never deleted. Reads stay inside the journal
  // blob bound; oversized content is likewise uncertain ownership. The digest
  // stream caps at the bound plus one byte rather than buffering the whole
  // file, so an arbitrarily large object cannot spike memory or IO before the
  // limit applies.
  if (!staging) {
    const digest = await hashFileBounded(target, EDIT_JOURNAL_BLOB_MAX_BYTES);
    if (!digest || digest !== candidate.name) return "skipped";
  }
  if (dryRun) return "collected";
  // Custody transfer, never a bare delete-by-path: the candidate is first
  // renamed into a collector-owned trash name inside the same root. That
  // rename is atomic, so whatever object the collector holds afterwards is
  // exclusively its own. A concurrent writer publishing or re-publishing the
  // same digest either lands before the transfer — the trash object then
  // fails the scan-identity comparison and is restored to the digest name —
  // or after it, in which case the writer's atomic publication recreates the
  // digest path untouched. No interleaving can destroy bytes a writer has
  // already published, because the writer always installs a new inode and
  // the collector only destroys the exact inode it scanned.
  const trash = join(root, `.trash.${randomUUID()}`);
  try {
    await rename(target, trash);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "deferred";
    return "failed";
  }
  let held;
  try {
    held = await lstat(trash);
  } catch {
    return "failed";
  }
  if (held.dev !== candidate.dev || held.ino !== candidate.ino || held.mtimeMs !== candidate.mtimeMs || held.size !== candidate.size) {
    // A writer replaced the object between the recheck and the transfer:
    // the trash holds the writer's publication, not the scanned orphan.
    // Restore it to the digest name when the path is still free; when the
    // writer (or a same-content sibling) has already republished, the
    // content-addressed duplicate is redundant and can be dropped.
    try {
      await lstat(target);
      await rm(trash, { force: true });
    } catch {
      try {
        await rename(trash, target);
      } catch {
        await rm(trash, { force: true });
        return "failed";
      }
    }
    return "deferred";
  }
  try {
    await rm(trash);
    return "collected";
  } catch {
    return "failed";
  }
}

export interface StorageGcOptions {
  /** Report only; delete nothing. */
  dryRun?: boolean;
  /** Maximum deletions across both roots per run; the rest is deferred. */
  batchLimit?: number;
  /** Minimum age of an unreferenced object before it may be collected. */
  maturityMs?: number;
  /** Mark/recheck separation. Pass 0 in tests to skip the settle wait. */
  settleMs?: number;
  now?: number;
}

/** One bounded collection pass over both blob roots. The two passes are
 *  separated by the settle window: anything a slow writer publishes in
 *  between becomes referenced again and is spared by the recheck. */
export async function collectStorageGarbage(store: Store, options: StorageGcOptions = {}): Promise<StorageGcReport> {
  const dryRun = options.dryRun ?? false;
  const batchLimit = options.batchLimit ?? STORAGE_GC_BATCH_LIMIT;
  const maturityMs = options.maturityMs ?? STORAGE_GC_MATURITY_MS;
  const settleMs = options.settleMs ?? STORAGE_GC_SETTLE_MS;
  const now = options.now ?? Date.now();
  const report: StorageGcReport = { dryRun, startedAt: new Date(now).toISOString(), checkpointBlobs: emptyRoot(), journalBlobs: emptyRoot() };
  const roots = [
    { root: join(store.dataDir, "checkpoint-store", "blobs"), key: "checkpointBlobs" as const, refs: "checkpointRefs" as const },
    { root: join(store.dataDir, "journal-blobs"), key: "journalBlobs" as const, refs: "journalRefs" as const },
  ];
  const firstRefs = liveBlobRefs(store);
  const scans = [];
  for (const entry of roots) {
    const scan = await scanRoot(entry.root, firstRefs[entry.refs], now, maturityMs, !dryRun);
    scans.push({ ...entry, scan });
    report[entry.key].scanned = scan.scanned;
    report[entry.key].live = scan.liveCount;
    report[entry.key].candidates = scan.candidates.length;
  }
  const totalWork = scans.reduce((sum, item) => sum + item.scan.candidates.length + item.scan.staging.length, 0);
  if (!totalWork) return report;
  if (settleMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, settleMs));
  // Recheck pass: references are recomputed after the settle window, so a
  // writer that was mid-publication during the marking pass is now visible.
  const secondRefs = liveBlobRefs(store);
  let deletions = 0;
  for (const item of scans) {
    const live = secondRefs[item.refs];
    const out = report[item.key];
    const work: { entry: Candidate; staging: boolean }[] = [...item.scan.candidates.map((entry) => ({ entry, staging: false })), ...item.scan.staging.map((entry) => ({ entry, staging: true }))];
    for (const { entry, staging } of work) {
      if (deletions >= batchLimit) {
        out.deferred += 1;
        continue;
      }
      const result = await collectOne(item.root, entry, staging ? new Set() : live, dryRun, staging);
      if (result === "collected") {
        deletions += 1;
        if (staging) out.stagingCollected += 1;
        else out.collected += 1;
        out.bytesCollected += entry.size;
      } else if (result === "failed") {
        deletions += 1; // A failed deletion still consumes batch budget: retry storms must not loop.
        out.failed += 1;
      } else if (result === "skipped") {
        out.skipped += 1;
      }
    }
  }
  return report;
}
