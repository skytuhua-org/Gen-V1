import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { HarnessError } from "../contracts/index.ts";
import { readBoundFile, replaceOwnedFile, withPathGuard } from "../core/file-access.ts";
import { CHECKPOINT_V1_LIMITS } from "../contracts/workspace-checkpoints.ts";
import { sha256hex } from "./edit-journal.ts";

/** Persist one directory's entries before reporting a file write complete. */
async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

/** Persist a newly created file entry and any newly created parent chain. */
export async function syncDirectoryAndAncestors(directory: string, boundary: string): Promise<void> {
  // Node exposes no portable directory flush on Windows; POSIX directory fsync
  // is supported and required here before a durable success receipt is recorded.
  if (process.platform === "win32") return;
  const root = resolve(boundary);
  let current = resolve(directory);
  if (current !== root && !(root === sep ? current.startsWith(sep) : current.startsWith(root + sep))) {
    await syncDirectory(current);
    return;
  }
  for (;;) {
    await syncDirectory(current);
    if (current === root) return;
    current = dirname(current);
  }
}


/** Content-addressed checkpoint blob custody. Blobs are untrusted until their
 * bytes hash back to the immutable ref name; publication is staged, verified,
 * atomically owned, and directory-synced before a ref may be used. */
export class CheckpointBlobStore {
  private readonly blobRoot: string;

  constructor(private readonly dataDir: string) {
    this.blobRoot = join(dataDir, "checkpoint-store", "blobs");
  }

  async write(data: Buffer, signal: AbortSignal, alreadyReferenced?: (ref: string) => Promise<boolean>): Promise<string> {
    const ref = sha256hex(data);
    const target = join(this.blobRoot, ref);
    await mkdir(this.blobRoot, { recursive: true });
    let previousHash: string | undefined;
    let preIdentity: { dev: bigint; ino: bigint } | undefined;
    try {
      const pre = await lstat(target, { bigint: true });
      preIdentity = { dev: pre.dev, ino: pre.ino };
      const guard = [{ path: this.blobRoot, leaf: false }, { path: target, leaf: true, readOnly: true }];
      previousHash = await withPathGuard(guard, signal, async () => {
        const digest = sha256hex(await readBoundFile(target, CHECKPOINT_V1_LIMITS.fileBytes + 1));
        return digest;
      });
      // Never reuse the verified object in place, however young: an existing
      // digest-named blob carries exactly the scanned identity a collection
      // pass may already be acting on, and no maturity reading, refresh, or
      // re-validation can prove custody because the collector's decision is
      // not causally ordered with the writer's. Republish the same verified
      // bytes as a fresh inode through the atomic replacement below instead —
      // the collector's custody transfer only destroys the exact inode it
      // scanned, so every interleaving either spares this write's inode or
      // restores it, and a same-content write never depends on the survival
      // of an object the writer does not own. This is the same protocol the
      // edit journal blob writer uses.
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    // Sharing-violation windows on the digest object (a collector's ownership
    // hash-read, an indexer, a concurrent reader's pin) are short-lived: retry
    // the full stage-and-publish a bounded number of times before failing
    // honestly. Every attempt stages fresh bytes and re-runs the accept proofs,
    // so a winner landing mid-retry converges on the very next failure.
    const maxAttempts = 4;
    await withPathGuard(
      // Release the read pin before publication. The replacement primitive
      // rechecks the old digest and the staged object's identity and bytes.
      [{ path: this.blobRoot, leaf: false, allowChildWrites: true }],
      signal,
      async () => {
        for (let attempt = 0; ; attempt++) {
          const staging = join(this.blobRoot, `.${ref}.${randomUUID()}.tmp`);
          try {
            const file = await open(staging, "wx", 0o600);
            let identity: { dev: bigint; ino: bigint };
            try {
              await file.writeFile(data);
              await file.sync();
              const info = await file.stat({ bigint: true });
              identity = { dev: info.dev, ino: info.ino };
            } finally {
              await file.close();
            }
            // Publish only a fully verified blob: a torn or tampered write can
            // never sit at the digest name, and the atomic rename heals a stale
            // partial file left by an older non-atomic writer.
            const check = await readBoundFile(staging, CHECKPOINT_V1_LIMITS.fileBytes + 1);
            if (sha256hex(check) !== ref) throw new HarnessError("CAPABILITY_DENIED", "Checkpoint blob verification failed.");
            try {
              await replaceOwnedFile(staging, target, identity, ref, signal, previousHash);
              return;
            } catch (error) {
              if ((error as { code?: string }).code === "CANCELLED") throw error;
              // Two publishers of the same content-addressed object may race:
              // the winner installs the digest name while the loser's native
              // rename fails. That is a successful idempotent publication only
              // when the visible target now hashes to the same immutable bytes
              // AND the visible object provably is not the pre-existing scanned
              // inode this write does not own. Content match alone is not proof:
              // a transient failure (sharing violation, indexer lock) leaves the
              // scanned inode in place, and accepting it would hand the
              // collector's exact-inode sweep custody of this write's bytes.
              const published = await readBoundFile(target, CHECKPOINT_V1_LIMITS.fileBytes + 1).catch(() => null);
              if (published && sha256hex(published) === ref) {
                if (!preIdentity) return;
                const visible = await lstat(target, { bigint: true }).catch(() => null);
                // A winner (or this write's own despite-the-error replacement)
                // always installs a fresh inode; the scanned pre-existing inode
                // never proves publication.
                if (visible && (visible.dev !== preIdentity.dev || visible.ino !== preIdentity.ino)) return;
                // The scanned-inode rejection has one exact exception: a digest
                // already referenced independently of this write is a redundant
                // no-op publication - the object's exposure to any in-flight
                // scan predates and is never created by this accept, and this
                // write's own reference commits only after write() returns.
                if (visible && alreadyReferenced && await alreadyReferenced(ref).catch(() => false)) return;
                // Otherwise the transient no-winner case: this write's bytes
                // never landed. Fall through to the bounded retry below.
              } else if (published) {
                // Content mismatch at the digest name is foreign-state evidence
                // no retry can heal: content addressing means only corruption or
                // a visibility anomaly explains it. Fail honestly, never loop.
                throw error;
              }
              // An absent target means the rename truly never landed; a same-
              // inode accept rejection means the same. Both are transient no-
              // winner outcomes: retry the full stage-and-publish while attempts
              // remain. The sharing-violation windows involved close in
              // milliseconds. After the bound the failure stands honestly.
              if (attempt + 1 >= maxAttempts) throw error;
              await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
            }
          } finally {
            await rm(staging, { force: true });
          }
        }
      },
    );
    await syncDirectoryAndAncestors(this.blobRoot, this.dataDir);
    return ref;
  }

  async read(ref: string, signal: AbortSignal): Promise<Buffer | null> {
    const target = join(this.blobRoot, ref);
    try {
      const info = await lstat(target);
      if (!info.isFile() || info.isSymbolicLink()) return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    try {
      return await withPathGuard([{ path: this.blobRoot, leaf: false }, { path: target, leaf: true, readOnly: true }], signal, async () => {
        const bytes = await readBoundFile(target, CHECKPOINT_V1_LIMITS.fileBytes + 1);
        // Stored bytes are untrusted until they hash back to their own name:
        // a torn or tampered blob reports as missing, never as content.
        if (sha256hex(bytes) !== ref) return null;
        return bytes;
      });
    } catch (error) {
      // Native custody can fail before the callback, for example on hardlinks.
      if (error instanceof HarnessError && error.code === "CAPABILITY_DENIED") return null;
      throw error;
    }
  }

  /** Remove blobs no checkpoint or receipt still references. */
  async collectGarbage(referenced: ReadonlySet<string>): Promise<{ removed: number }> {
    let removed = 0;
    try {
      for (const name of await readdir(this.blobRoot)) {
        const staged = /^\.[a-f0-9]{64}\..+\.tmp$/.test(name);
        const unreferenced = /^[a-f0-9]{64}$/.test(name) && !referenced.has(name);
        if (!staged && !unreferenced) continue;
        // A fresh staging file may belong to a write still in flight; only
        // abandon-and-sweep files left behind by a dead writer.
        if (staged) {
          const stats = await lstat(join(this.blobRoot, name)).catch(() => null);
          if (!stats || Date.now() - stats.mtimeMs < 60_000) continue;
        }
        await rm(join(this.blobRoot, name), { force: true });
        removed++;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return { removed };
  }
}
