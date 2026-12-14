import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { HarnessError } from "../contracts/index.ts";
import { sha256Hex } from "../core/hash.ts";

const sha256hex = sha256Hex;

export const EDIT_JOURNAL_BLOB_MAX_BYTES = 8 * 1024 * 1024;
function readFileSyncBounded(path: string, maxBytes: number): Buffer {
  const fd = openSync(path, "r");
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > maxBytes) throw new HarnessError("RESOURCE_LIMIT", "Journal blob exceeds its byte limit");
    const bytes = Buffer.alloc(Math.min(info.size + 1, maxBytes + 1));
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, length);
      if (!count) break;
      length += count;
    }
    if (length !== info.size || fstatSync(fd).size !== info.size) throw new HarnessError("RESOURCE_LIMIT", "Journal blob changed during read");
    return bytes.subarray(0, length);
  } finally { closeSync(fd); }
}

function throwCorruptJournalBlob(ref: string): never {
  throw new HarnessError("EDIT_JOURNAL_BLOB_CORRUPT", `Journal blob ${ref} is corrupt or tampered; restore a valid copy or remove that digest object before retrying.`, { ref });
}

function existingBlobState(target: string, data: Buffer): "absent" | "valid" | "corrupt" {
  try {
    if (!lstatSync(target).isFile()) return "corrupt";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    return "corrupt";
  }
  try {
    return readFileSyncBounded(target, EDIT_JOURNAL_BLOB_MAX_BYTES).equals(data) ? "valid" : "corrupt";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    return "corrupt";
  }
}

/** Persist bounded pre/post image bytes under content-addressed custody.
 *  Receipts reference them through boundedBlobRefs; a digest-equal ref is
 *  idempotent. A corrupt digest object is integrity evidence, never an object
 *  this write may silently replace. A merely valid object must NOT be reused
 *  in place, however: once a collector exists, the digest path carries exactly
 *  the scanned identity a collection pass may already be acting on, and no
 *  re-validation can prove custody because the collector's decision is not
 *  causally ordered with this write. Republish the same verified bytes as a
 *  fresh inode through the atomic replacement below — every interleaving
 *  either spares this write's inode or restores it. A no-replace hardlink
 *  publish cannot express republishing at all: it fails against the existing
 *  digest path and forces exactly the in-place reuse this protocol forbids. */
export function writeEditJournalBlob(blobRoot: string, data: Buffer, alreadyReferenced?: (ref: string) => boolean): string {
  if (data.length > EDIT_JOURNAL_BLOB_MAX_BYTES) throw new HarnessError("RESOURCE_LIMIT", "Journal blob exceeds its byte limit");
  const ref = sha256hex(data);
  mkdirSync(blobRoot, { recursive: true });
  const target = join(blobRoot, ref);
  if (existingBlobState(target, data) === "corrupt") throwCorruptJournalBlob(ref);
  // Capture the pre-existing object's inode identity before publishing: the
  // failure accept path below may treat the replacement as won only when the
  // visible object is a fresh inode, never this same scanned object.
  let preIdentity: { dev: bigint; ino: bigint } | null = null;
  try {
    const pre = lstatSync(target, { bigint: true });
    preIdentity = { dev: pre.dev, ino: pre.ino };
  } catch { /* Absent is fine: any visible object afterwards is a fresh install. */ }
  // Sharing-violation windows on the digest object are short-lived: retry the
  // full stage-and-publish a bounded number of times before failing honestly.
  // Every attempt stages fresh bytes and re-runs the accept proofs, so a winner
  // landing mid-retry converges on the very next failure.
  const maxAttempts = 4;
  for (let attempt = 0; ; attempt++) {
    const temporary = join(blobRoot, `.${ref}.${randomUUID()}.tmp`);
    let file: number | undefined;
    try {
      file = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      let offset = 0;
      while (offset < data.length) {
        const count = writeSync(file, data, offset, data.length - offset);
        if (!count) throw new HarnessError("EDIT_JOURNAL_BLOB_WRITE_FAILED", "Journal blob write stopped before completion.");
        offset += count;
      }
      fsyncSync(file);
      const written = fstatSync(file);
      if (!written.isFile() || written.size !== data.length) throw new HarnessError("EDIT_JOURNAL_BLOB_WRITE_FAILED", "Journal blob changed during write.");
      closeSync(file);
      file = undefined;
      if (!readFileSyncBounded(temporary, EDIT_JOURNAL_BLOB_MAX_BYTES).equals(data)) throw new HarnessError("EDIT_JOURNAL_BLOB_WRITE_FAILED", "Journal blob verification failed before publication.");
      try {
        renameSync(temporary, target);
        return ref;
      } catch (publishError) {
        // A same-content concurrent publisher may win the replacement: this
        // write is idempotent exactly when the visible object is the verified
        // immutable bytes it set out to publish AND provably is not the pre-
        // existing scanned inode this write does not own.
        let accepted = false;
        let mismatch = false;
        try {
          if (readFileSyncBounded(target, EDIT_JOURNAL_BLOB_MAX_BYTES).equals(data)) {
            if (!preIdentity) accepted = true;
            else {
              const now = lstatSync(target, { bigint: true });
              // A winner (or this write's own despite-the-error rename) always
              // installs a fresh inode; the scanned pre-existing inode never
              // proves publication.
              if (now.dev !== preIdentity.dev || now.ino !== preIdentity.ino) accepted = true;
              // Same scanned inode: accept only when the digest is already
              // referenced independently of this write, which makes it a
              // redundant no-op whose object exposure predates this accept.
              else if (alreadyReferenced?.(ref)) accepted = true;
            }
          } else {
            // Content mismatch at the digest name is foreign-state evidence no
            // retry can heal - fail honestly, never loop.
            mismatch = true;
          }
        } catch { /* An unreadable or absent object is the transient no-winner outcome: retry below. */ }
        if (accepted) return ref;
        if (mismatch) throw publishError;
        if (attempt + 1 >= maxAttempts) throw publishError;
        // Bounded synchronous backoff: the windows involved (a collector's
        // ownership hash-read, an indexer lock) close in milliseconds, and this
        // writer is already fully synchronous.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
      }
    } finally {
      if (file !== undefined) closeSync(file);
      try { unlinkSync(temporary); } catch { /* An abandoned temp never shadows the digest object. */ }
    }
  }
}

/** Fetch a stored blob by ref (its sha256), verifying content on read. */
export function readEditJournalBlob(blobRoot: string, ref: string): Buffer | null {
  try {
    const bytes = readFileSyncBounded(join(blobRoot, ref), EDIT_JOURNAL_BLOB_MAX_BYTES);
    return sha256hex(bytes) === ref ? bytes : null;
  } catch {
    return null;
  }
}
