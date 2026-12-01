import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { HarnessError } from '../contracts/index.ts';
import { isOfficialRuntimeProviderId } from '../contracts/connections.ts';
import { Sha256Hex } from '../contracts/hashing.ts';
import { messageInputIds } from '../runtime-pi/input-envelope.ts';
import type { OfficialProvider } from './environment.ts';

const claudeProjectionSchema = z.strictObject({
  version: z.literal(1),
  canonicalPrefix: z.string(),
  canonicalDigest: Sha256Hex,
  submittedDigest: Sha256Hex,
});
type ClaudeProjection = z.infer<typeof claudeProjectionSchema>;
interface InputReceipt { inputIds: string[]; runId: string; epoch: number; observed: boolean; claudeProjection?: ClaudeProjection }
export interface Manifest { version: 1; provider: OfficialProvider; threadId: string; sessionId: string | null; inputs: Record<string, InputReceipt> }
export interface ManifestState { path: string; value: Manifest; dataDir: string; write?: Promise<void> }
const mismatch = () => new HarnessError('OFFICIAL_SESSION_MISMATCH', 'Official session does not belong to this provider and task storage.');
const writes = new Map<string, Promise<void>>();
export const threadDirectory = (dataDir: string, provider: OfficialProvider, threadId: string) => resolve(dataDir, 'official', provider, 'tasks', createHash('sha256').update(threadId).digest('hex'));
export function within(root: string, target: string): boolean { const part = relative(root, target); return part !== '' && !part.startsWith('..') && !isAbsolute(part); }
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

/** Only the host-created canonical wire is passed here, before dispatch. */
export function claudeProjectionReceipt(canonical: string, submitted: string): ClaudeProjection {
  const boundary = canonical.indexOf('\n');
  if (boundary < 0) throw mismatch();
  return { version: 1, canonicalPrefix: canonical.slice(0, boundary + 1), canonicalDigest: digest(canonical), submittedDigest: digest(submitted) };
}

/** Reconstruct only an exact admitted native body. JSON restores Claude's @ escaping. */
export function reconstructClaudeInput(projection: ClaudeProjection, submitted: string): string | null {
  if (digest(submitted) !== projection.submittedDigest) return null;
  try {
    const canonical = projection.canonicalPrefix + JSON.stringify(JSON.parse(submitted));
    return digest(canonical) === projection.canonicalDigest ? canonical : null;
  } catch { return null; }
}

/** Accept only the exact user text shape admitted by the Claude adapter. */
export function reconstructClaudeUserInput(projection: ClaudeProjection, message: unknown): string | null {
  const user = message as { role?: unknown; content?: unknown } | null;
  if (user?.role !== 'user') return null;
  const content = user.content;
  if (typeof content === 'string') return reconstructClaudeInput(projection, content);
  if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text' || typeof content[0].text !== 'string') return null;
  return reconstructClaudeInput(projection, content[0].text);
}

function assertClaudeProjection(manifest: Manifest, receipt: InputReceipt): void {
  if (receipt?.claudeProjection === undefined) return;
  const projection = claudeProjectionSchema.safeParse(receipt.claudeProjection);
  if (manifest.provider !== 'claude-code' || !manifest.sessionId || !projection.success) throw mismatch();
  const prefix = projection.data.canonicalPrefix;
  if (!prefix.endsWith('\n') || prefix.indexOf('\n') !== prefix.length - 1) throw mismatch();
  const ids = messageInputIds({ role: 'user', content: prefix }, { threadId: manifest.threadId, runId: receipt.runId, epoch: receipt.epoch });
  if (!ids.length || JSON.stringify(ids) !== JSON.stringify(receipt.inputIds)) throw mismatch();
}

function sameClaudeProjection(previous: ClaudeProjection | undefined, next: ClaudeProjection | undefined): boolean {
  return previous?.version === next?.version && previous?.canonicalPrefix === next?.canonicalPrefix &&
    previous?.canonicalDigest === next?.canonicalDigest && previous?.submittedDigest === next?.submittedDigest;
}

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
  if (!within(await realpath(root), actual)) throw mismatch();
  return actual;
}

/** A malformed byte must not silently change IDs in durable input receipts. */
async function readManifestFile(path: string): Promise<Manifest> {
  const bytes = await readFile(path);
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)) as Manifest; }
  catch { throw mismatch(); }
}

export async function readManifest(dataDir: string, sessionPath: string, provider?: OfficialProvider, threadId?: string): Promise<ManifestState> {
  const root = resolve(dataDir, 'official');
  const file = resolve(sessionPath);
  if (!within(root, file) || !file.endsWith(`${process.platform === 'win32' ? '\\' : '/'}session.json`)) throw mismatch();
  const [realRoot, realFile] = await Promise.all([realpath(root), realpath(file)]);
  if (!within(realRoot, realFile) || !(await stat(realFile)).isFile()) throw mismatch();
  let value: Manifest;
  try { value = await readManifestFile(realFile); } catch { throw mismatch(); }
  if (value?.version !== 1 || !isOfficialRuntimeProviderId(value.provider) || typeof value.threadId !== 'string' || !value.threadId || (value.sessionId !== null && (typeof value.sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(value.sessionId))) || !value.inputs || typeof value.inputs !== 'object' || Array.isArray(value.inputs)) throw mismatch();
  if ((provider && provider !== value.provider) || (threadId && threadId !== value.threadId)) throw mismatch();
  const expected = join(threadDirectory(dataDir, value.provider, value.threadId), 'session.json');
  if (resolve(expected) !== file || await realpath(dirname(expected)) !== dirname(realFile)) throw mismatch();
  for (const [uuid, receipt] of Object.entries(value.inputs)) {
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(uuid) || !receipt || !Array.isArray(receipt.inputIds) || !receipt.inputIds.length || receipt.inputIds.some(id => typeof id !== 'string' || !id) || typeof receipt.runId !== 'string' || !Number.isSafeInteger(receipt.epoch) || typeof receipt.observed !== 'boolean') throw mismatch();
    assertClaudeProjection(value, receipt);
  }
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
    for (const receipt of Object.values(snapshot.inputs)) assertClaudeProjection(snapshot, receipt);
    await secureDirectory(state.dataDir, dirname(state.path));
    try {
      const previous = await readManifestFile(state.path);
      if (previous.version !== snapshot.version || previous.provider !== snapshot.provider || previous.threadId !== snapshot.threadId || (previous.sessionId && snapshot.sessionId && previous.sessionId !== snapshot.sessionId)) throw mismatch();
      snapshot.sessionId ??= previous.sessionId;
      for (const [uuid, receipt] of Object.entries(previous.inputs)) {
        assertClaudeProjection(previous, receipt);
        const selected = snapshot.inputs[uuid];
        if (selected) {
          if (selected.runId !== receipt.runId || selected.epoch !== receipt.epoch || JSON.stringify(selected.inputIds) !== JSON.stringify(receipt.inputIds) || !sameClaudeProjection(receipt.claudeProjection, selected.claudeProjection)) throw mismatch();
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
