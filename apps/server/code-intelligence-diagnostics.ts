import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import type { Operation } from '../../packages/contracts/index.ts';
import { HarnessError } from '../../packages/contracts/index.ts';
import { Sha256Hex } from '../../packages/contracts/hashing.ts';
import { diagnosticObservationV1Schema, type DiagnosticObservationV1 } from '../../packages/contracts/code-intelligence.ts';
import type { ApprovalV1, ToolOwner } from '../../packages/contracts/tool-effects.ts';
import type { CheckObservationV1 } from '../../packages/contracts/verification.ts';
import type { CodeIntelligence, LanguageServerDescriptor } from '../../packages/core/code-intelligence.ts';
import { storedExecutionOperation, storedExecutionThread } from '../../packages/core/execution-context-state.ts';
import { readBoundFile } from '../../packages/core/file-access.ts';
import { sha256Hex as sha } from '../../packages/core/hash.ts';
import { hostFlagEnabled } from '../../packages/core/host-flags.ts';
import { ProjectVerificationService } from '../../packages/core/project-verification.ts';
import { actionCommitment } from '../../packages/core/tool-effects.ts';
import type { Store } from '../../packages/storage/store.ts';
import { digest } from '../../packages/storage/store.ts';
import { recordDiagnosticObservation, storedApproval, storedDiagnosticRecord, type DiagnosticRecordV1 } from './code-intelligence-durable-state.ts';
import { languageServerDescriptor } from './code-intelligence-language-servers.ts';

export interface CodeIntelligenceWorkspaceBinding {
  root: string;
  workspaceIdentity: string;
}

export type CodeIntelligenceBindingResolver = (projectId: string, threadId?: string) => Promise<CodeIntelligenceWorkspaceBinding>;

const detachedSignal = () => new AbortController().signal;

const languageForPath = (path: string): string | null => {
  if (/\.(ts|tsx|mts|cts)$/i.test(path)) return 'typescript';
  if (/\.(js|jsx|mjs|cjs)$/i.test(path)) return 'javascript';
  if (/\.py$/i.test(path)) return 'python';
  return null;
};

/** Host-owned code-intelligence evidence custody. This boundary consumes
 * exact operation approvals, records diagnostic observations against durable
 * workspace identity, emits advisory verification evidence, and observes
 * completed writes without itself approving or mutating project files. */
export class CodeIntelligenceDiagnosticsHost {
  private readonly verification: ProjectVerificationService;

  constructor(
    private readonly store: Store,
    private readonly intelligence: CodeIntelligence,
    private readonly profileDigest: string,
    private readonly binding: CodeIntelligenceBindingResolver,
    private readonly env: Readonly<Record<string, string | undefined>>,
  ) {
    this.verification = new ProjectVerificationService(store, env);
  }

  /** M06 evidence feed: completed diagnostics observations and debug commands
   * are recorded as review-advisory checks. The feed is advisory-only — it
   * never satisfies a declared requirement — and stays silent while the M06
   * workflow flag is off. */
  feed(owner: ToolOwner, advisory: Omit<CheckObservationV1, 'checkId' | 'observationKind' | 'owner'>): void {
    if (!hostFlagEnabled('verification.workflowV1', this.env)) return;
    this.verification.recordAdvisory(owner, advisory);
  }

  advisoryOwner(projectId: string, threadId: string | undefined, bound: { workspaceIdentity: string }): ToolOwner {
    return {
      threadId: threadId ?? projectId, runId: null, epoch: 0, projectId,
      workspaceId: bound.workspaceIdentity, accountBinding: null,
    };
  }

  private advisoryRecipeDigest(tool: string, language?: string): string {
    return sha(JSON.stringify({ kind: 'code-intelligence-advisory', tool, language }));
  }

  private advisoryEnvironment(): string {
    return `${process.platform}/${process.version}`;
  }

  /** Consume a stored M02 approval — single-use, owner-bound, expiry-checked,
   * verified inside a store transaction. The approval must be the one the
   * user issued through `operation.approve` for a prepared operation whose
   * kind and args bind this exact plan or recipe; a plan, recipe or approval
   * id the caller merely supplies cannot satisfy this. */
  consumeApproval(owner: ToolOwner, approvalId: string, kind: string, args: Record<string, unknown>): void {
    this.store.internal('code-intelligence.approval.consumed', owner.threadId, () => {
      let approval: ApprovalV1 | null = null;
      try { approval = storedApproval(this.store, approvalId); }
      catch { throw new HarnessError('APPROVAL_REQUIRED', 'The approval is unavailable or malformed.'); }
      if (!approval) throw new HarnessError('APPROVAL_REQUIRED', 'The approval is unavailable or malformed.');
      if (approval.owner.threadId !== owner.threadId)
        throw new HarnessError('APPROVAL_REQUIRED', 'The approval belongs to another owner.');
      if (approval.remainingUses < 1 || approval.expiresAt <= new Date().toISOString())
        throw new HarnessError('APPROVAL_REQUIRED', 'The approval expired or was already consumed.');
      const operation = storedExecutionOperation(this.store, approval.operationId);
      const thread = storedExecutionThread(this.store, owner.threadId);
      if (!operation || !thread || operation.threadId !== owner.threadId || !operation.approved)
        throw new HarnessError('APPROVAL_REQUIRED', 'Approve the prepared operation first.');
      if (approval.actionCommitment !== actionCommitment(operation, thread))
        throw new HarnessError('APPROVAL_REQUIRED', 'The approved action changed; approve the current intent again.');
      if (operation.kind !== kind || digest(operation.args) !== digest(args))
        throw new HarnessError('APPROVAL_REQUIRED', 'The approved operation does not bind this input; approve the current one.');
      this.store.put('approval', approvalId, approval.owner.threadId, { ...approval, remainingUses: 0 });
    });
  }

  private unavailableObservation(input: { workspaceIdentity: string; language: string; beforeDigest: string | null; afterDigest: string; editInvocationId: string | null }): DiagnosticObservationV1 {
    return diagnosticObservationV1Schema.parse({
      version: 1, workspaceIdentity: input.workspaceIdentity, language: input.language, serverIdentity: 'unavailable',
      editInvocationId: input.editInvocationId, documentVersion: 0, beforeDigest: input.beforeDigest,
      afterDigest: input.afterDigest, rangeEncoding: 'UTF16', baselineStatus: 'UNAVAILABLE', diagnostics: [],
      state: 'UNAVAILABLE', observedAt: new Date().toISOString(),
    });
  }

  recordObservation(input: { projectId: string; threadId?: string; root: string; path: string; operationId?: string | null; observation: DiagnosticObservationV1 }): DiagnosticRecordV1 {
    const threadId = input.threadId ?? null;
    const id = sha([input.projectId, threadId, input.observation.workspaceIdentity, input.path].join('\0'));
    const prior = storedDiagnosticRecord(this.store, id);
    const diff = this.intelligence.diffDiagnostics(prior?.observation ?? null, input.observation);
    const relativePath = relative(input.root, input.path).split(sep).join('/') || input.path;
    const record: DiagnosticRecordV1 = {
      version: 1, id, projectId: input.projectId, threadId, path: input.path, relativePath,
      operationId: input.operationId ?? null, observation: input.observation,
      introduced: diff.introduced, existing: diff.existing, recordedAt: new Date().toISOString(),
    };
    recordDiagnosticObservation(this.store, record);
    return record;
  }

  feedDiagnosticObservation(projectId: string, threadId: string | undefined, bound: CodeIntelligenceWorkspaceBinding, descriptor: LanguageServerDescriptor, result: DiagnosticObservationV1, startedAt: string): void {
    const errors = result.diagnostics.filter(d => d.severity === 'error').length;
    this.feed(this.advisoryOwner(projectId, threadId, bound), {
      version: 1, executionId: `intel-${randomUUID()}`, codeDigest: result.afterDigest,
      dependencyDigest: descriptor.configDigest, recipeDigest: this.advisoryRecipeDigest('diagnostics', result.language),
      environmentId: this.advisoryEnvironment(), argv: [descriptor.executable, ...descriptor.argv], cwdIdentity: bound.root,
      phase: 'BUILD', startedAt, endedAt: new Date().toISOString(), exitCode: null,
      outcome: errors > 0 ? 'FAIL' : result.baselineStatus === 'UNAVAILABLE' ? 'UNKNOWN' : 'PASS',
      artifactRefs: [],
      detail: `diagnostics=${result.diagnostics.length} errors=${errors} state=${result.state} baseline=${result.baselineStatus}`.slice(0, 2000),
    });
  }

  async observeCompletedWrite(operation: Operation, evidence: { path: string; sha256: string; bytes: number }): Promise<void> {
    if (!hostFlagEnabled('coding.intelligenceV1', this.env) || operation.kind !== 'file.replace' || operation.status !== 'succeeded') return;
    const thread = storedExecutionThread(this.store, operation.threadId);
    if (!thread?.projectId || !thread.workspaceId) return;
    const language = languageForPath(evidence.path);
    if (!language) return;
    const bound = await this.binding(thread.projectId, thread.id);
    const root = await realpath(bound.root).catch(() => null);
    const path = await realpath(evidence.path).catch(() => null);
    if (!root || !path || (path !== root && !path.startsWith(root + sep))) return;
    const args = operation.args as { expectedSha256?: unknown };
    const beforeDigest = Sha256Hex.safeParse(args.expectedSha256).success ? args.expectedSha256 as string : operation.preconditions.sha256 ?? null;
    let observation: DiagnosticObservationV1;
    let descriptor: LanguageServerDescriptor | null = null;
    try {
      const bytes = await readBoundFile(path, 4 * 1024 * 1024);
      if (sha(bytes) !== evidence.sha256) throw new HarnessError('UNAVAILABLE', 'The completed write changed before diagnostics could observe it.');
      descriptor = await languageServerDescriptor(language);
      const startedAt = new Date().toISOString();
      observation = await this.intelligence.observe({
        workspaceIdentity: bound.workspaceIdentity, root: bound.root, language, descriptor, profileDigest: this.profileDigest,
        path, beforeDigest, afterDigest: evidence.sha256, text: bytes.toString('utf8'),
        editInvocationId: operation.id, wait: 'delayed', signal: detachedSignal(),
      });
      this.feedDiagnosticObservation(thread.projectId, thread.id, bound, descriptor, observation, startedAt);
    } catch {
      observation = this.unavailableObservation({ workspaceIdentity: bound.workspaceIdentity, language, beforeDigest, afterDigest: evidence.sha256, editInvocationId: operation.id });
    }
    this.recordObservation({ projectId: thread.projectId, threadId: thread.id, root: bound.root, path, operationId: operation.id, observation });
  }
}
