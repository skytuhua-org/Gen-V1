import { z } from 'zod';
import { HarnessError, type DataRecord, type Thread } from '../contracts/index.ts';
import {
  PUBLISH_LIMITS,
  publishDraftV1Schema,
  publishRequestV1Schema,
  publishOperationV1Schema,
  type PublishDraftV1,
  type PublishFile,
  type PublishOperationV1,
  type PublishStep,
} from '../contracts/workspace-publish.ts';
import { createdPullRequestResultSchema } from '../contracts/workspace-action-outcomes.ts';
import { registeredCapabilityFlags, type CapabilityFlagKey } from '../core/capability-flags.ts';
import { digest, type Store } from '../storage/store.ts';
import { durableStateRow, durableStateRows } from '../storage/durable-rows.ts';
import { planDataId, PlanRecordSchema } from '../contracts/planning.ts';
import type { ProjectTools } from './tools.ts';
import type { GitHubTools } from './github.ts';
import type { WorkspaceActionOutcomes } from './action-outcomes.ts';
import { checkedWorkspaceCustodyState, storedWorkspaceCustodyThread } from './workspace-custody-state.ts';

const kind = 'workspacePublish';
const publishDataRecordSchema = z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().positive(), provenance: z.string().min(1), createdAt: z.string().min(1).optional(), value: z.unknown() });

function invalidPublishState(): never {
  throw new HarnessError('WORKSPACE_PUBLISH_STORE_INVALID', 'Durable workspace publish state is invalid.');
}
const publishRows = (store: Store, rowKind: string, threadId?: string) =>
  durableStateRows(store, rowKind, invalidPublishState, threadId === undefined ? {} : { threadId });
const publishRow = (store: Store, rowKind: string, id: string) =>
  durableStateRow(store, rowKind, id, invalidPublishState);
function checkedPublishOperation(value: unknown, id: string, custodyThreadId: string | null): PublishOperationV1 {
  const parsed = publishOperationV1Schema.safeParse(value);
  if (!parsed.success || parsed.data.id !== id || parsed.data.owner.threadId !== custodyThreadId) invalidPublishState();
  return parsed.data;
}
function storedPublishOperation(store: Store, id: string): PublishOperationV1 | null {
  const row = publishRow(store, kind, id);
  return row === null ? null : checkedPublishOperation(row.value, id, row.threadId);
}
function storedPublishOperations(store: Store, threadId: string): PublishOperationV1[] {
  return publishRows(store, kind, threadId).map(row => checkedPublishOperation(row.value, row.id, row.threadId));
}
// A confirmed stage outcome result is the post-stage git status; its revision
// is the exact index state the stage write left behind.
function postStageEvidenceRevision(result: unknown): string | undefined {
  const revision = (result as { revision?: unknown } | null | undefined)?.revision;
  return typeof revision === 'string' ? revision : undefined;
}

const identifier = z.string().regex(/^[a-zA-Z0-9:_.-]{1,200}$/);
const duplicate = () => new HarnessError('DUPLICATE_COMMAND', 'Command ID reused with different content');
const step = (state: PublishStep['state'], extra: Partial<PublishStep> = {}): PublishStep => ({ state, at: new Date().toISOString(), ...extra });
const codePoints = (value: string) => [...value];
const subjectFrom = (title: string) => {
  const clean = title.replace(/[\r\n\t]+/g, ' ').trim();
  const clipped = codePoints(clean).slice(0, PUBLISH_LIMITS.subjectLength).join('').trimEnd();
  return clipped || 'Publish managed workspace changes';
};

/** Durable commit → push → draft-PR pipeline behind workspace.publishV1.
 * Steps are delegated to WorkspaceActionOutcomes; this service only orders
 * them, records per-step state, and never retries an uncertain outcome. */
export class PublishService {
  constructor(
    private readonly projects: ProjectTools,
    private readonly github: GitHubTools,
    private readonly outcomes: WorkspaceActionOutcomes,
    private readonly flagEnabled: () => boolean = PublishService.publishV1Enabled,
  ) {}
  private get store() {
    return this.projects.store;
  }
  /** Snapshot lookup stays correct while #1270's flag registration is pending: unregistered means off. */
  static publishV1Enabled() {
    return registeredCapabilityFlags()['workspace.publishV1' as CapabilityFlagKey] === true;
  }
  private enabled() {
    return this.flagEnabled();
  }
  private requireEnabled() {
    if (!this.enabled()) throw new HarnessError('CAPABILITY_DENIED', 'Workspace publishing is disabled.');
  }

  async draft(projectId: string, threadId: string): Promise<PublishDraftV1> {
    this.requireEnabled();
    identifier.parse(projectId); identifier.parse(threadId);
    const status = await this.projects.gitStatus(projectId, threadId);
    if (status.gitWrite !== true) throw new HarnessError('PROJECT_READ_ONLY', 'Publishing requires a writable managed working copy.');
    const thread = this.thread(projectId, threadId);
    const { base, note } = await this.github.defaultBranch(projectId, threadId);
    const files: PublishFile[] = status.files.map((file) => ({ path: file.path, added: file.added, removed: file.removed, untracked: file.untracked }));
    const subject = subjectFrom(thread.title);
    return publishDraftV1Schema.parse({
      version: 1,
      projectId,
      threadId,
      branch: status.branch,
      head: status.head,
      revision: status.revision,
      base,
      ...(note ? { baseNote: note } : {}),
      files,
      commitMessage: subject,
      title: subject,
      body: this.body(thread, status.branch, files),
    });
  }

  private thread(projectId: string, threadId: string): Thread {
    const thread = storedWorkspaceCustodyThread(this.store, threadId);
    if (!thread || thread.id !== threadId || thread.projectId !== projectId || thread.kind === 'delegate')
      throw new HarnessError('NOT_FOUND', 'The publish thread is unavailable.');
    return thread;
  }

  private planSteps(threadId: string) {
    const id = planDataId(threadId), row = publishRow(this.store, 'data', id);
    if (!row) return [];
    const record = checkedWorkspaceCustodyState(publishDataRecordSchema, row.value) as DataRecord;
    if (record.id !== id || record.threadId !== threadId || row.threadId !== threadId) invalidPublishState();
    const parsed = PlanRecordSchema.safeParse(record.value);
    return parsed.success ? parsed.data.steps : [];
  }

  private body(thread: Thread, branch: string, files: PublishFile[]): string {
    const lines = [
      `Publish the reviewed managed workspace changes on \`${branch}\`.`,
      '',
      '## Changed files',
      ...(files.length
        ? files.map((file) => {
            const counts = file.untracked
              ? 'untracked'
              : file.added === null || file.removed === null
                ? 'binary'
                : `+${file.added}/-${file.removed}`;
            return `- \`${file.path}\` (${counts})`;
          })
        : ['- No working-copy changes; publishes the existing branch head.']),
      '',
      `Created from Gen V1 thread ${thread.title}`,
    ];
    const steps = this.planSteps(thread.id);
    if (steps.length) lines.push('', '## Plan', ...steps.map((item) => `- ${item.status}: ${item.title}`));
    return lines.join('\n');
  }

  async read(projectId: string, threadId: string): Promise<PublishOperationV1 | null> {
    this.requireEnabled();
    identifier.parse(projectId); identifier.parse(threadId);
    const operations = storedPublishOperations(this.store, threadId)
      .filter((item) => item.owner.projectId === projectId && item.owner.threadId === threadId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return operations[0] ?? null;
  }

  private saved(operation: PublishOperationV1): PublishOperationV1 {
    this.store.internal('project.publish.step', operation.owner.threadId, () => {
      this.store.put(kind, operation.id, operation.owner.threadId, operation);
      return operation;
    });
    return operation;
  }

  private setStep(operation: PublishOperationV1, name: keyof PublishOperationV1['steps'], value: PublishStep) {
    operation.steps[name] = value;
    return this.saved(operation);
  }

  private stepFrom(outcome: { state: 'confirmed' | 'not-applied' | 'uncertain' | 'revoked'; reason?: { code: string; message: string } }, receiptId?: string): PublishStep {
    if (outcome.state === 'confirmed') return step('confirmed', { receiptId });
    if (outcome.state === 'not-applied') return step('not-applied');
    if (outcome.state === 'revoked') return step('uncertain', { error: { code: 'CAPABILITY_DENIED', message: 'The publish owner or access changed while the step ran.' } });
    // The uncertain step carries the underlying cause class when the dying
    // write recorded one, so the recovery surface can say what interrupted it.
    return step('uncertain', { error: outcome.reason ?? { code: 'ACTION_UNCERTAIN', message: 'The step outcome is uncertain. Inspect before retrying.' } });
  }

  /** Envelope id for a write attempt: a journal record that is not confirmed
   * makes same-id re-execution replay the sticky state or collide with the
   * moved working copy, so the retry advances the generation lazily, after every
   * journal read for the current generation already happened. Advancing the
   * generation requires the cross-process recovery lease on the closing
   * generation: without it a concurrent resumer in another process inflates
   * generations past each other and both attempts execute their writes.
   * Returns null when another live host owns the close-out — the caller must
   * refuse with a retry-later outcome rather than duplicating the write. */
  private writeId(operation: PublishOperationV1, action: 'stage' | 'commit' | 'pr'): string | null {
    const record = this.outcomes.journaled(operation.owner.projectId, operation.owner.threadId, this.envelopeId(operation, action));
    if (record && record.status !== 'confirmed') {
      // 'terminal' means the generation confirmed concurrently: no retry write
      // is needed either, and the next pass adopts the journal truth.
      if (this.outcomes.acquireRecoveryLease(operation.owner.projectId, operation.owner.threadId, this.envelopeId(operation, action)) !== 'acquired') return null;
      const attempts = { ...(operation.attempts ?? {}) } as NonNullable<PublishOperationV1['attempts']>;
      attempts[action] = (attempts[action] ?? 1) + 1;
      operation.attempts = attempts;
      this.saved(operation);
    }
    return this.envelopeId(operation, action);
  }

  /** Deterministic outcome envelope id for the operation's current retry generation. */
  private envelopeId(operation: PublishOperationV1, action: 'stage' | 'commit' | 'pr'): string {
    const attempt = operation.attempts?.[action] ?? 1;
    return operation.request.id + ':' + action + (attempt > 1 ? ':r' + attempt : '');
  }

  /** Journal-derived resolution of one envelope: absent/prepared prove the write
   * never began (writes only start after the started marker), started stays
   * genuinely uncertain, and terminal journal states echo through. */
  private resolveEnvelope(projectId: string, threadId: string, id: string): 'confirmed' | 'not-applied' | 'uncertain' {
    const record = this.outcomes.journaled(projectId, threadId, id);
    if (!record) return 'not-applied';
    if (record.status === 'confirmed') return 'confirmed';
    if (record.status === 'not-applied' || record.status === 'prepared') return 'not-applied';
    return 'uncertain';
  }

  /** The confirmed commit outcome result is the post-commit git status; its
   * head is the produced-publish fence. Missing or malformed evidence must
   * never adopt a headless confirmation, or later unreviewed commits would
   * pass the resume validation unfenced. */
  private recoveredCommitHead(record: { result?: unknown } | null): string | undefined {
    const head = (record?.result as { head?: unknown } | undefined)?.head;
    return typeof head === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head) ? head : undefined;
  }

  /** External ground-truth resolution for steps the journal cannot narrate.
   * Every rule is an exact proof — a commit is atomic at the ref update, a
   * missing remote ref proves no push landed, and the provider API is the PR
   * write truth. Anything less than proof leaves the step uncertain (R9).
   * Read-only: probes never write workspace, remote, or provider state. */
  private async probeResolve(projectId: string, threadId: string, operation: PublishOperationV1): Promise<boolean> {
    let changed = false;
    if (operation.steps.commit.state === 'uncertain') {
      // A confirmed journal is write truth even when its adoption evidence is
      // corrupt; physical probes never downgrade what the ledger asserts, so
      // corrupt evidence stays uncertain for human judgment. Proofs apply only
      // to envelopes the journal narrates as started or never recorded.
      const commitJournal = this.outcomes.journaled(projectId, threadId, this.envelopeId(operation, 'commit'));
      if (commitJournal?.status !== 'confirmed') {
      try {
        const status = await this.projects.gitStatus(projectId, threadId);
        // No commit can have landed while the head never moved, whatever the
        // interrupted spawn did before dying — including the pre-write git
        // refusal a standard machine hits without provisioned identity.
        if (status.head === operation.request.head) {
          operation.steps.commit = step('not-applied');
          changed = true;
        }
      } catch { /* probe inconclusive — the step stays uncertain */ }
      }
    }
    if (operation.steps.push.state === 'uncertain' || operation.steps.pr.state === 'uncertain') {
      const publishHead = operation.steps.commit.head ?? operation.request.head;
      let branch: string | null = null;
      try { branch = (await this.projects.gitStatus(projectId, threadId)).branch ?? null; } catch { /* inconclusive */ }
      if (branch) {
        try {
        const ref = await this.github.probeRemoteRef(projectId, threadId, branch);
        if (ref.state === 'found' && ref.sha === publishHead) {
          // The push landed exactly. PR creation is provider truth: the API
          // either records a pull request for the branch or it does not exist.
          const pulls = await this.github.probePullRequests(projectId, threadId, branch);
          if (pulls.state === 'found') {
            const match = pulls.items.find((item) => item.headRefOid === publishHead && item.state === 'OPEN')
              ?? pulls.items.find((item) => item.headRefOid === publishHead);
            if (match) {
              const repo = /github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)\/pull\//.exec(match.url)?.[1];
              if (repo) {
                operation.steps.push = step('confirmed', { receiptId: this.envelopeId(operation, 'pr') });
                operation.steps.pr = step('confirmed', { receiptId: this.envelopeId(operation, 'pr') });
                operation.result = { url: match.url, number: match.number, head: publishHead, repo };
                changed = true;
              }
            }
            // A pull request at a different head means the branch was reused or
            // the remote moved after the push: genuinely ambiguous, never guess.
          } else if (pulls.state === 'missing') {
            // Push is provider-verified; the PR write provably never landed.
            // The resume re-enters creation, which re-verifies the exact ref
            // before writing and treats the already-pushed ref as a no-op.
            operation.steps.push = step('confirmed', { receiptId: this.envelopeId(operation, 'pr') });
            operation.steps.pr = step('not-applied');
            changed = true;
          }
        } else if (ref.state === 'missing') {
          // No ref under the publish branch at all. The push write is atomic
          // per ref, so it provably never landed — unless a pull request still
          // records the branch, which means someone moved the remote state
          // after the write and the truth is genuinely ambiguous.
          const pulls = await this.github.probePullRequests(projectId, threadId, branch);
          if (pulls.state === 'missing') {
            operation.steps.push = step('not-applied');
            operation.steps.pr = step('not-applied');
            changed = true;
          }
        }
        } catch { /* a probe that cannot run is inconclusive, never a failure */ }
      }
    }
    return changed;
  }

  /** Every evidence source in one pass, shared by inspection and resume so a
   * re-posted request evaluates exactly what inspection would: journal truth
   * first, exact external proofs second, link presence last. Read-only on the
   * world; the operation record itself reflects the transitions. */
  private async resolveEvidence(projectId: string, threadId: string, operation: PublishOperationV1): Promise<boolean> {
    const resolve = (action: 'stage' | 'commit' | 'pr') => this.resolveEnvelope(projectId, threadId, this.envelopeId(operation, action));
    let changed = false;
    if (operation.steps.commit.state === 'uncertain') {
      // Stage precedes commit inside the step; a non-confirmed stage means the
      // commit write never began, so the stage resolution is the step resolution.
      const staged = resolve('stage');
      const resolved = staged === 'confirmed' ? resolve('commit') : staged;
      if (resolved !== 'uncertain') {
        if (resolved === 'confirmed') {
          // Adopt only with the produced-head evidence; a headless confirmation
          // would leave later unreviewed commits unfenced on resume.
          const head = this.recoveredCommitHead(this.outcomes.journaled(projectId, threadId, this.envelopeId(operation, 'commit')));
          if (head) {
            operation.steps.commit = step('confirmed', { receiptId: this.envelopeId(operation, 'commit'), head });
            changed = true;
          }
        } else {
          operation.steps.commit = step(resolved);
          changed = true;
        }
      }
    }
    if ((operation.steps.push.state === 'uncertain' || operation.steps.pr.state === 'uncertain')) {
      const resolved = resolve('pr');
      if (resolved !== 'uncertain') {
        operation.steps.push = step(resolved);
        operation.steps.pr = step(resolved);
        changed = true;
        if (resolved === 'confirmed') {
          // Recover the result the interrupted operation never recorded.
          const record = this.outcomes.journaled(projectId, threadId, this.envelopeId(operation, 'pr'));
          const created = createdPullRequestResultSchema.safeParse(record?.result);
          if (created.success) {
            const number = Number(/\/pull\/([1-9]\d*)$/.exec(created.data.url)?.[1]);
            operation.result = { url: created.data.url, number, head: created.data.head, repo: created.data.repo };
          }
        }
      }
    }
    if (operation.steps.commit.state === 'uncertain' || operation.steps.push.state === 'uncertain' || operation.steps.pr.state === 'uncertain') {
      if (await this.probeResolve(projectId, threadId, operation)) changed = true;
    }
    if (operation.steps.link.state === 'uncertain' && operation.result) {
      // The link is one atomic host record write: presence is exact evidence.
      const key = JSON.stringify([projectId, threadId, operation.result.repo, operation.result.number]);
      const linked = publishRow(this.store, 'linkedPullRequest', key);
      operation.steps.link = step(linked ? 'confirmed' : 'not-applied');
      changed = true;
    }
    return changed;
  }

  /** Read-only recovery inspection: transitions uncertain steps out of uncertain
   * only where the durable journal or exact external state proves the outcome.
   * Never writes workspace or remote state; persists resolved step transitions
   * and a recovered result. */
  async inspectOperation(projectId: string, threadId: string): Promise<PublishOperationV1 | null> {
    this.requireEnabled();
    identifier.parse(projectId); identifier.parse(threadId);
    const operation = await this.read(projectId, threadId);
    if (!operation) return null;
    if (await this.resolveEvidence(projectId, threadId, operation)) this.saved(operation);
    return operation;
  }

  async execute(projectId: string, raw: unknown): Promise<PublishOperationV1> {
    this.requireEnabled();
    identifier.parse(projectId);
    const request = publishRequestV1Schema.parse(raw);
    // A duplicate request ID returns the same durable result; the working copy
    // legitimately moved on after a completed publish.
    const existing = storedPublishOperation(this.store, request.id);
    if (existing) {
      if (existing.owner.projectId !== projectId || existing.owner.threadId !== request.threadId || digest(existing.request) !== digest(request)) throw duplicate();
      // Operations with unresolved uncertain steps first pass through exact
      // external-ground-truth resolution — git and provider state prove what
      // the journal cannot narrate after an interruption. Only a step that no
      // proof can move stays verbatim: recovery never retries blindly (R9).
      if (Object.values(existing.steps).some(item => item.state === 'uncertain')) {
        if (await this.resolveEvidence(projectId, request.threadId, existing)) this.saved(existing);
        if (Object.values(existing.steps).some(item => item.state === 'uncertain')) return existing;
      }
      // The link write is the final step; anything short of it is resumable.
      if (existing.steps.link.state === 'confirmed') return existing;
      // A crash mid-write leaves the journal started while the steps still read
      // not-started; resuming in that state would blindly retry a write that may
      // already have reached GitHub. Adopt the uncertainty so recovery inspection
      // gates the retry instead (R9). Reads predate any generation bump.
      let adopted = false;
      if (existing.steps.commit.state !== 'confirmed') {
        const commitJournal = this.outcomes.journaled(projectId, request.threadId, this.envelopeId(existing, 'commit'));
        const stageJournal = this.outcomes.journaled(projectId, request.threadId, this.envelopeId(existing, 'stage'));
        if (commitJournal?.status === 'confirmed') {
          // Crash between the commit confirmation and the step write: adopt the
          // journal truth before validating, or the moved head reads as drift.
          // The produced head is the resume fence; without it the outcome stays
          // uncertain rather than confirming headless.
          const recoveredHead = this.recoveredCommitHead(commitJournal);
          if (recoveredHead) {
            existing.steps.commit = step('confirmed', { receiptId: this.envelopeId(existing, 'commit'), head: recoveredHead });
            this.saved(existing);
          } else {
            existing.steps.commit = step('uncertain', { error: { code: 'ACTION_UNCERTAIN', message: 'The commit outcome evidence is incomplete. Inspect before retrying.' } });
            adopted = true;
          }
        } else if ((commitJournal?.status === 'started' || stageJournal?.status === 'started') && existing.steps.commit.state === 'not-started') {
          // The gate fires only for uninspected crash evidence: a step reading
          // not-started never went through resolution for this generation,
          // while not-applied is the proof state resolution already wrote.
          existing.steps.commit = step('uncertain', { error: { code: 'ACTION_UNCERTAIN', message: 'The step outcome is uncertain. Inspect before retrying.' } });
          adopted = true;
        }
      }
      if (existing.steps.push.state !== 'confirmed' || existing.steps.pr.state !== 'confirmed') {
        const prJournal = this.outcomes.journaled(projectId, request.threadId, this.envelopeId(existing, 'pr'));
        if (prJournal?.status === 'started' && (existing.steps.push.state === 'not-started' || existing.steps.pr.state === 'not-started')) {
          // Same generation-aware gate as the commit step, per step: a probe
          // confirmed push stays confirmed — the re-push of an exact-existing
          // ref writes nothing, so a creation-only crash cannot unprove it.
          if (existing.steps.push.state === 'not-started') existing.steps.push = step('uncertain', { error: { code: 'ACTION_UNCERTAIN', message: 'The step outcome is uncertain. Inspect before retrying.' } });
          if (existing.steps.pr.state === 'not-started') existing.steps.pr = step('uncertain', { error: { code: 'ACTION_UNCERTAIN', message: 'The step outcome is uncertain. Inspect before retrying.' } });
          adopted = true;
        }
      }
      if (adopted) return this.saved(existing);
      const resumedStatus = await this.projects.gitStatus(projectId, request.threadId);
      if (resumedStatus.gitWrite !== true) throw new HarnessError('PROJECT_READ_ONLY', 'Publishing requires a writable managed working copy.');
      if (existing.steps.commit.state !== 'confirmed') {
        // The commit step never completed: the working copy must still be the
        // reviewed one, or continue would publish changes the user never saw.
        // Once our own staging is journaled, the index revision legitimately
        // differs from the review; the head and file-selection invariants still
        // bind every byte the retry can commit.
        const stageJournal = this.outcomes.journaled(projectId, request.threadId, this.envelopeId(existing, 'stage'));
        const stagedAlready = stageJournal?.status === 'confirmed';
        if (resumedStatus.head !== request.head || (!stagedAlready && resumedStatus.revision !== request.revision))
          throw new HarnessError('REVISION_CHANGED', 'The reviewed working copy changed. Refresh before publishing.');
        if (stagedAlready) {
          // Staging explains revision drift, but the commit envelope payload
          // pinned the exact post-staging index state when the original run
          // reached it: any later edit or restage moves the revision, and the
          // retry must never commit content the review never covered. In the
          // crash-before-commit window no commit envelope exists yet, so the
          // confirmed stage outcome's own post-stage status result is the only
          // exact evidence; without it the resume must refuse rather than
          // commit whatever the mutable worktree currently holds.
          const commitJournal = this.outcomes.journaled(projectId, request.threadId, this.envelopeId(existing, 'commit'));
          const postStageRevision = postStageEvidenceRevision(stageJournal?.result);
          const pinnedRevision = commitJournal?.revision ?? postStageRevision;
          if (pinnedRevision === undefined)
            throw new HarnessError('REVISION_CHANGED', 'The staged content outcome evidence is incomplete. Refresh before publishing.');
          if (resumedStatus.revision !== pinnedRevision)
            throw new HarnessError('REVISION_CHANGED', 'The staged content changed after the review. Refresh before publishing.');
        }
        const paths = resumedStatus.files.map((file) => file.path);
        if (paths.length && (request.selectedPaths.length !== paths.length || !paths.every((path) => request.selectedPaths.includes(path))))
          throw new HarnessError('REVISION_CHANGED', 'The reviewed file selection does not match the working copy.');
      } else if (existing.steps.commit.head !== undefined && resumedStatus.head !== existing.steps.commit.head
        && (existing.steps.push.state !== 'confirmed' || existing.steps.pr.state !== 'confirmed')) {
        // The publish commit landed, but later commits entered the branch; a
        // push would carry content the approval never covered. Once push and
        // PR are both confirmed no content write remains — only the metadata
        // link record — so legitimate later branch movement must not fence it.
        throw new HarnessError('REVISION_CHANGED', 'The branch advanced beyond the reviewed publish commit. Refresh before publishing.');
      }
      return this.serialized(request.id, () => this.run(existing, resumedStatus));
    }
    this.thread(projectId, request.threadId);
    const status = await this.projects.gitStatus(projectId, request.threadId);
    if (status.gitWrite !== true) throw new HarnessError('PROJECT_READ_ONLY', 'Publishing requires a writable managed working copy.');
    if (status.head !== request.head || status.revision !== request.revision)
      throw new HarnessError('REVISION_CHANGED', 'The reviewed working copy changed. Refresh before publishing.');
    const changed = status.files.map((file) => file.path);
    if (changed.length && (request.selectedPaths.length !== changed.length || !changed.every((path) => request.selectedPaths.includes(path))))
      throw new HarnessError('REVISION_CHANGED', 'The reviewed file selection does not match the working copy.');
    // Persist the operation before the first write step.
    const admitted = this.store.internal('project.publish.started', request.threadId, () => {
      const prior = storedPublishOperation(this.store, request.id);
      if (prior) {
        if (prior.owner.projectId !== projectId || prior.owner.threadId !== request.threadId || digest(prior.request) !== digest(request)) throw duplicate();
        return null;
      }
      const operation: PublishOperationV1 = {
        id: request.id,
        owner: { projectId, threadId: request.threadId },
        createdAt: new Date().toISOString(),
        request,
        steps: { commit: step('not-started'), push: step('not-started'), pr: step('not-started'), link: step('not-started') },
      };
      this.store.put(kind, operation.id, request.threadId, operation);
      return operation;
    });
    const operation = (admitted ?? storedPublishOperation(this.store, request.id)) as PublishOperationV1;
    if (!admitted) return operation;
    return this.serialized(request.id, () => this.run(operation, status));
  }

  /** In-process serialization per operation: concurrent recovery executions
   * must not interleave journal reads, or both sides can issue GitHub writes.
   * Cross-process separation comes from the durable journal itself. */
  private readonly lanes = new Map<string, Promise<unknown>>();
  private async serialized<T>(id: string, write: () => Promise<T>): Promise<T> {
    const prior = this.lanes.get(id) ?? Promise.resolve();
    const lane = prior.then(write, write);
    this.lanes.set(id, lane);
    try { return await lane; } finally { if (this.lanes.get(id) === lane) this.lanes.delete(id); }
  }

  private async run(operation: PublishOperationV1, status: Awaited<ReturnType<ProjectTools['gitStatus']>>): Promise<PublishOperationV1> {
    const { projectId, threadId } = operation.owner, request = operation.request;
    try {
      // Adopt journal-confirmed outcomes the operation never recorded (crash in
      // the step-write window); re-executing those envelopes would collide with
      // the moved working copy by design.
      if (operation.steps.commit.state !== 'confirmed') {
        const commitRecord = this.outcomes.journaled(projectId, threadId, this.envelopeId(operation, 'commit'));
        if (commitRecord?.status === 'confirmed') {
          const recoveredHead = this.recoveredCommitHead(commitRecord);
          if (recoveredHead) this.setStep(operation, 'commit', step('confirmed', { receiptId: this.envelopeId(operation, 'commit'), head: recoveredHead }));
          else {
            this.setStep(operation, 'commit', step('uncertain', { error: { code: 'ACTION_UNCERTAIN', message: 'The commit outcome evidence is incomplete. Inspect before retrying.' } }));
            return operation;
          }
        }
      }
      const prJournal = this.outcomes.journaled(projectId, threadId, this.envelopeId(operation, 'pr'));
      if (!operation.result && prJournal?.status === 'confirmed') {
        // Result recovery is unconditional: a crash between the push
        // confirmation and the result write leaves confirmed steps without the
        // PR facts, and the link step can never complete without them.
        const created = createdPullRequestResultSchema.safeParse(prJournal.result);
        if (created.success) {
          operation.steps.push = step('confirmed', { receiptId: this.envelopeId(operation, 'pr') });
          operation.steps.pr = step('confirmed', { receiptId: this.envelopeId(operation, 'pr') });
          const number = Number(/\/pull\/([1-9]\d*)$/.exec(created.data.url)?.[1]);
          operation.result = { url: created.data.url, number, head: created.data.head, repo: created.data.repo };
          this.saved(operation);
        }
      }
      let current = status;
      if (operation.steps.commit.state !== 'confirmed' && current.files.length) {
        const stageRecord = this.outcomes.journaled(projectId, threadId, this.envelopeId(operation, 'stage'));
        if (stageRecord?.status !== 'confirmed') {
          const stageId = this.writeId(operation, 'stage');
          if (stageId === null) return operation; // Another live host owns recovery; retry later.
          // A resolved write re-entering execution reads not-started again only
          // once the write is actually dispatched, so a crash inside this attempt
          // is uninspected evidence for the next resume gate while a refused
          // close-out preserves the proof state untouched.
          if (operation.steps.commit.state === 'not-applied') this.setStep(operation, 'commit', step('not-started'));
          const staged = await this.outcomes.execute(projectId, {
            id: stageId,
            type: 'stage',
            payload: { revision: current.revision, expectedHead: current.head, paths: request.selectedPaths },
            threadId,
          });
          if (staged.state !== 'confirmed') {
            this.setStep(operation, 'commit', this.stepFrom(staged));
            return operation;
          }
        }
        current = await this.projects.gitStatus(projectId, threadId);
        // Staging may change the index revision, but cannot advance the reviewed HEAD.
        if (current.head !== request.head) {
          return this.setStep(operation, 'commit', step('not-applied', {
            error: { code: 'REVISION_CHANGED', message: 'The reviewed HEAD changed after staging. Refresh before publishing.' },
          }));
        }
        if (current.gitWrite !== true) throw new HarnessError('PROJECT_READ_ONLY', 'The working copy is no longer writable.');
        const commitId = this.writeId(operation, 'commit');
        if (commitId === null) return operation; // Another live host owns recovery; retry later.
        if (operation.steps.commit.state === 'not-applied') this.setStep(operation, 'commit', step('not-started'));
        const committed = await this.outcomes.execute(projectId, {
          id: commitId,
          type: 'commit',
          payload: { revision: current.revision, expectedHead: request.head, message: request.commitMessage },
          threadId,
        });
        if (committed.state !== 'confirmed') {
          this.setStep(operation, 'commit', this.stepFrom(committed));
          return operation;
        }
        current = await this.projects.gitStatus(projectId, threadId);
        this.setStep(operation, 'commit', step('confirmed', { receiptId: committed.receipt.commandId, head: current.head }));
        if (current.gitWrite !== true) throw new HarnessError('PROJECT_READ_ONLY', 'The working copy is no longer writable.');
      } else if (operation.steps.commit.state !== 'confirmed') this.setStep(operation, 'commit', step('not-applied'));
      if (operation.steps.push.state !== 'confirmed' || operation.steps.pr.state !== 'confirmed') {
      // Same retry marker as the commit step; a probe-confirmed push is never
      // reset because the re-push of an exact-existing ref writes nothing.
      const prId = this.writeId(operation, 'pr');
      if (prId === null) return operation; // Another live host owns recovery; retry later.
      if (operation.steps.push.state === 'not-applied') this.setStep(operation, 'push', step('not-started'));
      if (operation.steps.pr.state === 'not-applied') this.setStep(operation, 'pr', step('not-started'));
      const created = await this.outcomes.execute(projectId, {
        id: prId,
        type: 'create-pr',
        payload: { title: request.title, body: request.body, base: request.base, push: true, head: current.head, revision: current.revision },
        threadId,
      });
      if (created.state !== 'confirmed') {
        // Push and PR creation share one fenced outcome; a pre-write refusal
        // leaves the PR step unstarted while ambiguous outcomes mark both.
        const shared = this.stepFrom(created);
        this.setStep(operation, 'push', shared);
        this.setStep(operation, 'pr', created.state === 'not-applied' ? step('not-started') : shared);
        return operation;
      }
      const receipt = createdPullRequestResultSchema.parse(created.receipt.result);
      this.setStep(operation, 'push', step('confirmed', { receiptId: created.receipt.commandId }));
      this.setStep(operation, 'pr', step('confirmed', { receiptId: created.receipt.commandId }));
      const number = Number(/\/pull\/([1-9]\d*)$/.exec(receipt.url)?.[1]);
      operation.result = { url: receipt.url, number, head: receipt.head, repo: receipt.repo };
      this.saved(operation);
      }
      if (!operation.result) return this.saved(operation);
      if (operation.steps.link.state === 'confirmed') return operation;
      const number2 = operation.result.number;
      const details = await this.github.details(projectId, threadId, number2);
      if (details.repo !== operation.result.repo) throw new HarnessError('COMPARISON_IDENTITY_CHANGED', 'The pull request repository did not match.');
      const key = JSON.stringify([projectId, threadId, details.repo, number2]);
      this.store.internal('project.publish.link', threadId, () => {
        this.store.put('linkedPullRequest', key, threadId, { projectId, threadId, ...details, linkedAt: new Date().toISOString() });
        return details;
      });
      this.setStep(operation, 'link', step('confirmed'));
      return operation;
    } catch (error) {
      if (error instanceof HarnessError && error.code === 'DUPLICATE_COMMAND') throw error;
      // Never retry after an ambiguous failure; record it for the recovery view.
      const failure = { code: error instanceof HarnessError ? error.code : 'ACTION_UNCERTAIN', message: error instanceof Error ? error.message : 'Publish step failed.' };
      for (const name of ['commit', 'push', 'pr', 'link'] as const)
        if (operation.steps[name].state === 'not-started') this.setStep(operation, name, step('uncertain', { error: failure }));
      return this.saved(operation);
    }
  }
}
