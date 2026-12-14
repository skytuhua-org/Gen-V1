import { lstat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { join } from 'node:path';
import { HarnessError, type HostCommand } from '../contracts/index.ts';
import {
  workspaceActionEnvelopeSchema,
  workspaceActionOperationSchema,
  workspaceActionOwnerSchema,
  workspaceActionPayloadSchemas,
  createdPullRequestResultSchema,
  undoneCommitResultSchema,
  type WorkspaceActionEnvelope,
  type WorkspaceActionExecution,
  type WorkspaceActionOutcome,
} from '../contracts/workspace-action-outcomes.ts';
import { digest } from '../storage/store.ts';
import { withPathGuard } from '../core/file-access.ts';
import { privateFamilyForBinding, withPrivateGitFamily } from './git-storage.ts';
import type { ProjectTools } from './tools.ts';
import type { GitHubTools } from './github.ts';
import {
  checkedWorkspaceCustodyState,
  invalidWorkspaceCustody,
  storedWorkspaceBinding,
  storedWorkspaceCustodyThread,
  storedWorkspaceCustodyValue,
  storedWorkspaceProject,
  storedWorkspaceProjectRoot,
} from './workspace-custody-state.ts';

interface Intent {
  version: 1;
  command: HostCommand;
  ownerFence: string;
  status: 'prepared' | 'started' | 'confirmed' | 'not-applied';
  result?: unknown;
  reason?: { code: string; message: string; details?: unknown };
  stashEvidence?: { beforeOids?: string[]; beforeConflicts?: string[] };
  /** Cross-process recovery lease: the host instance token that owns the
   * close-out/retry of this envelope generation and the ISO instant that
   * lease expires. Present on every prepared reservation; the lease is the
   * superseded marker — the status itself never lies about write truth. */
  leaseOwner?: string;
  leaseExpiresAt?: string;
}
interface Fence {
  hash: string;
  authority: string;
  projectId: string;
  threadId?: string;
  repo?: string;
  credential?: { path: string; dev: string; ino: string };
}
const hostCommandStateSchema = z.looseObject({
  id: z.string().min(1),
  type: z.string().min(1),
  threadId: z.string().optional(),
  payload: z.record(z.string(), z.unknown()),
});
/** Codes a stash tool only raises before it has written anything; they read
 * as not-applied refusals with their own code/message rather than uncertain. */
const preWriteRefusals = new Set(['REVISION_CHANGED', 'RUN_ACTIVE', 'NOTHING_TO_STASH', 'STASH_CHANGED', 'STASH_WOULD_OVERWRITE']);
/** Bounded replayable receipt for the stash write types: fresh status + the
 * action result (restored/conflicts/dropped/created). */
const stashActionResultSchema = z.strictObject({ status: z.json(), result: z.json() });
const workspaceActionIntentSchema = z.looseObject({
  version: z.literal(1),
  command: hostCommandStateSchema,
  ownerFence: z.string().min(1),
  status: z.enum(['prepared', 'started', 'confirmed', 'not-applied']),
  result: z.unknown().optional(),
  leaseOwner: z.string().min(1).optional(),
  leaseExpiresAt: z.string().min(1).optional(),
  reason: z.strictObject({ code: z.string(), message: z.string(), details: z.unknown().optional() }).optional(),
  stashEvidence: z.strictObject({ beforeOids: z.array(z.string()).optional(), beforeConflicts: z.array(z.string()).optional() }).optional(),
});
const legacyWorkspaceActionSchema = z.looseObject({ command: hostCommandStateSchema.optional() });
const identifier = z.string().regex(/^[a-zA-Z0-9:_.-]{1,200}$/);
const kind = 'workspaceActionOutcome';
const duplicate = () => new HarnessError('DUPLICATE_COMMAND', 'Command ID reused with different content');
const denied = () => new HarnessError('CAPABILITY_DENIED', 'The original action owner or access changed.');

/** Host only. Private intent/results never flow through Store transaction return values. */
export class WorkspaceActionOutcomes {
  /** Recovery lease identity of this host instance. Two app processes share
   * the store but never share a token; the token only proves lease custody,
   * never write authority. */
  private readonly leaseToken = randomUUID();
  private readonly leaseTtlMs: number;
  constructor(
    private readonly projects: ProjectTools,
    private readonly github: GitHubTools,
    options: { leaseTtlMs?: number } = {},
  ) {
    // The lease must outlive the prepared→started window (fence capture and
    // revision validation, seconds even under load) with a wide margin: once
    // a record is started the uncertain-outcome gates fence retries regardless
    // of lease state, so a generous TTL costs nothing but crash-recovery wait.
    this.leaseTtlMs = options.leaseTtlMs ?? 5 * 60_000;
  }
  private leaseExpiry(now: number): string {
    return new Date(now + this.leaseTtlMs).toISOString();
  }
  /** Host-internal cross-process recovery lease acquisition. Atomically — in
   * one store transaction — marks the envelope generation's non-terminal
   * journal record as leased by this host, so exactly one recovery writer
   * across any number of processes can own the close-out and retry of that
   * generation. Returns:
   * - 'acquired': the caller owns the close-out (fresh, re-owned, or expired
   *   lease handoff) and may advance the retry generation;
   * - 'held': another live host owns the lease — refuse with a retry-later
   *   outcome rather than duplicating the write;
   * - 'terminal': the generation reached a confirmed outcome concurrently;
   *   no retry write is needed or permitted;
   * - 'unnecessary': no journal record exists, so no generation close-out is
   *   needed — the atomic reservation inside execute() already serializes
   *   first writers of an envelope id.
   * Never executes, never inspects current diffs; custody mismatches throw
   * like every other journal read. */
  acquireRecoveryLease(projectId: string, threadId: string, id: string): 'acquired' | 'held' | 'terminal' | 'unnecessary' {
    identifier.parse(projectId); identifier.parse(threadId); identifier.parse(id);
    return this.store.internal('project.action.lease', threadId, () => {
      const row = storedWorkspaceCustodyValue(this.store, kind, id);
      if (!row) return 'unnecessary' as const;
      if (row.threadId !== threadId) invalidWorkspaceCustody();
      const intent = checkedWorkspaceCustodyState(workspaceActionIntentSchema, row.value) as Intent;
      if ((intent.command.payload as { projectId?: unknown }).projectId !== projectId) invalidWorkspaceCustody();
      if (intent.status === 'confirmed') return 'terminal' as const;
      const now = Date.now(), expiry = intent.leaseExpiresAt ? Date.parse(intent.leaseExpiresAt) : 0;
      if (intent.leaseOwner && intent.leaseOwner !== this.leaseToken && expiry > now) return 'held' as const;
      this.store.put(kind, id, threadId, { ...intent, leaseOwner: this.leaseToken, leaseExpiresAt: this.leaseExpiry(now) });
      return 'acquired' as const;
    }) as 'acquired' | 'held' | 'terminal' | 'unnecessary';
  }
  /** Host-internal lease release: only the owning host instance can release,
   * and only while its lease is still live. Handoff after release is
   * immediate; handoff after expiry needs no release. */
  releaseRecoveryLease(projectId: string, threadId: string, id: string): boolean {
    identifier.parse(projectId); identifier.parse(threadId); identifier.parse(id);
    return this.store.internal('project.action.lease.release', threadId, () => {
      const row = storedWorkspaceCustodyValue(this.store, kind, id);
      if (!row) return false;
      if (row.threadId !== threadId) invalidWorkspaceCustody();
      const intent = checkedWorkspaceCustodyState(workspaceActionIntentSchema, row.value) as Intent;
      if ((intent.command.payload as { projectId?: unknown }).projectId !== projectId) invalidWorkspaceCustody();
      if (intent.leaseOwner !== this.leaseToken) return false;
      const released: Intent = { ...intent };
      delete released.leaseOwner;
      delete released.leaseExpiresAt;
      this.store.put(kind, id, threadId, released);
      return true;
    }) as boolean;
  }
  private get store() {
    return this.projects.store;
  }
  private command(projectId: string, input: WorkspaceActionEnvelope): HostCommand {
    return { ...input, type: 'project.' + input.type, payload: { ...input.payload, projectId } };
  }
  private read(command: HostCommand): Intent | null {
    const expectedCustody = command.threadId ?? null;
    const row = storedWorkspaceCustodyValue(this.store, kind, command.id);
    const intent = row ? checkedWorkspaceCustodyState(workspaceActionIntentSchema, row.value) as Intent : null;
    if (intent && digest(intent.command) !== digest(command)) throw duplicate();
    if (row && row.threadId !== expectedCustody) invalidWorkspaceCustody();
    const legacyRow = storedWorkspaceCustodyValue(this.store, 'workspaceAction', command.id);
    const legacy = legacyRow ? checkedWorkspaceCustodyState(legacyWorkspaceActionSchema, legacyRow.value) : null;
    if (legacy?.command && digest(legacy.command) !== digest(command)) throw duplicate();
    if (legacyRow && legacyRow.threadId !== expectedCustody) invalidWorkspaceCustody();
    this.store.receipt(command); // Also reject collisions with commands outside this helper.
    return intent;
  }
  /** Synchronous canonical identity, including the thread's selection and existing ABA epoch.
   * Do not use global Store sequence: unrelated owners may change during an action. */
  private authority(projectId: string, threadId?: string): string {
    const project = storedWorkspaceProject(this.store, projectId),
      thread = threadId ? storedWorkspaceCustodyThread(this.store, threadId) : null,
      workspace = thread?.workspaceId ? storedWorkspaceBinding(this.store, thread.workspaceId) : null,
      root = storedWorkspaceProjectRoot(this.store, projectId);
    if (
      !project ||
      project.id !== projectId ||
      project.authority.kind !== 'local' ||
      !root ||
      !thread ||
      thread.id !== threadId ||
      thread.projectId !== projectId ||
      thread.kind === 'delegate' ||
      !workspace ||
      workspace.id !== thread.workspaceId ||
      workspace.threadId !== threadId ||
      workspace.projectId !== projectId
    )
      throw denied();
    const family = privateFamilyForBinding(this.store, workspace);
    if (!family) throw denied();
    return digest({
      authority: project.authority,
      root,
      workspace,
      family: family.privateFamily,
      thread: { id: thread.id, projectId: thread.projectId, workspaceId: thread.workspaceId, kind: thread.kind, epoch: thread.epoch },
    });
  }
  private current(fence: Fence): boolean {
    try {
      return this.authority(fence.projectId, fence.threadId) === fence.authority;
    } catch {
      return false;
    }
  }
  private fence(projectId: string, input: WorkspaceActionEnvelope): Promise<Fence> {
    return this.withFence(projectId, input, (fence) => fence);
  }
  private async withFence<T>(projectId: string, input: WorkspaceActionEnvelope, publish: (fence: Fence) => T): Promise<T> {
    // Capture before binding(), which itself awaits filesystem identity checks.
    const authority = this.authority(projectId, input.threadId);
    const binding = await this.projects.binding(projectId, input.threadId),
      workspace = binding.workspace;
    if (!workspace) throw denied();
    const family = privateFamilyForBinding(this.store, workspace);
    if (!family) throw denied();
    await withPrivateGitFamily(family, new AbortController().signal, async () => {});
    let repo: string | undefined, credential: Fence['credential'];
    const finish = (account?: string) => {
      const fence: Fence = {
        authority,
        projectId,
        threadId: input.threadId,
        hash: digest({
          profile: this.store.dataDir,
          projectId,
          threadId: input.threadId ?? null,
          authority: binding.project.authority,
          owner: authority,
          path: binding.path,
          workspace,
          root: storedWorkspaceProjectRoot(this.store, projectId),
          family: family.privateFamily,
          repo: repo ?? null,
          account: account ?? null,
          credential: credential ?? null,
        }),
        repo,
        credential,
      };
      if (!this.current(fence)) throw denied();
      return publish(fence);
    };
    if (input.type === 'review-pr' || input.type === 'create-pr') {
      repo = (await this.github.repo(projectId, input.threadId)).repo;
      if (input.payload.repo !== undefined && input.payload.repo !== repo) throw denied();
      const path = join(this.store.dataDir, 'github', 'credentials.json'),
        info = await lstat(path, { bigint: true });
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n) throw denied();
      credential = { path, dev: String(info.dev), ino: String(info.ino) };
      const value = await withPathGuard([{ ...credential, leaf: true, readOnly: true }], new AbortController().signal, async () =>
        finish(digest(await this.github.auth.token())),
      );
      // Guard release can await too; never return a projection for a changed owner.
      if (this.authority(projectId, input.threadId) !== authority) throw denied();
      return value;
    }
    return finish();
  }
  private result(command: HostCommand, intent: Intent | null, fence: Fence): WorkspaceActionExecution {
    if (!this.current(fence)) return { state: 'revoked' };
    if (!intent) {
      if (command.type !== 'project.create-pr') return {state:'uncertain'};
      const receipt = this.store.receipt(command), created = createdPullRequestResultSchema.safeParse(receipt?.result);
      return command.type === 'project.create-pr' && receipt && created.success && created.data.repo === fence.repo && created.data.head === command.payload.head && created.data.revision === command.payload.revision ? {state:'confirmed',receipt} : {state:'uncertain'};
    }
    if (intent.version !== 1 || intent.ownerFence !== fence.hash) return { state: 'revoked' };
    if (intent.status === 'not-applied') return { state: 'not-applied', ...(intent.reason ? { reason: intent.reason } : {}) };
    if (intent.status === 'confirmed') {
      const receipt = this.store.receipt(command),
        summary = receipt?.result;
      // Only our bounded summary is replayable; never return a legacy/private tool result.
      try { if (receipt && digest(summary) === digest(this.receiptResult(command, 'confirmed', intent.result, fence.repo))) return { state: 'confirmed', receipt }; } catch { return {state:'uncertain'}; }
      if (receipt && digest(summary) === digest(this.summary(command, 'revoked'))) return { state: 'revoked' };
    }
    return { state: 'uncertain' };
  }
  private summary(command: HostCommand, state: WorkspaceActionOutcome['state']) {
    return { operationId: command.id, operation: command.type.slice('project.'.length), state };
  }
  /** T04 recovery: classify a stash intent left 'started' by process loss using
   * readback evidence. push: top-entry readback against the pre-op reflog;
   * drop: oid absence; pop: oid absence plus unmerged paths; apply: only
   * unmerged-path proof. Anything ambiguous stays 'started' (reads uncertain). */
  private async classifyStashStarted(projectId: string, input: WorkspaceActionEnvelope, command: HostCommand, intent: Intent): Promise<void> {
    if (!command.type.startsWith('project.stash-') || intent.status !== 'started') return;
    const type = command.type.slice('project.'.length), payload = input.payload as { oid?: string; message?: string };
    try {
      const list = await this.projects.stashList(projectId, input.threadId), entries = list.entries, unmerged = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
      let verdict: 'confirmed' | 'not-applied' | undefined, result: unknown;
      if (type === 'stash-push') {
        const before = intent.stashEvidence?.beforeOids ?? [], top = entries[0], message = payload.message?.trim();
        if (top && !before.includes(top.oid) && top.message === message) { verdict = 'confirmed'; result = { created: top }; }
        else if (!top || before.includes(top.oid)) verdict = 'not-applied';
      } else if (type === 'stash-drop') {
        if (!entries.some((entry) => entry.oid === payload.oid) && list.total <= entries.length) { verdict = 'confirmed'; result = { dropped: true }; }
      } else {
        const status = await this.projects.gitStatus(projectId, input.threadId), conflicts = status.files.filter((file) => unmerged.has(file.index + file.worktree)).map((file) => file.path);
        // Absence proofs require the complete reflog: beyond the detail cap an
        // unseen oid is not a dropped oid. Conflict proofs require conflicts
        // that did not exist before the write: pre-existing unmerged paths
        // would otherwise bless a pop/apply that never ran.
        const complete = list.total <= entries.length, before = new Set(intent.stashEvidence?.beforeConflicts ?? []);
        const fresh = conflicts.filter((path) => !before.has(path));
        const present = entries.some((entry) => entry.oid === payload.oid);
        if (type === 'stash-pop') {
          if (!present && complete && conflicts.length === 0) { verdict = 'confirmed'; result = { restored: 'clean', conflicts: [], dropped: true }; }
          else if (present && fresh.length > 0) { verdict = 'confirmed'; result = { restored: 'conflicts', conflicts, dropped: false }; }
        } else if (type === 'stash-apply' && fresh.length > 0) {
          verdict = 'confirmed'; result = { restored: 'conflicts', conflicts, dropped: false };
        }
      }
      if (!verdict) return;
      const status = await this.projects.gitStatus(projectId, input.threadId);
      const recovered = { status, result };
      const writeRecovery = () => {
        const current = this.read(command);
        if (!current || current.status !== 'started' || current.ownerFence !== intent.ownerFence) throw denied();
        if (verdict === 'confirmed') {
          this.store.put(kind, input.id, input.threadId ?? null, { ...current, status: 'confirmed', result: recovered });
          return this.receiptResult(command, 'confirmed', recovered);
        }
        this.store.put(kind, input.id, input.threadId ?? null, { ...current, status: 'not-applied' });
        return this.summary(command, 'not-applied');
      };
      if (verdict === 'confirmed') this.store.command(command, writeRecovery);
      else this.store.internal('project.action.recovered', input.threadId ?? null, writeRecovery);
    } catch { /* Readback is best effort; an unreadable worktree stays uncertain. */ }
  }
  private receiptResult(command: HostCommand, state: WorkspaceActionOutcome['state'], result: unknown, repo?: string) {
    if (state === 'confirmed' && command.type.startsWith('project.stash-')) {
      const stash = stashActionResultSchema.parse(result);
      return { ...this.summary(command, state), status: stash.status, result: stash.result };
    }
    if (command.type === 'project.undo' && state === 'confirmed') {
      const undone = undoneCommitResultSchema.parse((result as { undo?: unknown })?.undo);
      if (undone.undoneHead !== command.payload.expectedHead) throw denied();
      return undone;
    }
    if (command.type !== 'project.create-pr' || state !== 'confirmed') return this.summary(command, state);
    const created = createdPullRequestResultSchema.parse(result);
    if (created.repo !== repo || created.head !== command.payload.head || created.revision !== command.payload.revision) throw denied();
    return created;
  }
  async execute(projectId: string, raw: unknown): Promise<WorkspaceActionExecution> {
    workspaceActionOwnerSchema.shape.projectId.parse(projectId);
    const input = workspaceActionEnvelopeSchema.parse(raw);
    workspaceActionPayloadSchemas[input.type].parse(input.payload);
    const command = this.command(projectId, input);
    this.read(command);
    let fence: Fence;
    try {
      fence = await this.fence(projectId, input);
    } catch {
      return { state: 'revoked' };
    }
    if (!this.current(fence)) return { state: 'revoked' };
    const existing = this.read(command);
    if (existing || input.type === 'create-pr' && this.store.receipt(command)) {
      if (existing?.status === 'started') await this.classifyStashStarted(projectId, input, command, existing);
      try {
        const result = await this.withFence(projectId, input, (fresh) => {
          const current = this.read(command);
          return fresh.hash === fence.hash ? this.result(command, current, fresh) : ({ state: 'revoked' } as const);
        });
        return this.current(fence) ? result : { state: 'revoked' };
      } catch (error) {
        if (error instanceof HarnessError && error.code === 'DUPLICATE_COMMAND') throw error;
        return { state: 'revoked' };
      }
    }
    if (storedWorkspaceCustodyValue(this.store, 'workspaceAction', input.id) || this.store.receipt(command)) return { state: 'uncertain' };
    let reserved = false;
    this.store.internal('project.action.prepared', input.threadId ?? null, () => {
      if (!this.read(command) && !storedWorkspaceCustodyValue(this.store, 'workspaceAction', input.id) && !this.store.receipt(command)) {
        this.store.put(kind, input.id, input.threadId ?? null, {
          version: 1,
          command,
          ownerFence: fence.hash,
          status: 'prepared',
          // The reserving host owns this generation's close-out from the
          // first durable instant: a concurrent cross-process recovery that
          // reads the prepared record cannot inflate the retry generation
          // while this write is still inside its pre-write window.
          leaseOwner: this.leaseToken,
          leaseExpiresAt: this.leaseExpiry(Date.now()),
        } satisfies Intent);
        reserved = true;
      }
      return this.summary(command, 'uncertain');
    });
    if (!reserved) {
      const current = this.read(command);
      return current ? this.result(command, current, fence) : { state: 'uncertain' };
    }
    let started = false;
    let stashEvidence: { beforeOids?: string[]; beforeConflicts?: string[] } | undefined;
    try {
      const write = async () => {
        if ((await this.fence(projectId, input)).hash !== fence.hash || !this.current(fence)) throw denied();
        const payload = workspaceActionPayloadSchemas[input.type].parse(input.payload);
        if (input.type !== 'review-pr') {
          const current = await this.projects.gitStatus(projectId, input.threadId);
          // Fetch reviews the sync state only; its payload head is advisory and the preflight skips it.
          if ((input.type === 'create-pr' ? input.payload.head : input.type === 'fetch' ? current.head : input.payload.expectedHead) !== current.head || payload.revision !== current.revision)
            throw new HarnessError('REVISION_CHANGED', 'The reviewed changes are out of date.');
        }
        const beginWrite = () => {
          if (!this.current(fence)) throw denied();
          if (!started) this.store.internal('project.action.started', input.threadId ?? null, () => {
            const current = this.read(command);
            if (!current || current.status !== 'prepared' || current.ownerFence !== fence.hash) throw denied();
            this.store.put(kind, input.id, input.threadId ?? null, { ...current, status: 'started', ...(stashEvidence ? { stashEvidence } : {}) });
            return this.summary(command, 'uncertain');
          });
          started = true;
          if (!this.current(fence)) throw denied(); // Store subscribers run before internal() returns.
        };
        // Recovery evidence (T04): a push's before-state is the pre-op reflog;
        // the top-entry readback can then prove whether the push landed. Other
        // stash types carry their target oid in the payload already.
        if (input.type === 'stash-push') {
          try { stashEvidence = { beforeOids: (await this.projects.stashList(projectId, input.threadId)).entries.map((entry) => entry.oid) }; } catch { /* Best effort: recovery degrades to uncertain without it. */ }
        }
        if (input.type === 'stash-apply' || input.type === 'stash-pop') {
          try {
            const pre = await this.projects.gitStatus(projectId, input.threadId), xy = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
            stashEvidence = { ...(stashEvidence ?? {}), beforeConflicts: pre.files.filter((file) => xy.has(file.index + file.worktree)).map((file) => file.path) };
          } catch { /* Best effort: conflict confirmation degrades to uncertain without it. */ }
        }
        if (input.type !== 'create-pr' && input.type !== 'undo' && input.type !== 'fetch' && input.type !== 'pull') beginWrite();
        let result: unknown;
        if (input.type === 'review-pr') result = await this.github.review(projectId, input.threadId, input.payload);
        else if (input.type === 'create-pr') result = await this.github.create(projectId, input.threadId, input.payload, beginWrite);
        else if (input.type === 'fetch') result = await this.github.fetch(projectId, input.threadId, beginWrite);
        else if (input.type === 'pull') result = await this.github.pull(projectId, input.threadId, input.payload as {revision:string;expectedHead:string}, beginWrite);
        else result = await this.projects.gitAction(projectId, input.threadId, { type: input.type, ...payload, operationId: command.id }, input.type === 'undo' ? beginWrite : undefined);
        let fresh: Fence | undefined;
        try {
          fresh = await this.fence(projectId, input);
        } catch {
          /* Known write evidence still belongs to the original intent. */
        }
        this.store.command(command, () => {
          const current = this.read(command);
          if (!current || current.status !== 'started' || current.ownerFence !== fence.hash) throw denied();
          // A completed tool result is historical truth, even when access was revoked.
          // Only publish a current-owner confirmation while the admitted fence still holds.
          this.store.put(kind, input.id, input.threadId ?? null, { ...current, status: 'confirmed', result });
          return this.receiptResult(command, fresh?.hash === fence.hash && this.current(fence) ? 'confirmed' : 'revoked', result, fence.repo);
        });
        const current = this.read(command);
        return current ? this.result(command, current, fence) : ({ state: 'uncertain' } as const);
      };
      // Pin the actual profile credential through tool awaits, final account read and outcome commit.
      const result = fence.credential
        ? await withPathGuard([{ ...fence.credential, leaf: true, readOnly: true }], new AbortController().signal, write)
        : await write();
      return this.current(fence) ? result : { state: 'revoked' };
    } catch (error) {
      // Provably pre-write refusals (auth negotiation fails before any ref update) may roll a 'started' marker back to not-applied and surface the real error code.
      const postWriteRunRace = error instanceof HarnessError && error.code === 'RUN_ACTIVE' && typeof error.details === 'object' && error.details !== null && (error.details as { writeStarted?: unknown }).writeStarted === true;
      const refused = !postWriteRunRace && error instanceof HarnessError && (error.code === 'GITHUB_AUTH_REQUIRED' || command.type.startsWith('project.stash-') && preWriteRefusals.has(error.code));
      const stashRefusal = refused && command.type.startsWith('project.stash-') && error instanceof HarnessError
        ? { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) }
        : undefined;
      // R08/R16: the commit secret-scan gate provably runs before any git write
      // (the scan of verified bytes precedes beforeWrite and the commit itself in
      // gitAction), so its refusals stay pre-write even though beginWrite already
      // ran for the ordinary commit path. Without this the generic 'started'
      // branch below returns uncertain and the finding sheet can never surface.
      const secretRefused = error instanceof HarnessError && (error.code === 'SECRET_DETECTED' || error.code === 'SECRET_APPROVAL_INVALID' || error.code === 'SECRET_SCAN_FAILED');
      const preWrite = refused || secretRefused;
      if (started && !preWrite) {
        // The outcome is genuinely uncertain, but the refusal class that fired
        // before dying is evidence the user can act on. Only the class is safe
        // to carry: error messages and details can embed child diagnostics that
        // were never screened for credentials, so the message stays fixed copy.
        if (error instanceof HarnessError) return { state: 'uncertain', reason: { code: error.code, message: 'The write was interrupted before its outcome could be confirmed. Inspect before retrying.' } };
        return { state: 'uncertain' };
      }
      // This invocation owns the reservation and has never entered a write tool.
      try {
        this.store.internal('project.action.not-applied', input.threadId ?? null, () => {
          const current = this.read(command);
          if (!current || current.ownerFence !== fence.hash || (preWrite ? current.status !== 'prepared' && current.status !== 'started' : current.status !== 'prepared')) throw denied();
          this.store.put(kind, input.id, input.threadId ?? null, { ...current, status: 'not-applied', ...(stashRefusal ? { reason: stashRefusal } : {}) });
          return this.summary(command, this.current(fence) ? 'not-applied' : 'revoked');
        });
      } catch {
        return { state: 'uncertain' };
      }
      if (refused && !stashRefusal) throw error;
      // R08/R16: secret-scan refusals surface their real code and masked
      // details so the route can answer 409 with the finding sheet payload.
      const secretReason = error instanceof HarnessError && (error.code === 'SECRET_DETECTED' || error.code === 'SECRET_APPROVAL_INVALID' || error.code === 'SECRET_SCAN_FAILED')
        ? { code: error.code, message: error.message, details: error.details }
        : undefined;
      const state = this.current(fence) ? ('not-applied' as const) : ('revoked' as const);
      // A revoked caller no longer has workspace access: surface the state
      // without the scan details, which belong to the workspace they left.
      if (secretReason && state === 'not-applied') return { state, reason: secretReason };
      return stashRefusal && state === 'not-applied' ? { state, reason: stashRefusal } : { state };
    }
  }
  /** Host-internal read-only journal lookup by command id. Never writes, never
   * executes, never inspects current diffs. Callers in the host trust domain
   * (publish recovery) use the journaled command itself, so no digest input is
   * needed; custody mismatches throw like every other journal read. */
  journaled(projectId: string, threadId: string, id: string): { status: 'prepared' | 'started' | 'confirmed' | 'not-applied'; type: string; revision?: string; result?: unknown; leaseOwner?: string; leaseExpiresAt?: string } | null {
    identifier.parse(projectId); identifier.parse(threadId); identifier.parse(id);
    const row = storedWorkspaceCustodyValue(this.store, kind, id);
    if (!row) return null;
    if (row.threadId !== threadId) invalidWorkspaceCustody();
    const intent = checkedWorkspaceCustodyState(workspaceActionIntentSchema, row.value) as Intent;
    if ((intent.command.payload as { projectId?: unknown }).projectId !== projectId) invalidWorkspaceCustody();
    const payloadRevision = (intent.command.payload as { revision?: unknown }).revision;
    return { status: intent.status, type: intent.command.type, ...(typeof payloadRevision === 'string' ? { revision: payloadRevision } : {}), ...(intent.result === undefined ? {} : { result: intent.result }), ...(intent.leaseOwner === undefined ? {} : { leaseOwner: intent.leaseOwner }), ...(intent.leaseExpiresAt === undefined ? {} : { leaseExpiresAt: intent.leaseExpiresAt }) };
  }

  /** Read only: no commands, retries, current diff inspection, or remote review searches. */
  async inspect(raw: unknown): Promise<WorkspaceActionOutcome> {
    const operation = workspaceActionOperationSchema.parse(raw),
      owner = operation.selection.owner;
    const input: WorkspaceActionEnvelope = {
      id: operation.operationId,
      type: operation.operation,
      payload: operation.payload,
      ...(owner.threadId === undefined ? {} : { threadId: owner.threadId }),
    };
    const command = this.command(owner.projectId, input);
    this.read(command);
    const payload = workspaceActionPayloadSchemas[input.type].safeParse(input.payload);
    if (!payload.success) return { state: 'uncertain' };
    const p = input.payload,
      comparison = operation.comparison,
      target = operation.selection.target,
      action = operation.action;
    if (
      p.revision !== action.revision ||
      (input.type === 'review-pr' || input.type === 'create-pr' ? p.head : input.type === 'fetch' ? action.head : p.expectedHead) !== action.head ||
      comparison.headOid !== action.head
    )
      return { state: 'uncertain' };
    if (input.type === 'review-pr') {
      if (
        comparison.kind !== 'pull-request' ||
        target.kind !== 'pull-request' ||
        comparison.repo !== target.repo ||
        comparison.number !== target.number ||
        p.number !== target.number
      )
        return { state: 'uncertain' };
    } else if (
      comparison.kind !== 'local' ||
      target.kind !== 'local' ||
      comparison.scope !== target.scope ||
      comparison.branch !== action.branch
    )
      return { state: 'uncertain' };
    let captured: Fence | undefined;
    try {
      const result = await this.withFence(owner.projectId, input, (fence) => {
        captured = fence;
        if (target.kind === 'pull-request' && target.repo !== fence.repo) return { state: 'revoked' } as const;
        const current = this.read(command);
        return { state: this.result(command, current, fence).state };
      });
      return captured && this.current(captured) ? result : { state: 'revoked' };
    } catch (error) {
      if (error instanceof HarnessError && error.code === 'DUPLICATE_COMMAND') throw error;
      return { state: 'revoked' };
    }
  }
}
