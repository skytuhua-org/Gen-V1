import { randomUUID } from 'node:crypto';
import { sha256Hex } from '../core/hash.ts';
import { mkdir, open, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { HarnessError } from '../contracts/index.ts';
import { isOfficialRuntimeProviderId } from '../contracts/connections.ts';
import type { OfficialProvider } from './environment.ts';
import { readBoundFile } from '../core/file-access.ts';

interface InputReceipt { inputIds: string[]; runId: string; epoch: number; observed: boolean }
interface Manifest { version: 1; provider: OfficialProvider; threadId: string; sessionId: string | null; inputs: Record<string, InputReceipt> }
export interface ManifestState { path: string; value: Manifest; dataDir: string; write?: Promise<void> }
const mismatch = () => new HarnessError('OFFICIAL_SESSION_MISMATCH', 'Official session does not belong to this provider and task storage.');
const writes = new Map<string, Promise<void>>();
export const threadDirectory = (dataDir: string, provider: OfficialProvider, threadId: string) => resolve(dataDir, 'official', provider, 'tasks', sha256Hex(threadId));
export function within(root: string, target: string): boolean { const part = relative(root, target); return part !== '' && !part.startsWith('..') && !isAbsolute(part); }

export async function secureDirectory(dataDir: string, target: string): Promise<string> {
  const root = resolve(dataDir);
  if (!within(root, resolve(target))) throw mismatch();
  await mkdir(root, { recursive: true, mode: 0o700 });
  // Check every existing ancestor before mkdir, avoiding writes through an escaped junction.
  let ancestor = resolve(target);
  while (ancestor !== root) {
    try { const actual = await realpath(ancestor); if (!within(await realpath(root), actual)) throw mismatch(); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; ancestor = dirname(ancestor); }
  }
  await mkdir(target, { recursive: true, mode: 0o700 });
  const actual = await realpath(target);
  // A link inside the root is refused too: it could lead into another account.
  if (relative(await realpath(root), actual) !== relative(root, resolve(target))) throw mismatch();
  return actual;
}

/** A malformed byte must not silently change IDs in durable input receipts. */
async function readManifestFile(path: string): Promise<unknown> {
  const bytes = await readBoundFile(path, 4 * 1024 * 1024);
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)); }
  catch { throw mismatch(); }
}

function validManifest(value: unknown): value is Manifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const manifest = value as Manifest;
  if (manifest.version !== 1 || !isOfficialRuntimeProviderId(manifest.provider) || typeof manifest.threadId !== 'string' || !manifest.threadId || (manifest.sessionId !== null && (typeof manifest.sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(manifest.sessionId))) || !manifest.inputs || typeof manifest.inputs !== 'object' || Array.isArray(manifest.inputs)) return false;
  return Object.entries(manifest.inputs).every(([uuid, receipt]) => /^[A-Za-z0-9_-]{1,200}$/.test(uuid) && !!receipt && Array.isArray(receipt.inputIds) && receipt.inputIds.length !== 0 && receipt.inputIds.every(id => typeof id === 'string' && !!id) && typeof receipt.runId === 'string' && Number.isSafeInteger(receipt.epoch) && typeof receipt.observed === 'boolean');
}

export async function readManifest(dataDir: string, sessionPath: string, provider?: OfficialProvider, threadId?: string): Promise<ManifestState> {
  const root = resolve(dataDir, 'official');
  const file = resolve(sessionPath);
  if (!within(root, file) || !file.endsWith(`${process.platform === 'win32' ? '\\' : '/'}session.json`)) throw mismatch();
  const [realRoot, realFile] = await Promise.all([realpath(root), realpath(file)]);
  if (!within(realRoot, realFile) || !(await stat(realFile)).isFile()) throw mismatch();
  let value: unknown;
  try { value = await readManifestFile(realFile); } catch { throw mismatch(); }
  if (!validManifest(value)) throw mismatch();
  if ((provider && provider !== value.provider) || (threadId && threadId !== value.threadId)) throw mismatch();
  const expected = join(threadDirectory(dataDir, value.provider, value.threadId), 'session.json');
  if (resolve(expected) !== file || await realpath(dirname(expected)) !== dirname(realFile)) throw mismatch();
  return { path: realFile, value, dataDir };
}

export async function openManifest(dataDir: string, provider: OfficialProvider, threadId: string, sessionPath: string | null,fresh=false): Promise<ManifestState> {
  if (sessionPath) return readManifest(dataDir, sessionPath, provider, threadId);
  const taskDir = await secureDirectory(dataDir, threadDirectory(dataDir, provider, threadId));
  const path = join(taskDir, 'session.json');
  if(fresh){
    const state:ManifestState={path,dataDir,value:{version:1,provider,threadId,sessionId:null,inputs:{}}};
    try{await writeFile(path,JSON.stringify(state.value),{flag:'wx',mode:0o600});}
    catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')throw new HarnessError('PREDICTION_SESSION_UNSUPPORTED','Predictions require a fresh conversation.');throw error;}
    return state;
  }
  try { return await readManifest(dataDir, path, provider, threadId); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const state: ManifestState = { path, dataDir, value: { version: 1, provider, threadId, sessionId: null, inputs: {} } };
  await saveManifest(state);
  return state;
}

export function saveManifest(state: ManifestState): Promise<void> {
  const snapshot = structuredClone(state.value);
  const next = (writes.get(state.path) ?? Promise.resolve()).catch(() => {}).then(async () => {
    await secureDirectory(state.dataDir, dirname(state.path));
    try {
      const previous = await readManifestFile(state.path);
      if (!validManifest(previous)) throw mismatch();
      if (previous.version !== snapshot.version || previous.provider !== snapshot.provider || previous.threadId !== snapshot.threadId || (previous.sessionId && snapshot.sessionId && previous.sessionId !== snapshot.sessionId)) throw mismatch();
      snapshot.sessionId ??= previous.sessionId;
      for (const [uuid, receipt] of Object.entries(previous.inputs)) {
        const selected = snapshot.inputs[uuid];
        if (selected) {
          if (selected.runId !== receipt.runId || selected.epoch !== receipt.epoch || JSON.stringify(selected.inputIds) !== JSON.stringify(receipt.inputIds)) throw mismatch();
          selected.observed ||= receipt.observed;
          if (state.value.inputs[uuid]) state.value.inputs[uuid].observed ||= receipt.observed;
        } else snapshot.inputs[uuid] = receipt;
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const temporary = join(dirname(state.path), `.session-${randomUUID()}.tmp`);
    const draft = await open(temporary, 'wx', 0o600);
    try {
      try { await draft.writeFile(JSON.stringify(snapshot)); }
      finally { await draft.close(); }
      await rename(temporary, state.path);
    } catch (error) {
      // Only clean up a draft this save actually created; preserve the write error.
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  });
  state.write = next;
  writes.set(state.path, next);
  void next.finally(() => { if (writes.get(state.path) === next) writes.delete(state.path); }).catch(() => {});
  return next;
}
