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

async function readOpenBlob(file: Awaited<ReturnType<typeof open>>): Promise<Buffer> {
  const info = await file.stat();
  if (!info.isFile() || info.nlink !== 1) throw new HarnessError("CAPABILITY_DENIED", "Checkpoint blob custody verification failed.");
  if (info.size > CHECKPOINT_V1_LIMITS.fileBytes) throw new HarnessError("RESOURCE_LIMIT", "Resource exceeds its byte limit");
  const bytes = Buffer.alloc(info.size + 1);
  let length = 0;
  while (length < bytes.length) {
    const part = await file.read(bytes, length, bytes.length - length, length);
    if (!part.bytesRead) break;
    length += part.bytesRead;
  }
  const after = await file.stat();
  if (length !== info.size || after.size !== info.size || after.nlink !== 1) {
    throw new HarnessError("REVISION_CHANGED", "Checkpoint blob changed during durability verification.");
  }
  return bytes.subarray(0, length);
}

/** Content-addressed checkpoint blob custody. Blobs are untrusted until their
 * bytes hash back to the immutable ref name; publication is staged, verified,
 * atomically owned, and directory-synced before a ref may be used. */
export class CheckpointBlobStore {
  private readonly blobRoot: string;

  constructor(private readonly dataDir: string) {
    this.blobRoot = join(dataDir, "checkpoint-store", "blobs");
  }

  async write(data: Buffer, signal: AbortSignal): Promise<string> {
    const ref = sha256hex(data);
    const target = join(this.blobRoot, ref);
    await mkdir(this.blobRoot, { recursive: true });
    let previousHash: string | undefined;
    try {
      await lstat(target);
      const guard = [{ path: this.blobRoot, leaf: false }, { path: target, leaf: true, readOnly: true }];
      previousHash = await withPathGuard(guard, signal, async () => {
        const digest = sha256hex(await readBoundFile(target, CHECKPOINT_V1_LIMITS.fileBytes + 1));
        if (digest === ref && process.platform !== "win32") {
          // POSIX fsync does not need write capability, so custody never drops there.
          const file = await open(target, "r");
          try { await file.sync(); } finally { await file.close(); }
        }
        return digest;
      });
      if (previousHash === ref && process.platform !== "win32") {
        await syncDirectoryAndAncestors(this.blobRoot, this.dataDir);
        return ref;
      }
      if (previousHash === ref) {
        // Windows fsync needs write capability, which a read-only pin denies even
        // to this same process. Release only our pin, verify and fsync the opened
        // object without mutating it, then pin/revalidate the pathname before reuse.
        // If another reader still pins the blob, the open fails closed instead of
        // weakening that reader's custody or claiming durability prematurely.
        let file: Awaited<ReturnType<typeof open>>;
        try {
          file = await open(target, "r+");
        } catch (error) {
          if (["EBUSY", "EPERM", "EROFS", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) {
            throw new HarnessError("CAPABILITY_DENIED", "Checkpoint blob is pinned by another reader; retry after the reader releases it.");
          }
          throw error;
        }
        let identity: { dev: bigint; ino: bigint };
        try {
          const before = await readOpenBlob(file);
          if (sha256hex(before) !== ref) throw new HarnessError("REVISION_CHANGED", "Checkpoint blob changed before durability verification.");
          const stat = await file.stat({ bigint: true });
          identity = { dev: stat.dev, ino: stat.ino };
          await file.sync();
          const after = await readOpenBlob(file);
          if (sha256hex(after) !== ref) throw new HarnessError("REVISION_CHANGED", "Checkpoint blob changed during durability verification.");
        } finally {
          await file.close();
        }
        previousHash = await withPathGuard(guard, signal, async () => {
          const digest = sha256hex(await readBoundFile(target, CHECKPOINT_V1_LIMITS.fileBytes + 1));
          const stat = await lstat(target, { bigint: true });
          if (digest !== ref || stat.dev !== identity.dev || stat.ino !== identity.ino) {
            throw new HarnessError("REVISION_CHANGED", "Checkpoint blob changed after durability verification.");
          }
          return digest;
        });
        await syncDirectoryAndAncestors(this.blobRoot, this.dataDir);
        return ref;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const staging = join(this.blobRoot, `.${ref}.${randomUUID()}.tmp`);
    await withPathGuard(
      // Release the read pin before publication. The replacement primitive
      // rechecks the old digest and the staged object's identity and bytes.
      [{ path: this.blobRoot, leaf: false, allowChildWrites: true }],
      signal,
      async () => {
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
          } catch (error) {
            // Two publishers of the same content-addressed object may race:
            // the winner installs the digest name while the loser's native
            // rename fails (EPERM/EEXIST on Windows). That is a successful
            // idempotent publication only when the visible target now hashes
            // to the same immutable bytes; every other outcome stays a failure.
            const published = await readBoundFile(target, CHECKPOINT_V1_LIMITS.fileBytes + 1).catch(() => null);
            if (!published || sha256hex(published) !== ref) throw error;
          }
        } finally {
          await rm(staging, { force: true });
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
