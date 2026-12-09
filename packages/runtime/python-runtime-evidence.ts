import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, opendir, readlink, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { sha256Hex as sha256 } from '../core/hash.ts';
import { HarnessError } from '../contracts/index.ts';
import { Sha256Hex } from '../contracts/hashing.ts';

/** Includes the working-directory root at depth zero. Each directory is read
 * incrementally in batches of at most 32 entries; no guest-sized array is
 * allocated. Exceeding either bound invalidates the kernel before dispatch. */
export const PYTHON_PREFLIGHT_DIRECTORY_LIMITS = Object.freeze({ maxEntries: 4096, maxDepth: 32 });
export const WORKER_PATH = fileURLToPath(new URL('./python-program-worker.py', import.meta.url));
export const CONFINEMENT_PATH = fileURLToPath(new URL('./python-confinement.py', import.meta.url));
export const SUPERVISOR_PATH = fileURLToPath(new URL('./python-program-supervisor.py', import.meta.url));
const hashSchema = Sha256Hex;
const pathSchema = z.string().min(1).max(4096).refine(value => isAbsolute(value) && !value.includes('\0'));
const pinnedFileSchema = z.strictObject({ path: pathSchema, sha256: hashSchema });
export const configurationSchema = z.strictObject({
  version: z.literal(1), backendId: z.string().min(1).max(100),
  bwrap: pinnedFileSchema, interpreter: pinnedFileSchema, stdlib: pinnedFileSchema,
  libraries: z.array(z.strictObject({ path: pathSchema, mountPath: pathSchema, sha256: hashSchema })).min(1).max(32),
  workerSha256: hashSchema, confinementSha256: hashSchema, supervisorSha256: hashSchema,
});
export type PythonRuntimeConfiguration = z.infer<typeof configurationSchema>;
export interface PythonRuntimeInspection {
  backendId: string; bwrapPath: string; interpreterPath: string; stdlibPath: string;
  libraries: readonly { path: string; mountPath: string }[];
}

export const failure = (code: string, message: string) => new HarnessError(code, message);

export type Checkpoint = () => void;
export const noCheckpoint: Checkpoint = () => {};
export async function checked<T>(operation: () => Promise<T>, checkpoint: Checkpoint): Promise<T> {
  checkpoint(); const value = await operation(); checkpoint(); return value;
}

/** Approved retained-data policy for the private Python working directory.
 * Each total has its own inclusive 64 MiB ceiling; the two metrics are never
 * added together. This bounds the ACCEPTED RETAINED STATE observed at cell
 * boundaries (before launch/dispatch and after the supervisor's stopped-state
 * proof). It is not a hard filesystem quota: while a cell runs, transient disk
 * use is bounded only by the per-file limit and the backing filesystem. */
export const PYTHON_RETAINED_DATA_LIMITS = Object.freeze({ maxLogicalBytes: 67_108_864n, maxAllocatedBytes: 67_108_864n });

/** Accounting from one structural walk of the private directory. */
export interface PythonPrivateDirectoryAccounting {
  /** Inspected entries including the root at depth zero. */
  readonly entries: number;
  readonly maxDepth: number;
  readonly regularFiles: number;
  /** Sum of st_size (logical file length) over regular files. */
  readonly logicalBytes: bigint;
  /** Sum of st_blocks * 512 over every inspected entry, directories included. */
  readonly allocatedBytes: bigint;
}

/** The fail-closed structural walk used before each cell and after each
 * stopped cell: at most PYTHON_PREFLIGHT_DIRECTORY_LIMITS entries/depth,
 * streaming opendir batches of 32, no symbolic links, multiply linked files or
 * special files, and each retained-data total at most its own ceiling. Missing
 * or invalid size/block metadata refuses rather than counting as zero. The
 * checkpoint runs around every filesystem await, so cancellation or the cell
 * deadline stops traversal before the next filesystem operation. */
export async function inspectPythonPrivateDirectory(root: string, checkpoint: Checkpoint = noCheckpoint,
  limits: { readonly maxLogicalBytes: bigint; readonly maxAllocatedBytes: bigint } = PYTHON_RETAINED_DATA_LIMITS): Promise<PythonPrivateDirectoryAccounting> {
  // Callers may only tighten the approved ceilings (fixture boundary tests).
  if (typeof limits.maxLogicalBytes !== 'bigint' || typeof limits.maxAllocatedBytes !== 'bigint' || limits.maxLogicalBytes < 0n || limits.maxAllocatedBytes < 0n ||
      limits.maxLogicalBytes > PYTHON_RETAINED_DATA_LIMITS.maxLogicalBytes || limits.maxAllocatedBytes > PYTHON_RETAINED_DATA_LIMITS.maxAllocatedBytes)
    throw failure('PYTHON_RETAINED_DATA_UNAVAILABLE', 'Retained-data limits cannot exceed the approved 64 MiB ceilings');
  let entries = 0, maxDepth = 0, regularFiles = 0, logicalBytes = 0n, allocatedBytes = 0n;
  const inspect = async (path: string, depth: number): Promise<void> => {
    checkpoint();
    if (++entries > PYTHON_PREFLIGHT_DIRECTORY_LIMITS.maxEntries || depth > PYTHON_PREFLIGHT_DIRECTORY_LIMITS.maxDepth)
      throw failure('PYTHON_DIRECTORY_LIMIT', 'The private Python directory exceeds 4096 entries or depth 32');
    const info = await checked(() => lstat(path, { bigint: true }), checkpoint);
    if (info.isSymbolicLink() || info.isFile() && info.nlink !== 1n) throw failure('PYTHON_PROFILE_DENIED', 'The private Python directory contains linked files');
    if (typeof info.blocks !== 'bigint' || info.blocks < 0n || typeof info.size !== 'bigint' || info.size < 0n)
      throw failure('PYTHON_RETAINED_DATA_UNAVAILABLE', 'The private Python directory size accounting is unavailable');
    maxDepth = Math.max(maxDepth, depth); allocatedBytes += info.blocks * 512n;
    if (allocatedBytes > limits.maxAllocatedBytes)
      throw failure('PYTHON_RETAINED_DATA_LIMIT', 'The private Python directory exceeds its 64 MiB allocated-bytes ceiling');
    if (info.isDirectory()) {
      checkpoint(); const directory = await opendir(path, { bufferSize: 32 });
      try {
        checkpoint();
        for (;;) {
          const entry = await checked(() => directory.read(), checkpoint);
          if (!entry) break;
          await inspect(join(path, entry.name), depth + 1);
        }
      } finally { await directory.close(); }
    }
    else if (info.isFile()) {
      regularFiles += 1; logicalBytes += info.size;
      if (logicalBytes > limits.maxLogicalBytes)
        throw failure('PYTHON_RETAINED_DATA_LIMIT', 'The private Python directory exceeds its 64 MiB logical-bytes ceiling');
    }
    else throw failure('PYTHON_PROFILE_DENIED', 'The private Python directory contains a special file');
  };
  try { await inspect(root, 0); }
  catch (error) {
    if (error instanceof HarnessError) throw error;
    throw failure('PYTHON_RETAINED_DATA_UNAVAILABLE', 'The private Python directory could not be accounted');
  }
  return Object.freeze({ entries, maxDepth, regularFiles, logicalBytes, allocatedBytes });
}

async function hashFile(path: string, checkpoint: Checkpoint = noCheckpoint, signal?: AbortSignal): Promise<string> {
  const info = await checked(() => lstat(path), checkpoint);
  if (!info.isFile() || info.size > 256 * 1024 * 1024)
    throw failure('PYTHON_RUNTIME_CHANGED', 'A configured runtime file is not a bounded regular file');
  const hash = createHash('sha256');
  let size = 0;
  checkpoint();
  for await (const value of createReadStream(path, { signal })) {
    checkpoint();
    size += (value as Buffer).length;
    if (size > 256 * 1024 * 1024) throw failure('PYTHON_RUNTIME_CHANGED', 'A configured runtime file exceeds its size bound');
    hash.update(value as Buffer);
  }
  checkpoint();
  return hash.digest('hex');
}

async function hashTree(root: string, checkpoint: Checkpoint = noCheckpoint, signal?: AbortSignal): Promise<string> {
  const rows: unknown[] = [];
  let entries = 0;
  const walk = async (directory: string, prefix: string, depth: number): Promise<void> => {
    checkpoint();
    if (depth > 64) throw failure('PYTHON_RUNTIME_CHANGED', 'The configured runtime tree exceeds its depth bound');
    const names: string[] = [], handle = await opendir(directory, { bufferSize: 32 });
    try {
      checkpoint();
      for (;;) {
        const entry = await checked(() => handle.read(), checkpoint);
        if (!entry) break;
        if (++entries > 10_000) throw failure('PYTHON_RUNTIME_CHANGED', 'The configured runtime tree exceeds its entry bound');
        names.push(entry.name);
      }
    } finally { await handle.close(); }
    for (const name of names.sort()) {
      const path = join(directory, name), relative = prefix ? `${prefix}/${name}` : name;
      const info = await checked(() => lstat(path), checkpoint);
      if (info.isSymbolicLink()) rows.push([relative, 'link', await checked(() => readlink(path), checkpoint)]);
      else if (info.isDirectory()) { rows.push([relative, 'directory']); await walk(path, relative, depth + 1); }
      else if (info.isFile()) rows.push([relative, 'file', await hashFile(path, checkpoint, signal)]);
      else throw failure('PYTHON_RUNTIME_CHANGED', 'The configured runtime contains an unsupported node');
    }
  };
  await walk(root, '', 0); checkpoint();
  return sha256(JSON.stringify(rows));
}

/** Read-only fingerprinting of explicit host paths. This never grants approval
 * or manufactures a platform PASS proof, and never executes the inspected file. */
export async function inspectPythonRuntime(input: PythonRuntimeInspection): Promise<PythonRuntimeConfiguration> {
  return snapshotPythonRuntime(input, noCheckpoint);
}
export async function snapshotPythonRuntime(input: PythonRuntimeInspection, checkpoint: Checkpoint, signal?: AbortSignal): Promise<PythonRuntimeConfiguration> {
  const pin = async (path: string) => { const canonical = await checked(() => realpath(path), checkpoint); return { path: canonical, sha256: await hashFile(canonical, checkpoint, signal) }; };
  const stdlibPath = await checked(() => realpath(input.stdlibPath), checkpoint);
  const [bwrap, interpreter, stdlibDigest, libraries, workerSha256, confinementSha256, supervisorSha256] = await Promise.all([
    pin(input.bwrapPath), pin(input.interpreterPath), hashTree(stdlibPath, checkpoint, signal),
    Promise.all(input.libraries.map(async library => ({ ...await pin(library.path), mountPath: library.mountPath }))),
    hashFile(WORKER_PATH, checkpoint, signal), hashFile(CONFINEMENT_PATH, checkpoint, signal), hashFile(SUPERVISOR_PATH, checkpoint, signal),
  ]);
  checkpoint();
  return configurationSchema.parse({ version: 1, backendId: input.backendId, bwrap, interpreter,
    stdlib: { path: stdlibPath, sha256: stdlibDigest }, libraries, workerSha256, confinementSha256, supervisorSha256 });
}

export function pythonRuntimeFingerprint(runtime: PythonRuntimeConfiguration): string {
  return sha256(JSON.stringify(configurationSchema.parse(runtime)));
}
export function pythonProgramArguments(): string[] { return ['-I', '-S', '-B', '/m12/worker.py']; }
