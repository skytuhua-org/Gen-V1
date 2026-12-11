import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, type BigIntStats } from 'node:fs';
import { lstat, open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { HarnessError } from '../contracts/index.ts';
import { digest } from '../storage/store.ts';
import { canonical, inside } from './security.ts';

const MAX_DIGEST_FILE_BYTES = 64 * 1024 * 1024;
// Shared host limits, including synchronous completion reads inside Store.
const MAX_DIGEST_TOTAL_BYTES = 128 * 1024 * 1024;
const DIGEST_CHUNK_BYTES = 64 * 1024;
const DIGEST_OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
const MAX_DIGEST_FILES = 2048;

/** Digest capture over source/config/lockfile inputs a recipe declares. A
 * changed file during a check makes the observation stale for current code
 * even when the process exited 0; a bare HEAD SHA is never sufficient for a
 * dirty worktree. */
export async function sourceDigest(root: string, files: readonly string[]): Promise<string> {
  return digestSourceFiles(await canonical(root), files);
}

export interface DigestInputVersion {
  declaredPath: string;
  canonicalPath: string;
  info: BigIntStats;
}

export const digestInputChanged = () => new HarnessError('BLOCKED_SOURCE_DRIFT', 'A verification digest input changed during the read.');

export function assertSameDigestInput(before: BigIntStats, after: BigIntStats): void {
  const fields = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'birthtimeNs', 'nlink'] as const;
  if (!after.isFile() || fields.some(field => before[field] !== after[field])) throw digestInputChanged();
}

export async function digestSourceFiles(base: string, files: readonly string[], signal?: AbortSignal, versions?: DigestInputVersion[]): Promise<string> {
  signal?.throwIfAborted();
  if (files.length > MAX_DIGEST_FILES) throw new HarnessError('RESOURCE_LIMIT', 'Digest input exceeds the file limit');
  const items: { path: string; sha256: string }[] = [];
  let totalBytes = 0;
  const chunk = Buffer.allocUnsafe(DIGEST_CHUNK_BYTES);
  for (const relative of files.slice().sort()) {
    const declaredPath = join(base, ...relative.split('/'));
    const candidate = await canonical(declaredPath);
    signal?.throwIfAborted();
    if (!inside(base, candidate)) throw new HarnessError('CAPABILITY_DENIED', 'A digest input leaves the workspace root');
    const pathInfo = versions ? await lstat(candidate, { bigint: true }) : await stat(candidate, { bigint: true });
    signal?.throwIfAborted();
    if (!pathInfo.isFile()) throw new HarnessError('INVALID_RESOURCE', 'Digest inputs must be regular files');
    assertDigestSize(pathInfo.size, totalBytes);
    const file = await open(candidate, DIGEST_OPEN_FLAGS);
    try {
      signal?.throwIfAborted();
      const info = await file.stat({ bigint: true });
      signal?.throwIfAborted();
      if (!info.isFile()) throw new HarnessError('INVALID_RESOURCE', 'Digest inputs must be regular files');
      assertDigestSize(info.size, totalBytes);
      if (versions) assertSameDigestInput(pathInfo, info);
      const hash = createHash('sha256');
      let bytes = 0;
      for (;;) {
        const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
        signal?.throwIfAborted();
        if (bytesRead === 0) break;
        bytes += bytesRead;
        totalBytes += bytesRead;
        assertDigestRead(bytes, totalBytes);
        hash.update(chunk.subarray(0, bytesRead));
      }
      if (versions) {
        const after = await file.stat({ bigint: true });
        signal?.throwIfAborted();
        assertSameDigestInput(info, after);
        if (BigInt(bytes) !== after.size) throw digestInputChanged();
        versions.push({declaredPath, canonicalPath: candidate, info: after});
      }
      items.push({ path: relative, sha256: hash.digest('hex') });
    } finally { await file.close(); }
    signal?.throwIfAborted();
  }
  return digest(items);
}

/** Synchronous variant for contexts that may not await (completion projection
 * inside Store callbacks). Same hashing semantics and the same bounds. */
export function sourceDigestSync(root: string, files: readonly string[]): string {
  if (files.length > MAX_DIGEST_FILES) throw new HarnessError('RESOURCE_LIMIT', 'Digest input exceeds the file limit');
  const base = canonicalSync(root);
  const items: { path: string; sha256: string }[] = [];
  let totalBytes = 0;
  const chunk = Buffer.allocUnsafe(DIGEST_CHUNK_BYTES);
  for (const relative of files.slice().sort()) {
    const candidate = canonicalSync(join(base, ...relative.split('/')));
    if (!inside(base, candidate)) throw new HarnessError('CAPABILITY_DENIED', 'A digest input leaves the workspace root');
    const fd = openSync(candidate, DIGEST_OPEN_FLAGS);
    try {
      const info = fstatSync(fd, { bigint: true });
      if (!info.isFile()) throw new HarnessError('INVALID_RESOURCE', 'Digest inputs must be regular files');
      assertDigestSize(info.size, totalBytes);
      const hash = createHash('sha256');
      let bytes = 0, count: number;
      while ((count = readSync(fd, chunk, 0, chunk.length, null)) !== 0) {
        bytes += count; totalBytes += count;
        assertDigestRead(bytes, totalBytes);
        hash.update(chunk.subarray(0, count));
      }
      items.push({ path: relative, sha256: hash.digest('hex') });
    } finally { closeSync(fd); }
  }
  return digest(items);
}

function assertDigestSize(bytes: bigint, priorBytes: number): void {
  if (bytes > BigInt(MAX_DIGEST_FILE_BYTES)) throw new HarnessError('RESOURCE_LIMIT', 'Digest input exceeds the per-file size limit');
  if (bytes > BigInt(MAX_DIGEST_TOTAL_BYTES - priorBytes)) throw new HarnessError('RESOURCE_LIMIT', 'Digest inputs exceed the combined size limit');
}

function assertDigestRead(fileBytes: number, totalBytes: number): void {
  if (fileBytes > MAX_DIGEST_FILE_BYTES) throw new HarnessError('RESOURCE_LIMIT', 'Digest input exceeds the per-file size limit');
  if (totalBytes > MAX_DIGEST_TOTAL_BYTES) throw new HarnessError('RESOURCE_LIMIT', 'Digest inputs exceed the combined size limit');
}

export function canonicalSync(path: string): string {
  // Resolves symlinks/junctions to the real path; inside() still guards the root boundary.
  return realpathSync.native(path);
}
