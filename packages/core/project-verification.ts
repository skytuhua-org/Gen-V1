import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type BigIntStats } from 'node:fs';
import { lstat, open, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { HarnessError, type Thread } from '../contracts/index.ts';
import type { ProjectSummary } from '../contracts/workspace.ts';
import { approvalSchema, type ApprovalV1, type ToolOwner } from '../contracts/tool-effects.ts';
import {
  checkObservationV1Schema, verificationRecipeV1Schema, type CheckObservationV1, type RecipePhase,
  type VerificationRecipeV1, type BrowserChecklistV1, type VerificationDeclarationV1,
} from '../contracts/verification.ts';
import { canonical, inside } from './security.ts';
import { hostFlagEnabled } from './host-flags.ts';
import { digest, type Store } from '../storage/store.ts';
import { VerificationArtifactStore } from './verification-artifacts.ts';
import { runBrowserChecklist, type BrowserDriver } from './browser-verification.ts';
import { observationMatchesThreadOwner } from './verification-gate.ts';

/** M06 project verification: approved recipes run through a fixed phase order
 * against an explicit, previously approved workspace identity. Every check
 * observation binds the code/dependency/recipe/environment digests and the
 * exact argv/cwd that ran; freshness is derived later, never rewritten here.
 * The service decides and records — an authorized launcher supplies the actual
 * execution inside the M03 permitted execution environment. */

const now = () => new Date().toISOString();

/* Durable verification rows decide source authority, recipe custody, approval
 * consumption and observation evidence. Validate interpreted fields plus exact
 * storage key/custody before those decisions. */
function invalidVerificationState(): never {
  throw new HarnessError('VERIFICATION_STORE_INVALID', 'Durable verification state is invalid.');
}
function checkedVerificationState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidVerificationState();
  return parsed.data;
}
function verificationStateJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidVerificationState(); }
}
function verificationStateRow(store: Store, kind: string, id: string): {threadId: string | null; value: unknown} | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as {threadId: string | null; body: string} | undefined;
  return row === undefined ? null : {threadId: row.threadId, value: verificationStateJson(row.body)};
}
function verificationStateRows(store: Store, kind: string, threadId?: string): {id: string; threadId: string | null; value: unknown}[] {
  const rows = (threadId === undefined
    ? store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind)
    : store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all(kind, threadId)) as {id: string; threadId: string | null; body: string}[];
  return rows.map(row => ({id: row.id, threadId: row.threadId, value: verificationStateJson(row.body)}));
}
const verificationThreadSchema = z.looseObject({
  id: z.string().min(1), epoch: z.number().int().nonnegative(), runId: z.string().nullable(), projectId: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(),
  kind: z.enum(['main', 'side', 'delegate']).optional(), sideParentId: z.string().nullable().optional(),
});
const verificationProjectSchema = z.looseObject({id: z.string().min(1), authority: z.looseObject({kind: z.string().min(1)})});
const verificationIdentitySchema = z.strictObject({dev: z.string().min(1), ino: z.string().min(1)});
const verificationRootSchema = z.looseObject({path: z.string().min(1), identity: verificationIdentitySchema});
const verificationWorkspaceSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), projectId: z.string().min(1), path: z.string().min(1), identity: verificationIdentitySchema,
});
function storedVerificationThread(store: Store, threadId: string): Thread | null {
  const row = verificationStateRow(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedVerificationState(verificationThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || row.threadId !== threadId) invalidVerificationState();
  return thread;
}
function storedVerificationProject(store: Store, projectId: string): ProjectSummary | null {
  const row = verificationStateRow(store, 'workspaceProject', projectId);
  if (!row) return null;
  const project = checkedVerificationState(verificationProjectSchema, row.value) as unknown as ProjectSummary;
  if (project.id !== projectId || row.threadId !== null) invalidVerificationState();
  return project;
}
function storedVerificationRoot(store: Store, projectId: string): {path: string; identity: {dev: string; ino: string}} | null {
  const row = verificationStateRow(store, 'workspaceProjectRoot', projectId);
  if (!row) return null;
  const root = checkedVerificationState(verificationRootSchema, row.value) as {path: string; identity: {dev: string; ino: string}};
  if (row.threadId !== null) invalidVerificationState();
  return root;
}
function storedVerificationWorkspace(store: Store, workspaceId: string): {id: string; threadId: string; projectId: string; path: string; identity: {dev: string; ino: string}} | null {
  const row = verificationStateRow(store, 'workspaceBinding', workspaceId);
  if (!row) return null;
  const workspace = checkedVerificationState(verificationWorkspaceSchema, row.value) as {id: string; threadId: string; projectId: string; path: string; identity: {dev: string; ino: string}};
  if (workspace.id !== workspaceId || row.threadId !== workspace.threadId) invalidVerificationState();
  return workspace;
}
function storedRecipeApproval(store: Store, approvalId: string): ApprovalV1 | null {
  const row = verificationStateRow(store, 'approval', approvalId);
  if (!row) return null;
  const approval = checkedVerificationState(approvalSchema, row.value);
  if (approval.approvalId !== approvalId || row.threadId !== approval.owner.threadId) invalidVerificationState();
  return approval;
}
function checkedVerificationRecipe(value: unknown, rowId: string, rowThreadId: string | null): VerificationRecipeV1 {
  const recipe = checkedVerificationState(verificationRecipeV1Schema, value);
  if (recipe.recipeId !== rowId || rowThreadId === null) invalidVerificationState();
  return recipe;
}
function storedVerificationRecipe(store: Store, recipeId: string): VerificationRecipeV1 | null {
  const row = verificationStateRow(store, 'verificationRecipe', recipeId);
  return row ? checkedVerificationRecipe(row.value, recipeId, row.threadId) : null;
}
function storedVerificationRecipes(store: Store, threadId: string): VerificationRecipeV1[] {
  return verificationStateRows(store, 'verificationRecipe', threadId).map(row => checkedVerificationRecipe(row.value, row.id, row.threadId));
}
function storedCheckObservations(store: Store, threadId?: string): CheckObservationV1[] {
  return verificationStateRows(store, 'checkObservation', threadId).map(row => {
    const observation = checkedVerificationState(checkObservationV1Schema, row.value);
    if (observation.checkId !== row.id || row.threadId !== observation.owner.threadId) invalidVerificationState();
    return observation;
  });
}
const MAX_DIGEST_FILE_BYTES = 64 * 1024 * 1024;
// Shared host limits, including synchronous completion reads inside Store.
const MAX_DIGEST_TOTAL_BYTES = 128 * 1024 * 1024;
const DIGEST_CHUNK_BYTES = 64 * 1024;
const DIGEST_OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
const MAX_DIGEST_FILES = 2048;
const MAX_LOG_BYTES = 64 * 1024;
/** A START server must stay alive past this bounded settle window; the
 * READINESS phase then proves it actually serves the approved endpoint. */
const START_SETTLE_MS = 2_000;
async function executionDeadline<T>(action: () => Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined, aborted = () => {};
  try {
    if (signal?.aborted) throw new HarnessError('CANCELLED_RUN', 'Verification execution was cancelled');
    const cancelled = new Promise<never>((_, reject) => {aborted = () => reject(new HarnessError('CANCELLED_RUN', 'Verification execution was cancelled')); signal?.addEventListener('abort', aborted, {once: true});});
    const timeout = new Promise<never>((_, reject) => {timer = setTimeout(() => reject(new HarnessError('VERIFICATION_TIMEOUT', 'Verification phase exceeded its approved deadline')), timeoutMs);});
    return await Promise.race([action(), timeout, cancelled]);
  } finally {clearTimeout(timer); signal?.removeEventListener('abort', aborted);}
}
async function settleStart(wait: ReturnType<LaunchedProcess['wait']>, timeoutMs: number): Promise<Awaited<ReturnType<LaunchedProcess['wait']>> | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {return await Promise.race([wait, new Promise<null>(resolve => {timer = setTimeout(() => resolve(null), timeoutMs);})]);}
  finally {clearTimeout(timer);}
}

export interface LaunchedProcess {
  /** Host-level identity of the launched root process, for ownership checks. */
  pid: number;
  /** Backend-owned immutable instance token when the backend can supply one
   * stronger than a host PID alone (for example a container identity). */
  identityToken?: string;
  /** PIDs this launch owns (root + observed children). */
  tree(): Promise<number[]>;
  wait(): Promise<{ exitCode: number | null; termination: 'NONE' | 'TIMEOUT' | 'CANCELLED' | 'SPAWN_ERROR' }>;
  /** Terminate only this process tree; never unrelated processes. */
  terminate(): Promise<void>;
  log(): Promise<{ text: string; truncated: boolean }>;
  /** Resolves when inherited output streams can no longer produce a tail;
   * absent for backends whose wait/log custody is already atomic. */
  stdioClosed?: Promise<void>;
  /** Retained ordered stdout/stderr byte observations when the backend can
   * preserve stream boundaries; 0 is stdout, 1 is stderr. `start` is the
   * absolute combined byte offset of the first retained byte, so eviction
   * cannot be mistaken for a complete log. `streamStart` is the same offset
   * per stream, allowing the consumer to discard an incomplete UTF-8 sequence
   * whose continuation was evicted without inventing output. */
  outputEvents?: () => Promise<{ start: number; streamStart: readonly [number, number]; events: readonly { stream: 0 | 1; bytes: Uint8Array }[] }>;
}

/** The authorized launcher: the only execution path. The host composes it from
 * the M03 approved backend — recipes never reach an arbitrary shell. */
export interface VerificationLauncher {
  launch(request: { executableId: string; argv: string[]; cwd: string; envRefs: string[]; timeoutMs: number }): Promise<LaunchedProcess>;
}

export interface ListenerProbe {
  /** Probe one approved loopback endpoint; report the owning PID when the
   * platform can establish it. */
  probe(endpoint: { host: string; port: number; path: string }): Promise<{ reachable: boolean; ownerPid: number | null }>;
}

/** Digest capture over source/config/lockfile inputs a recipe declares. A
 * changed file during a check makes the observation stale for current code
 * even when the process exited 0; a bare HEAD SHA is never sufficient for a
 * dirty worktree. */
export async function sourceDigest(root: string, files: readonly string[]): Promise<string> {
  return digestSourceFiles(await canonical(root), files);
}

interface DigestInputVersion {
  declaredPath: string;
  canonicalPath: string;
  info: BigIntStats;
}

const digestInputChanged = () => new HarnessError('BLOCKED_SOURCE_DRIFT', 'A verification digest input changed during the read.');

function assertSameDigestInput(before: BigIntStats, after: BigIntStats): void {
  const fields = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'birthtimeNs', 'nlink'] as const;
  if (!after.isFile() || fields.some(field => before[field] !== after[field])) throw digestInputChanged();
}

async function digestSourceFiles(base: string, files: readonly string[], signal?: AbortSignal, versions?: DigestInputVersion[]): Promise<string> {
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

function canonicalSync(path: string): string {
  // Resolves symlinks/junctions to the real path; inside() still guards the root boundary.
  return realpathSync.native(path);
}

/** A model-supplied declaration is not a filesystem grant. Validate the
 * current main-thread project and physical working copy before hashing it. */
export function assertVerificationSourceRoot(store: Store, threadId: string, rootPath: string): string {
  const denied = () => new HarnessError('CAPABILITY_DENIED', 'Verification sources require the current attested project working copy.');
  try {
    const thread = storedVerificationThread(store, threadId);
    const project = thread?.projectId ? storedVerificationProject(store, thread.projectId) : null;
    type PhysicalRoot = {path: string; identity: {dev: string; ino: string}};
    const root = project ? storedVerificationRoot(store, project.id) : null;
    if (!thread || !project || project.authority.kind !== 'local' || thread.sideParentId || thread.kind === 'side' || thread.kind === 'delegate' || store.get('archivedThread', threadId) || !root) throw denied();
    const attest = (value: PhysicalRoot) => {
      const info = lstatSync(value.path, {bigint: true});
      if (!info.isDirectory() || info.isSymbolicLink() || resolve(canonicalSync(value.path)) !== resolve(value.path) || String(info.dev) !== value.identity.dev || String(info.ino) !== value.identity.ino) throw denied();
    };
    attest(root);
    const workspace = thread.workspaceId ? storedVerificationWorkspace(store, thread.workspaceId) : null;
    if (thread.workspaceId && (!workspace || workspace.id !== thread.workspaceId || workspace.threadId !== threadId || workspace.projectId !== project.id)) throw denied();
    if (workspace) attest(workspace);
    if (resolve(rootPath) !== resolve((workspace ?? root).path)) throw denied();
    return JSON.stringify([project.id, root.path, root.identity, workspace?.id, workspace?.path, workspace?.identity]);
  } catch (error) {
    if (error instanceof HarnessError && error.code === 'VERIFICATION_STORE_INVALID') throw error;
    throw denied();
  }
}

export async function readVerificationSourceCut(store: Store, threadId: string, declaration: VerificationDeclarationV1, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const {rootPath, sourceFiles, dependencyFiles, environmentId} = declaration;
  const rootAuthority = assertVerificationSourceRoot(store, threadId, rootPath);
  const assertCurrentRoot = () => {
    signal?.throwIfAborted();
    if (assertVerificationSourceRoot(store, threadId, rootPath) !== rootAuthority)
      throw new HarnessError('CAPABILITY_DENIED', 'The verification source authority changed during the read.');
  };
  // Anchor both passes to the attested path, even if it is retargeted while
  // a file path is resolving. Reattest the original authority after awaits.
  const base = resolve(rootPath);
  const versions: DigestInputVersion[] = [];
  const codeDigest = await digestSourceFiles(base, sourceFiles, signal, versions);
  assertCurrentRoot();
  const dependencyDigest = await digestSourceFiles(base, dependencyFiles, signal, versions);
  const assertCurrent = () => {
    assertCurrentRoot();
    // Validate only metadata, in the projection's turn, so another host task
    // cannot edit an already checked input between this check and projection.
    for (const entry of versions) {
      if (canonicalSync(entry.declaredPath) !== entry.canonicalPath) throw digestInputChanged();
      assertSameDigestInput(entry.info, lstatSync(entry.canonicalPath, { bigint: true }));
    }
  };
  return {codeDigest, dependencyDigest, environmentId, assertCurrent};
}

export function recipeDigest(recipe: VerificationRecipeV1): string {
  return digest({ environment: recipe.environment, phases: recipe.phases });
}

export function environmentId(recipe: VerificationRecipeV1): string {
  return `${recipe.environment.platform}/${recipe.environment.nodeVersion}/${recipe.environment.packageManager ?? 'unknown'}`;
}

/** A recipe registration or change requires an M02 exact approval: a stored
 * ApprovalV1 whose actionCommitment binds this recipe's digest and workspace
 * identity, with remaining uses and a live expiry, owned by this thread. */
export function recipeApprovalCommitment(recipe: VerificationRecipeV1): string {
  return digest({ kind: 'verification.recipe.register', recipeId: recipe.recipeId, version: recipe.version, revision: recipe.revision, recipeDigest: recipeDigest(recipe), workspaceIdentity: recipe.workspaceIdentity });
}

function consumeRecipeApproval(store: Store, approvalId: string, recipe: VerificationRecipeV1, owner: ToolOwner): void {
  const approval = storedRecipeApproval(store, approvalId);
  if (!approval) throw new HarnessError('APPROVAL_REQUIRED', 'Recipe approval is unavailable or malformed');
  if (digest(approval.owner) !== digest(owner)) throw new HarnessError('APPROVAL_REQUIRED', 'Recipe approval belongs to another owner binding');
  if (approval.remainingUses < 1 || approval.expiresAt <= now()) throw new HarnessError('APPROVAL_REQUIRED', 'Recipe approval expired or was already consumed');
  if (approval.actionCommitment !== recipeApprovalCommitment(recipe)) throw new HarnessError('APPROVAL_REQUIRED', 'The approved recipe changed; approve the current recipe again');
  store.put('approval', approvalId, approval.owner.threadId, { ...approval, remainingUses: 0 });
}

export interface RecipeExecutionRequest {
  executionId?: string;
  recipeId: string;
  /** Source files the checks must bind (relative to the workspace root). */
  sourceFiles: string[];
  /** Dependency manifests the checks must bind (e.g. ['pnpm-lock.yaml']). */
  dependencyFiles: string[];
  /** The approved loopback endpoint the START phase must own. */
  readiness?: { host: '127.0.0.1' | 'localhost'; port: number; path: string };
  /** Historical compatibility only; retained bytes always use host custody. */
  artifactDir?: string;
}

export interface RecipeExecutionResult {
  executionId: string;
  observations: CheckObservationV1[];
  cleanupFailures: string[];
  outcome: 'PASS' | 'FAIL' | 'BLOCKED' | 'CANCELLED';
}

/** Host-composed controls. No model or RPC input can supply executor objects,
 * environment identity, current-authority callbacks or cleanup capabilities. */
export interface RecipeExecutionControl {
  signal?: AbortSignal;
  assertCurrent?: () => void;
  environmentId?: string;
  expectedSource?: {codeDigest: string; dependencyDigest: string};
  browser?: {checklist: BrowserChecklistV1; driver: BrowserDriver; profileDir: string};
  cleanup?: () => Promise<void>;
}

export class ProjectVerificationService {
  constructor(private readonly store: Store, private readonly env: Readonly<Record<string, string | undefined>> = process.env) {}

  private assertEnabled(): void {
    if (!hostFlagEnabled('verification.workflowV1', this.env))
      throw new HarnessError('CAPABILITY_DENIED', 'The verification workflow capability is disabled on this host.', { flag: 'verification.workflowV1' });
  }

  recipe(recipeId: string): VerificationRecipeV1 | null {
    return storedVerificationRecipe(this.store, recipeId);
  }

  /** Register or replace a recipe inside one host transaction. M02 approval is
   * consumed exactly once, in the same transaction that persists the recipe. */
  registerRecipe(recipe: VerificationRecipeV1, approvalId: string, owner: ToolOwner): VerificationRecipeV1 {
    this.assertEnabled();
    const parsed = verificationRecipeV1Schema.parse(recipe);
    const committed = recipeDigest(parsed);
    if (parsed.approvedDigest !== committed)
      throw new HarnessError('RECIPE_DIGEST_MISMATCH', 'Recipe approvedDigest must equal the canonical digest of its phases and environment');
    let recorded!: VerificationRecipeV1;
    this.store.internal('verification.recipe.registered', owner.threadId, () => {
      const prior = storedVerificationRecipe(this.store, parsed.recipeId);
      if (prior && !storedVerificationRecipes(this.store, owner.threadId).some(value => value.recipeId === parsed.recipeId))
        throw new HarnessError('CAPABILITY_DENIED', 'A recipe belongs to another thread');
      consumeRecipeApproval(this.store, approvalId, parsed, owner);
      if (parsed.revision !== (prior?.revision ?? 0) + 1)
        throw new HarnessError('RECIPE_REVISION', 'A recipe registration must approve the exact next revision');
      recorded = parsed;
      this.store.put('verificationRecipe', parsed.recipeId, owner.threadId, recorded);
      return { recipeId: parsed.recipeId, revision: recorded.revision };
    });
    return recorded;
  }

  observations(threadId?: string): CheckObservationV1[] {
    return storedCheckObservations(this.store, threadId);
  }

  /** External advisory evidence (M07 diagnostics and debug observations):
   * written through the same append-only path as executed checks so
   * task_finish evidence and the verification panel read them with identical
   * freshness semantics. The kind is pinned to 'review-advisory' — advisory
   * records inform review but never satisfy a declared requirement. */
  recordAdvisory(owner: ToolOwner, advisory: Omit<CheckObservationV1, 'checkId' | 'observationKind' | 'owner'>): CheckObservationV1 {
    this.assertEnabled();
    const parsed = checkObservationV1Schema.omit({ checkId: true, observationKind: true, owner: true }).parse(advisory);
    return this.record(owner, { ...parsed, owner, checkId: '', observationKind: 'review-advisory' });
  }

  /** Append-only: an observation is written once and never updated. Freshness
   * is derived per read; history keeps the recorded outcome. */
  private record(owner: ToolOwner, observation: CheckObservationV1): CheckObservationV1 {
    const id = `obs-${randomUUID()}`;
    const stored = { ...observation, checkId: id };
    this.store.internal('checkObservation.recorded', owner.threadId, () => {
      this.store.put('checkObservation', id, owner.threadId, stored);
      return stored;
    });
    return stored;
  }

  /** Run an approved recipe through its fixed phase order. A failed phase
   * prevents START/BROWSER phases; cleanup always runs for processes this
   * recipe launched and is recorded separately. */
  async runRecipe(owner: ToolOwner, request: RecipeExecutionRequest, launcher: VerificationLauncher, probe?: ListenerProbe, control: RecipeExecutionControl = {}): Promise<RecipeExecutionResult> {
    this.assertEnabled();
    const saved = storedVerificationRecipes(this.store, owner.threadId).find(value => value.recipeId === request.recipeId);
    if (!saved) throw new HarnessError('NOT_FOUND', 'Verification recipe is unavailable');
    const recipe = verificationRecipeV1Schema.parse(saved), committedRecipe = recipeDigest(recipe);
    if (recipe.approvedDigest !== committedRecipe) throw new HarnessError('BLOCKED_SOURCE_DRIFT', 'The stored recipe no longer matches its approved digest');
    const executionId = request.executionId ?? `exec-${randomUUID()}`, root = await canonical(recipe.workspaceIdentity.canonicalPath);
    const info = await stat(root, {bigint: true});
    if (!info.isDirectory() || String(info.dev) !== recipe.workspaceIdentity.dev || String(info.ino) !== recipe.workspaceIdentity.ino)
      throw new HarnessError('BLOCKED_SOURCE_DRIFT', 'BLOCKED_SOURCE_DRIFT: the workspace identity no longer matches the approved recipe');
    const assertCurrent = () => {
      const thread = storedVerificationThread(this.store, owner.threadId);
      if (control.signal?.aborted || !observationMatchesThreadOwner({owner}, thread) || thread?.runId !== owner.runId || thread?.epoch !== owner.epoch || this.store.get('archivedThread', owner.threadId))
        throw new HarnessError('CANCELLED_RUN', 'Verification execution owner was cancelled or changed');
      control.assertCurrent?.();
      const current = lstatSync(root, {bigint: true});
      if (!current.isDirectory() || current.isSymbolicLink() || String(current.dev) !== recipe.workspaceIdentity.dev || String(current.ino) !== recipe.workspaceIdentity.ino || digest(this.recipe(recipe.recipeId)) !== digest(recipe))
        throw new HarnessError('BLOCKED_SOURCE_DRIFT', 'BLOCKED_SOURCE_DRIFT: approved workspace or recipe changed');
    };
    assertCurrent();
    const readCut = async () => ({codeDigest: await sourceDigest(root, request.sourceFiles), dependencyDigest: await sourceDigest(root, request.dependencyFiles)});
    const initial = await readCut(); assertCurrent();
    if (control.expectedSource && digest(initial) !== digest(control.expectedSource))
      throw new HarnessError('BLOCKED_SOURCE_DRIFT', 'BLOCKED_SOURCE_DRIFT: source or dependencies changed after exact approval');
    const environment = control.environmentId ?? environmentId(recipe);
    const observations: CheckObservationV1[] = [], cleanupFailures: string[] = [], owned: LaunchedProcess[] = [];
    const artifacts = new VerificationArtifactStore(this.store);
    let outcome: RecipeExecutionResult['outcome'] = 'PASS', closing = false, ready = false, started: LaunchedProcess | undefined;
    let startExit: Awaited<ReturnType<LaunchedProcess['wait']>> | undefined, startError: unknown;
    type PhaseResult = {exitCode: number | null; outcome: RecipeExecutionResult['outcome']; artifactRefs: string[]; detail?: string};
    const errorResult = (error: unknown): PhaseResult => {
      try {assertCurrent();} catch (changed) {error = changed;}
      const code = error instanceof HarnessError ? error.code : '';
      return {exitCode: null, outcome: code === 'CANCELLED_RUN' || code === 'CANCELLED' ? 'CANCELLED' : code === 'VERIFICATION_TIMEOUT' || code === 'VERIFICATION_START_EXITED' ? 'FAIL' : 'BLOCKED', artifactRefs: [], detail: error instanceof Error ? error.message.slice(0, 500) : 'Observed execution is unavailable'};
    };
    const record = (phase: RecipePhase, cut: typeof initial, cwd: string, startedAt: string, result: PhaseResult) => {
      const argv = phase.name === 'BROWSER' && control.browser ? ['browser-checklist', control.browser.checklist.checklistId] : phase.name === 'READINESS' && request.readiness ? ['listener-probe', `http://${request.readiness.host}:${request.readiness.port}${request.readiness.path}`] : phase.name === 'TEARDOWN' ? [] : [phase.executableId, ...phase.argv];
      const observed = this.record(owner, {version: 1, checkId: '', executionId, owner, ...cut, recipeDigest: committedRecipe, environmentId: environment,
        argv, cwdIdentity: cwd, phase: phase.name, startedAt, endedAt: now(), exitCode: result.exitCode, outcome: result.outcome, artifactRefs: result.artifactRefs,
        observationKind: phase.name === 'READINESS' ? 'readiness' : phase.name === 'TEARDOWN' ? 'cleanup' : 'process', ...(result.detail ? {detail: result.detail.slice(0, 2000)} : {})});
      observations.push(observed);
    };
    const captureLog = async (process: LaunchedProcess, guard: () => void): Promise<string[]> => {
      guard(); const log = await process.log(); guard();
      if (typeof log.text !== 'string' || typeof log.truncated !== 'boolean') throw new HarnessError('INVALID_PROCESS_EVIDENCE', 'Observed process log is malformed');
      const prefix = Buffer.from(log.text.slice(0, MAX_LOG_BYTES), 'utf8');
      const text = new TextDecoder('utf-8').decode(prefix.subarray(0, MAX_LOG_BYTES), {stream: true}), bytes = Buffer.from(text, 'utf8');
      return [artifacts.write({owner, executionId, kind: 'LOG', bytes, truncated: log.truncated || bytes.length < Buffer.byteLength(log.text, 'utf8')}).ref];
    };
    const launch = async (phase: RecipePhase, cwd: string, guard: () => void): Promise<LaunchedProcess> => {
      guard();
      const process = await launcher.launch({executableId: phase.executableId, argv: phase.argv, cwd, envRefs: phase.environmentRefs, timeoutMs: phase.timeoutMs});
      if (closing) {await executionDeadline(() => process.terminate(), 15_000); throw new HarnessError('CANCELLED_RUN', 'A late launch was closed after execution stopped');}
      owned.push(process); guard(); return process;
    };
    const recordPhase = async (phase: RecipePhase, run: (cut: typeof initial, cwd: string, guard: () => void, signal: AbortSignal) => Promise<PhaseResult>): Promise<PhaseResult> => {
      let cut = initial, cwd = root, result: PhaseResult;
      const startedAt = now(), phaseStop = new AbortController(), signal = control.signal ? AbortSignal.any([control.signal, phaseStop.signal]) : phaseStop.signal;
      const guard = () => {
        if (closing || signal.aborted) throw new HarnessError('CANCELLED_RUN', 'Verification phase stopped');
        assertCurrent();
        if (phase.name !== 'START' && startExit) throw new HarnessError('VERIFICATION_START_EXITED', 'START process exited while verification was still running');
        if (phase.name !== 'START' && startError) throw new HarnessError('INVALID_PROCESS_EVIDENCE', 'The owned START process state became unavailable');
      };
      try {
        guard(); cut = await readCut(); guard();
        if (digest(cut) !== digest(initial)) throw new HarnessError('BLOCKED_SOURCE_DRIFT', 'BLOCKED_SOURCE_DRIFT: source or dependencies changed before the next phase');
        cwd = await canonical(join(root, ...phase.relativeCwd.split('/'))); guard();
        if (!inside(root, cwd)) throw new HarnessError('CAPABILITY_DENIED', 'A recipe cwd leaves the workspace root');
        result = await executionDeadline(() => run(cut, cwd, guard, signal), phase.timeoutMs, signal); guard();
      } catch (error) {result = errorResult(error);}
      finally {phaseStop.abort();}
      record(phase, cut, cwd, startedAt, result);
      if (result.outcome === 'PASS') {
        try {
          assertCurrent(); const after = await readCut(); assertCurrent();
          if (digest(after) !== digest(cut)) throw new HarnessError('BLOCKED_SOURCE_DRIFT', 'BLOCKED_SOURCE_DRIFT: source or dependencies changed during the observed phase');
        } catch (error) {
          result = errorResult(error);
          if (result.outcome === 'BLOCKED' && !result.detail?.includes('BLOCKED_SOURCE_DRIFT')) result.detail = 'BLOCKED_SOURCE_DRIFT: source evidence became unavailable after execution';
          record(phase, cut, cwd, startedAt, result);
        }
      }
      return result;
    };
    const validTermination = (value: Awaited<ReturnType<LaunchedProcess['wait']>>) => {
      if (!['NONE', 'TIMEOUT', 'CANCELLED', 'SPAWN_ERROR'].includes(value.termination) || value.exitCode !== null && !Number.isSafeInteger(value.exitCode))
        throw new HarnessError('INVALID_PROCESS_EVIDENCE', 'Observed process exit is malformed');
      return value;
    };

    try {
      for (const phase of recipe.phases) {
        if (phase.name === 'TEARDOWN') continue;
        const result = await recordPhase(phase, async (cut, cwd, guard, signal) => {
          if (phase.name === 'READINESS') {
            if (!request.readiness || !probe || !started) return {exitCode: null, outcome: 'BLOCKED', artifactRefs: [], detail: 'No approved readiness endpoint, owned START process or listener probe was supplied'};
            guard(); const check = await probe.probe(request.readiness); guard();
            const tree = await started.tree(); guard();
            if (typeof check.reachable !== 'boolean' || !Array.isArray(tree) || tree.length > 4096 || tree.some(pid => !Number.isSafeInteger(pid) || pid < 1)) throw new HarnessError('INVALID_PROCESS_EVIDENCE', 'Observed listener ownership is malformed');
            if (!check.reachable) return {exitCode: null, outcome: 'FAIL', artifactRefs: [], detail: 'The approved endpoint did not respond'};
            if (check.ownerPid === null || !tree.includes(check.ownerPid)) return {exitCode: null, outcome: 'BLOCKED', artifactRefs: [], detail: 'READINESS_OWNER_UNPROVEN'};
            ready = true; return {exitCode: 0, outcome: 'PASS', artifactRefs: []};
          }
          if (phase.name === 'BROWSER') {
            const browser = control.browser;
            if (!browser || !ready) return {exitCode: null, outcome: 'BLOCKED', artifactRefs: [], detail: 'BROWSER requires the approved checklist, managed browser and successful owned readiness'};
            const result = await runBrowserChecklist(this.store, {owner, executionId, ...browser, digests: {...cut, recipeDigest: committedRecipe, environmentId: environment}, signal, assertCurrent: guard}, this.env);
            observations.push(...result.observations);
            return {exitCode: result.outcome === 'PASS' ? 0 : null, outcome: result.outcome, artifactRefs: [], detail: 'Executed the approved checklist through the owned browser service'};
          }
          const process = await launch(phase, cwd, guard);
          if (phase.name === 'START') {
            started = process;
            const waiting = process.wait().then(value => {startExit = value; return value;}, error => {startError = error; throw error;});
            void waiting.catch(() => {});
            const settled = await settleStart(waiting, Math.min(phase.timeoutMs, START_SETTLE_MS)); guard();
            const artifactRefs = await captureLog(process, guard);
            if (settled === null) return {exitCode: null, outcome: 'PASS', artifactRefs, detail: 'START process stayed alive through the settle window; readiness is proven by the READINESS phase'};
            validTermination(settled);
            return {exitCode: settled.exitCode, outcome: settled.termination === 'CANCELLED' ? 'CANCELLED' : settled.termination === 'SPAWN_ERROR' ? 'BLOCKED' : 'FAIL', artifactRefs, detail: 'START process exited before readiness was proven'};
          }
          const settled = validTermination(await process.wait()); guard();
          const artifactRefs = await captureLog(process, guard);
          return {exitCode: settled.exitCode, outcome: settled.termination === 'CANCELLED' ? 'CANCELLED' : settled.termination === 'SPAWN_ERROR' ? 'BLOCKED' : settled.termination === 'TIMEOUT' || settled.exitCode !== 0 ? 'FAIL' : 'PASS', artifactRefs,
            ...(settled.termination === 'TIMEOUT' ? {detail: 'Phase timed out'} : settled.termination === 'SPAWN_ERROR' ? {detail: 'Launch failed inside the permitted execution environment'} : {})};
        });
        if (result.outcome !== 'PASS') {outcome = result.outcome; break;}
      }
    } finally {
      closing = true;
      const startedAt = now(), results = await Promise.allSettled(owned.map(process => executionDeadline(() => process.terminate(), 15_000)));
      for (const result of results) if (result.status === 'rejected') cleanupFailures.push(result.reason instanceof Error ? result.reason.message.slice(0, 300) : 'Owned process cleanup failed');
      if (control.cleanup) try {await executionDeadline(control.cleanup, 15_000);} catch (error) {cleanupFailures.push(error instanceof Error ? error.message.slice(0, 300) : 'Owned executor cleanup failed');}
      const teardown = recipe.phases.find(phase => phase.name === 'TEARDOWN') ?? {...recipe.phases[0]!, name: 'TEARDOWN' as const};
      if (owned.length || control.cleanup || recipe.phases.some(phase => phase.name === 'TEARDOWN')) {
        try {record(teardown, initial, root, startedAt, {exitCode: cleanupFailures.length ? null : 0, outcome: cleanupFailures.length ? 'FAIL' : 'PASS', artifactRefs: [], ...(cleanupFailures.length ? {detail: cleanupFailures.join('; ')} : {})});}
        catch (error) {cleanupFailures.push(error instanceof Error ? error.message.slice(0, 300) : 'Cleanup evidence could not be recorded');}
      }
    }
    if (cleanupFailures.length && outcome === 'PASS') outcome = 'FAIL';
    if (outcome === 'PASS') {
      try {assertCurrent(); const final = await readCut(); assertCurrent(); if (digest(final) !== digest(initial)) throw new HarnessError('BLOCKED_SOURCE_DRIFT', 'BLOCKED_SOURCE_DRIFT: source or dependencies changed before cleanup settled');}
      catch (error) {const result = errorResult(error); outcome = result.outcome; record({...recipe.phases[0]!, name: 'TEARDOWN'}, initial, root, now(), result);}
    }
    return {executionId, observations, cleanupFailures, outcome};
  }
}
