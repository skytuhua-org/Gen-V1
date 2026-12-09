import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { execFileSync } from 'node:child_process';
import { sha256Hex as sha } from '../../packages/core/hash.ts';
import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { z } from 'zod';
import { Sha256Hex } from '../../packages/contracts/hashing.ts';
import type { Service } from '../../packages/core/service.ts';
import { HarnessError } from '../../packages/contracts/index.ts';
import { workspaceHost } from './workspace-host.ts';
import {
  CodeIntelligence, extractTextEdit, readRenameJournal, requireCodeIntelligenceFlag,
  type LanguageServerAdapter, type LanguageServerDescriptor,
} from '../../packages/core/code-intelligence.ts';
import { EditPreviewRegistry } from '../../packages/core/edit-preview.ts';
import { DebugRegistry, debugOwnerKey, type DebugAdapter } from '../../packages/core/debug-session.ts';
import { hasCurrentPlatformProof, selectBackend, type ExecutionBackend } from '../../packages/core/execution-policy.ts';
import { hostFlagEnabled, type RegisteredHostFlag } from '../../packages/core/host-flags.ts';
import { ProjectVerificationService } from '../../packages/core/project-verification.ts';
import type { CheckObservationV1 } from '../../packages/contracts/verification.ts';
import { approvalSchema, type ApprovalV1, type ToolOwner } from '../../packages/contracts/tool-effects.ts';
import type { Operation } from '../../packages/contracts/index.ts';
import { actionCommitment } from '../../packages/core/tool-effects.ts';
import { CODE_INTELLIGENCE_LIMITS, DEBUG_EFFECT_COMMANDS, diagnosticObservationV1Schema, codeIntelligenceProblemRecordSchema, renamePlanIdSchema, renamePlanV1Schema, renameRecoveryResultSchema, type CodeDiagnostic, type DiagnosticObservationV1 } from '../../packages/contracts/code-intelligence.ts';
import { readBoundFile } from '../../packages/core/file-access.ts';
import { canonical, fileSha256, inside } from '../../packages/core/security.ts';
import { realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { digest } from '../../packages/storage/store.ts';
import { storedExecutionOperation, storedExecutionThread } from '../../packages/core/execution-context-state.ts';
import { readResourceGrantAuthority } from './server-durable-state.ts';
import { randomUUID } from 'node:crypto';

const identifier = z.string().regex(/^[a-zA-Z0-9:_.-]{1,200}$/);
const detachedSignal = () => new AbortController().signal;

function clientSignal(request: FastifyRequest, reply: FastifyReply): AbortSignal {
  const controller = new AbortController();
  const cleanup = () => {
    request.raw.removeListener('aborted', aborted);
    reply.raw.removeListener('close', close);
  };
  const aborted = () => { cleanup(); controller.abort(); };
  const close = () => { cleanup(); if (!reply.raw.writableEnded) controller.abort(); };
  request.raw.once('aborted', aborted);
  reply.raw.once('close', close);
  if (request.raw.aborted || reply.raw.destroyed) aborted();
  return controller.signal;
}

/** Approved language servers: installed executables only, never downloaded,
 * launched under the project execution profile. An absent server is
 * UNSUPPORTED — never a reason for a regex or unrestricted-shell fallback. */
const APPROVED_SERVERS: Record<string, { executable: string; argv: string[] }> = {
  typescript: { executable: 'typescript-language-server', argv: ['--stdio'] },
  javascript: { executable: 'typescript-language-server', argv: ['--stdio'] },
  python: { executable: 'pyright-langserver', argv: ['--stdio'] },
};

function installedExecutable(name: string): string | null {
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('where', [name], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      const first = out.split(/\r?\n/).find(line => line.trim());
      return first?.trim() || null;
    } catch { return null; }
  }
  for (const directory of (process.env.PATH ?? '').split(':')) {
    if (!directory) continue;
    const candidate = join(directory, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch { /* try the next PATH entry */ }
  }
  return null;
}

async function languageServerDescriptor(language: string): Promise<LanguageServerDescriptor> {
  const approved = APPROVED_SERVERS[language];
  if (!approved) throw new HarnessError('UNSUPPORTED', `No approved language server exists for "${language}".`);
  const executable = installedExecutable(approved.executable);
  if (!executable) throw new HarnessError('UNSUPPORTED', `The approved ${language} language server is not installed on this host.`);
  let configDigest: string;
  try { configDigest = await fileSha256(executable); }
  catch { throw new HarnessError('UNSUPPORTED', `The approved ${language} language server binary is unreadable on this host.`); }
  return { language, executable, argv: approved.argv, configDigest };
}

interface DiagnosticRecordV1 {
  version: 1;
  id: string;
  projectId: string;
  threadId: string | null;
  path: string;
  relativePath: string;
  operationId: string | null;
  observation: DiagnosticObservationV1;
  introduced: CodeDiagnostic[];
  existing: CodeDiagnostic[];
  recordedAt: string;
}

interface PreviewOperationV1 {
  version: 1;
  operationId: string;
  previewId: string;
  projectId: string;
  threadId: string;
  path: string;
  proposedDigest: string;
  createdAt: string;
}

const diagnosticRecordKind = 'codeIntelligenceObservation';
const previewOperationKind = 'codeIntelligencePreviewOperation';
const fileReplaceSchemaDigest = sha('file_replace_prepare:{files:[{path,content}]}');
const invalidCodeIntelligenceState = (): never => { throw new HarnessError('CODE_INTELLIGENCE_STORE_INVALID', 'Durable code intelligence state is invalid.'); };
function codeIntelligenceRow(store: Service['store'], kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  if (!row) return null;
  try { return { threadId: row.threadId, value: JSON.parse(row.body) }; }
  catch { return invalidCodeIntelligenceState(); }
}
function checkedCodeIntelligenceState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidCodeIntelligenceState();
  return parsed.data as T;
}
const diagnosticRecordEvidenceSchema = codeIntelligenceProblemRecordSchema.extend({
  version: z.literal(1), projectId: identifier, threadId: identifier.nullable(), path: z.string().min(1).max(4096),
});
function checkedDiagnosticRecord(value: unknown, id: string, custody: string | null): DiagnosticRecordV1 {
  const record = checkedCodeIntelligenceState(diagnosticRecordEvidenceSchema, value) as unknown as DiagnosticRecordV1;
  if (record.id !== id || record.threadId !== custody) invalidCodeIntelligenceState();
  return record;
}
function storedDiagnosticRecord(store: Service['store'], id: string): DiagnosticRecordV1 | null {
  const row = codeIntelligenceRow(store, diagnosticRecordKind, id);
  return row ? checkedDiagnosticRecord(row.value, id, row.threadId) : null;
}
function scanDiagnosticRecords(store: Service['store'], projectId: string): DiagnosticRecordV1[] {
  return (store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(diagnosticRecordKind) as { id: string; threadId: string | null; body: string }[]).flatMap(row => {
    let value: unknown;
    try { value = JSON.parse(row.body); }
    catch { invalidCodeIntelligenceState(); }
    // `projectId` is the diagnostic ownership boundary; `threadId` is only
    // attribution. Rows validly owned by another project are outside this scan,
    // while missing/malformed ownership remains fail-closed evidence.
    const attribution = z.looseObject({ projectId: identifier }).safeParse(value);
    if (attribution.success && attribution.data.projectId !== projectId) return [];
    return [checkedDiagnosticRecord(value, row.id, row.threadId)];
  });
}
const previewOperationEvidenceSchema = z.strictObject({
  version: z.literal(1), operationId: identifier, previewId: identifier, projectId: identifier, threadId: identifier,
  path: z.string().min(1).max(4096), proposedDigest: Sha256Hex, createdAt: z.string().max(64),
});
function checkedPreviewOperation(value: unknown, operationId: string, custody: string | null): PreviewOperationV1 {
  const link = checkedCodeIntelligenceState(previewOperationEvidenceSchema, value) as PreviewOperationV1;
  if (link.operationId !== operationId || link.threadId !== custody) invalidCodeIntelligenceState();
  return link;
}
function storedPreviewOperation(store: Service['store'], operationId: string): PreviewOperationV1 | null {
  const row = codeIntelligenceRow(store, previewOperationKind, operationId);
  return row ? checkedPreviewOperation(row.value, operationId, row.threadId) : null;
}
function storedApproval(store: Service['store'], approvalId: string): ApprovalV1 | null {
  const row = codeIntelligenceRow(store, 'approval', approvalId);
  if (!row) return null;
  const approval = checkedCodeIntelligenceState(approvalSchema, row.value);
  if (approval.approvalId !== approvalId || row.threadId !== approval.owner.threadId) invalidCodeIntelligenceState();
  return approval;
}
const languageForPath = (path: string): string | null => {
  if (/\.(ts|tsx|mts|cts)$/i.test(path)) return 'typescript';
  if (/\.(js|jsx|mjs|cjs)$/i.test(path)) return 'javascript';
  if (/\.py$/i.test(path)) return 'python';
  return null;
};
const renameJournalPath = (journalRoot: string, planId: string): string => {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(planId))
    throw new HarnessError('INVALID_INPUT', 'A rename plan ID must be a UUID v4.');
  const renameRoot = resolve(journalRoot, 'code-intelligence', 'rename');
  const journalPath = resolve(renameRoot, planId, 'journal.json');
  if (!journalPath.startsWith(renameRoot + sep))
    throw new HarnessError('CAPABILITY_DENIED', 'The rename journal path escapes its recovery root.');
  return journalPath;
};

export interface CodeIntelligenceHostOptions {
  /** Test seam: supply a factory to replace the real stdio adapter. */
  adapterFactory?: (descriptor: LanguageServerDescriptor, root: string) => LanguageServerAdapter;
  /** Proven execution backends for the debug registry. */
  backends?: readonly ExecutionBackend[];
  approvedBackendId?: string;
  debugAdapterFor?: (backend: ExecutionBackend, recipe: { recipeId: string; executableDigest: string; confinementProfile: string }) => DebugAdapter;
  env?: Readonly<Record<string, string | undefined>>;
}

/** M07 surface: revision-aware diagnostics, bounded navigation, streamed edit
 * previews, guarded rename and restricted debug controls. Every endpoint sits
 * beneath the existing authenticated hooks and fails closed when its host flag
 * is off. */
export function registerCodeIntelligenceRoutes(app: FastifyInstance, service: Service, options: CodeIntelligenceHostOptions = {}) {
  const projects = workspaceHost(service).projects;
  const env = options.env ?? process.env;
  const gate = (flag: Extract<RegisteredHostFlag, `coding.${string}`>) => requireCodeIntelligenceFlag(flag, env);
  // The current execution-backend contract exposes termination custody but no
  // confined interactive stdio channel. Until such a backend exists, production
  // language-server execution is honestly UNSUPPORTED rather than a direct host
  // spawn; an injected adapterFactory is a test seam only.
  const languageServerExecutionAvailable = options.adapterFactory !== undefined;
  const intelligence = new CodeIntelligence(
    options.adapterFactory ?? (() => { throw new HarnessError('UNSUPPORTED', 'No approved execution backend exposes confined interactive stdio custody for a language server on this host.'); }));
  const previews = new EditPreviewRegistry();
  // A cancelled or failed run discards every preview its thread opened; the
  // buffers never outlive the run that streamed them. Partial-service hosts
  // (test composition seams without the run lifecycle) never stream previews,
  // so they have nothing to discard.
  if (typeof service.onRunEnd === 'function') {
    service.onRunEnd(threadId => {
      const thread = storedExecutionThread(service.store, threadId);
      if (thread?.projectId) previews.discardOwner(sha(`${thread.projectId}:${threadId}`));
    });
  }
  const debug = options.debugAdapterFor
    ? new DebugRegistry(options.backends ?? [], options.approvedBackendId ?? '', options.debugAdapterFor)
    : null;
  // A debug owner is fenced to the current run generation whenever the caller
  // is acting for a thread. A later epoch cannot inherit or address handles
  // owned by an earlier run; project-level hosts keep a project-scoped owner.
  const debugOwner = (projectId: string, threadId?: string) => {
    const thread = threadId ? storedExecutionThread(service.store, threadId) : undefined;
    return debugOwnerKey({ projectId, threadId, runId: thread?.runId ?? null, epoch: thread?.epoch ?? 0 });
  };
  const journalRoot = service.store.dataDir;
  const profileDigest = sha('workspace-execute-no-network');
  const verification = new ProjectVerificationService(service.store, env);

  /** M06 evidence feed: completed diagnostics observations and debug commands
   * are recorded as review-advisory checks. The feed is advisory-only — it
   * never satisfies a declared requirement — and stays silent while the M06
   * workflow flag is off. */
  const feed = (owner: ToolOwner, advisory: Omit<CheckObservationV1, 'checkId' | 'observationKind' | 'owner'>) => {
    if (!hostFlagEnabled('verification.workflowV1', env)) return;
    verification.recordAdvisory(owner, advisory);
  };
  const advisoryOwner = (projectId: string, threadId: string | undefined, bound: { workspaceIdentity: string }): ToolOwner => ({
    threadId: threadId ?? projectId, runId: null, epoch: 0, projectId,
    workspaceId: bound.workspaceIdentity, accountBinding: null,
  });
  const advisoryRecipeDigest = (tool: string, language?: string) => sha(JSON.stringify({ kind: 'code-intelligence-advisory', tool, language }));
  const advisoryEnvironment = () => `${process.platform}/${process.version}`;

  /** Consume a stored M02 approval — single-use, owner-bound, expiry-checked,
   * verified inside a store transaction. The approval must be the one the
   * user issued through `operation.approve` for a prepared operation whose
   * kind and args bind this exact plan or recipe; a plan, recipe or approval
   * id the caller merely supplies cannot satisfy this. */
  const consumeApproval = (owner: ToolOwner, approvalId: string, kind: string, args: Record<string, unknown>) => {
    service.store.internal('code-intelligence.approval.consumed', owner.threadId, () => {
      let approval: ApprovalV1 | null = null;
      try { approval = storedApproval(service.store, approvalId); }
      catch { throw new HarnessError('APPROVAL_REQUIRED', 'The approval is unavailable or malformed.'); }
      if (!approval) throw new HarnessError('APPROVAL_REQUIRED', 'The approval is unavailable or malformed.');
      if (approval.owner.threadId !== owner.threadId)
        throw new HarnessError('APPROVAL_REQUIRED', 'The approval belongs to another owner.');
      if (approval.remainingUses < 1 || approval.expiresAt <= new Date().toISOString())
        throw new HarnessError('APPROVAL_REQUIRED', 'The approval expired or was already consumed.');
      const operation = storedExecutionOperation(service.store, approval.operationId);
      const thread = storedExecutionThread(service.store, owner.threadId);
      if (!operation || !thread || operation.threadId !== owner.threadId || !operation.approved)
        throw new HarnessError('APPROVAL_REQUIRED', 'Approve the prepared operation first.');
      if (approval.actionCommitment !== actionCommitment(operation, thread))
        throw new HarnessError('APPROVAL_REQUIRED', 'The approved action changed; approve the current intent again.');
      if (operation.kind !== kind || digest(operation.args) !== digest(args))
        throw new HarnessError('APPROVAL_REQUIRED', 'The approved operation does not bind this input; approve the current one.');
      service.store.put('approval', approvalId, approval.owner.threadId, { ...approval, remainingUses: 0 });
    });
  };

  const binding = async (projectId: string, threadId?: string) => {
    const bound = await projects.binding(projectId, threadId);
    const identity = bound.workspace?.identity;
    const workspaceIdentity = identity ? sha(`${identity.dev}:${identity.ino}`) : sha(`${bound.project.id}:${bound.path}`);
    return { root: bound.path, workspaceIdentity };
  };

  const unavailableObservation = (input: { workspaceIdentity: string; language: string; beforeDigest: string | null; afterDigest: string; editInvocationId: string | null }): DiagnosticObservationV1 =>
    diagnosticObservationV1Schema.parse({
      version: 1, workspaceIdentity: input.workspaceIdentity, language: input.language, serverIdentity: 'unavailable',
      editInvocationId: input.editInvocationId, documentVersion: 0, beforeDigest: input.beforeDigest,
      afterDigest: input.afterDigest, rangeEncoding: 'UTF16', baselineStatus: 'UNAVAILABLE', diagnostics: [],
      state: 'UNAVAILABLE', observedAt: new Date().toISOString(),
    });

  const recordObservation = (input: { projectId: string; threadId?: string; root: string; path: string; operationId?: string | null; observation: DiagnosticObservationV1 }): DiagnosticRecordV1 => {
    const threadId = input.threadId ?? null;
    const id = sha([input.projectId, threadId, input.observation.workspaceIdentity, input.path].join('\0'));
    const prior = storedDiagnosticRecord(service.store, id);
    const diff = intelligence.diffDiagnostics(prior?.observation ?? null, input.observation);
    const relativePath = relative(input.root, input.path).split(sep).join('/') || input.path;
    const record: DiagnosticRecordV1 = {
      version: 1, id, projectId: input.projectId, threadId, path: input.path, relativePath,
      operationId: input.operationId ?? null, observation: input.observation,
      introduced: diff.introduced, existing: diff.existing, recordedAt: new Date().toISOString(),
    };
    service.store.internal('code-intelligence.observation.recorded', threadId, () => {
      service.store.put(diagnosticRecordKind, id, threadId, record);
      const rows = scanDiagnosticRecords(service.store, input.projectId)
        .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
      for (const stale of rows.slice(200)) service.store.remove(diagnosticRecordKind, stale.id);
      return { id };
    });
    return record;
  };

  const feedDiagnosticObservation = (projectId: string, threadId: string | undefined, bound: { root: string; workspaceIdentity: string }, descriptor: LanguageServerDescriptor, result: DiagnosticObservationV1, startedAt: string) => {
    const errors = result.diagnostics.filter(d => d.severity === 'error').length;
    feed(advisoryOwner(projectId, threadId, bound), {
      version: 1, executionId: `intel-${randomUUID()}`, codeDigest: result.afterDigest,
      dependencyDigest: descriptor.configDigest, recipeDigest: advisoryRecipeDigest('diagnostics', inputLanguage(result)),
      environmentId: advisoryEnvironment(), argv: [descriptor.executable, ...descriptor.argv], cwdIdentity: bound.root,
      phase: 'BUILD', startedAt, endedAt: new Date().toISOString(), exitCode: null,
      outcome: errors > 0 ? 'FAIL' : result.baselineStatus === 'UNAVAILABLE' ? 'UNKNOWN' : 'PASS',
      artifactRefs: [],
      detail: `diagnostics=${result.diagnostics.length} errors=${errors} state=${result.state} baseline=${result.baselineStatus}`.slice(0, 2000),
    });
  };
  const inputLanguage = (result: DiagnosticObservationV1) => result.language;

  /** Connect the production guarded file-write caller to the inert preview
   * registry. The operation itself remains the sole write path; the preview is
   * created only after final exact arguments are known and can never execute. */
  const writeTargetForOperation = (operation: Operation) => {
    if (operation.kind !== 'file.replace') return null;
    const args = operation.args as { resourceId?: unknown; path?: unknown; content?: unknown; expectedSha256?: unknown };
    if (typeof args.content !== 'string' || typeof args.expectedSha256 !== 'string') return null;
    let targetPath = typeof args.path === 'string' ? args.path : null;
    let grantedRoot: string | null = null;
    let grantKind: 'file' | 'project' | null = null;
    let grantPath: string | null = null;
    if (typeof args.resourceId === 'string') {
      const grant = readResourceGrantAuthority(service.store, args.resourceId);
      if (!grant || grant.threadId !== operation.threadId || (grant.kind !== 'file' && grant.kind !== 'project')) return null;
      grantKind = grant.kind;
      grantPath = grant.path;
      if (grant.kind === 'file') targetPath = grant.path;
      else {
        if (typeof args.path !== 'string') return null;
        grantedRoot = grant.path;
        targetPath = resolve(grant.path, args.path);
      }
    }
    if (!targetPath) return null;
    return { content: args.content, expectedSha256: args.expectedSha256, targetPath, grantedRoot, grantKind, grantPath };
  };
  const canonicalWriteTarget = async (target: NonNullable<ReturnType<typeof writeTargetForOperation>>): Promise<string | null> => {
    const canonicalTarget = await canonical(target.targetPath, true).catch(() => null);
    if (!canonicalTarget) return null;
    if (target.grantKind === 'file' && target.grantPath) {
      const canonicalGrant = await canonical(target.grantPath).catch(() => null);
      if (!canonicalGrant || canonicalGrant !== canonicalTarget) return null;
    } else if (target.grantKind === 'project' && target.grantPath) {
      const canonicalRoot = await canonical(target.grantPath).catch(() => null);
      if (!canonicalRoot || !inside(canonicalRoot, canonicalTarget)) return null;
    }
    return canonicalTarget;
  };
  const buildPreviewForOperation = async (operation: Operation, expectedPath?: string): Promise<boolean> => {
    let owner: string | null = null;
    let previewId: string | null = null;
    try {
      const thread = storedExecutionThread(service.store, operation.threadId);
      if (!thread?.projectId) return false;
      const target = writeTargetForOperation(operation);
      if (!target) return false;
      owner = sha(`${thread.projectId}:${operation.threadId}`);
      const canonicalTarget = await canonicalWriteTarget(target);
      if (!canonicalTarget || (expectedPath && canonicalTarget !== expectedPath)) return false;
      const raw = JSON.stringify({ files: [{ path: canonicalTarget, content: target.content }] });
      const preview = previews.begin(owner, fileReplaceSchemaDigest);
      previewId = preview.previewId;
      previews.append(preview.previewId, owner, raw);
      await previews.seal(preview.previewId, owner, async path => {
        const current = await readBoundFile(path, 32 * 1024 * 1024).catch(() => null);
        return current ? sha(current) : null;
      });
      previews.validateFinal(preview.previewId, owner, sha(raw));
      const record: PreviewOperationV1 = {
        version: 1, operationId: operation.id, previewId: preview.previewId,
        projectId: thread.projectId, threadId: operation.threadId, path: canonicalTarget,
        proposedDigest: sha(target.content), createdAt: new Date().toISOString(),
      };
      service.store.internal('code-intelligence.preview.prepared', operation.threadId, () => {
        service.store.put(previewOperationKind, operation.id, operation.threadId, record);
        return { operationId: operation.id };
      });
      return true;
    } catch {
      if (previewId && owner) try { previews.discard(previewId, owner); } catch { /* already terminal or discarded */ }
      return false;
    }
  };
  const previewBuilds = new Map<string, Promise<boolean>>();
  const ensurePreviewForOperation = (operation: Operation): Promise<boolean> => {
    const existingLink = storedPreviewOperation(service.store, operation.id);
    if (existingLink?.threadId === operation.threadId) {
      const owner = sha(`${existingLink.projectId}:${existingLink.threadId}`);
      if (previews.get(existingLink.previewId, owner)) return Promise.resolve(true);
    }
    const pending = previewBuilds.get(operation.id);
    if (pending) return pending;
    const build = buildPreviewForOperation(operation, existingLink?.path).finally(() => previewBuilds.delete(operation.id));
    previewBuilds.set(operation.id, build);
    return build;
  };
  const previewForPreparedOperation = (operation: Operation) => {
    if (!hostFlagEnabled('coding.intelligenceV1', env) || operation.kind !== 'file.replace') return;
    void ensurePreviewForOperation(operation);
  };
  const preparedOperationUnsubscribe = typeof service.onOperationPrepared === 'function'
    ? service.onOperationPrepared(previewForPreparedOperation)
    : () => {};
  const discardPreviewForTerminalOperation = (operation: Operation) => {
    if (operation.kind !== 'file.replace' || operation.status === 'succeeded') return;
    const link = storedPreviewOperation(service.store, operation.id);
    if (!link || link.threadId !== operation.threadId) return;
    const owner = sha(`${link.projectId}:${link.threadId}`);
    try { previews.discard(link.previewId, owner); } catch { /* already settled or discarded */ }
  };
  const terminalOperationUnsubscribe = typeof service.onOperationTerminal === 'function'
    ? service.onOperationTerminal(discardPreviewForTerminalOperation)
    : () => {};

  /** Approval is available only after the host-created preview has complete
   * validated arguments and every target still carries the exact preimage the
   * preview showed. Retrying after a mutation requires a fresh prepared
   * operation/preview; this guard never writes and never approves by itself. */
  const guardPreviewApproval = async (operation: Operation) => {
    if (!hostFlagEnabled('coding.intelligenceV1', env) || operation.kind !== 'file.replace') return;
    const thread = storedExecutionThread(service.store, operation.threadId);
    // Code-intelligence previews are project/workspace scoped. Legacy edits in
    // threads without a project never entered this surface and remain governed
    // by their ordinary operation approval and execution preconditions.
    if (!thread?.projectId) return;
    if (!(await ensurePreviewForOperation(operation)))
      throw new HarnessError('APPROVAL_REQUIRED', 'The exact edit preview is unavailable; prepare the write again.');
    const link = storedPreviewOperation(service.store, operation.id);
    if (!link || link.threadId !== operation.threadId)
      throw new HarnessError('APPROVAL_REQUIRED', 'Wait for the exact edit preview before approving this write.');
    const owner = sha(`${link.projectId}:${link.threadId}`);
    const preview = previews.get(link.previewId, owner);
    if (!preview || preview.state !== 'READY_UNAPPLIED' || !preview.finalArgumentsDigest)
      throw new HarnessError('APPROVAL_REQUIRED', 'The exact edit preview is not ready; rebuild it before approval.');
    const target = writeTargetForOperation(operation);
    if (!target || sha(target.content) !== link.proposedDigest)
      throw new HarnessError('PRECONDITION_FAILED', 'The approved write no longer matches its preview; prepare it again.');
    const canonicalTarget = await canonicalWriteTarget(target);
    if (!canonicalTarget)
      throw new HarnessError('CAPABILITY_DENIED', 'The edit preview target no longer resolves inside its grant.');
    const current = await readBoundFile(canonicalTarget, 32 * 1024 * 1024).catch(() => null);
    const previewTarget = preview.targetFiles.find(file => file.path === canonicalTarget);
    if (!current || !previewTarget?.beforeDigest || sha(current) !== previewTarget.beforeDigest || sha(current) !== target.expectedSha256)
      throw new HarnessError('PRECONDITION_FAILED', 'The file changed after preview; prepare a fresh exact edit preview.');
  };
  const approvalGuardUnsubscribe = typeof service.onOperationApprovalGuard === 'function'
    ? service.onOperationApprovalGuard(guardPreviewApproval)
    : () => {};

  const settlePreviewForCompletedWrite = (operation: Operation, evidence: { path: string; sha256: string; bytes: number }) => {
    const link = storedPreviewOperation(service.store, operation.id);
    if (!link || link.threadId !== operation.threadId) return;
    const owner = sha(`${link.projectId}:${link.threadId}`);
    const preview = previews.get(link.previewId, owner);
    if (!preview || preview.state !== 'READY_UNAPPLIED') return;
    try { previews.settle(link.previewId, owner, evidence.sha256 === link.proposedDigest ? 'APPLIED' : 'CONFLICT'); }
    catch { /* a superseded or invalidated preview remains truthful */ }
  };

  const observeCompletedWrite = async (operation: Operation, evidence: { path: string; sha256: string; bytes: number }) => {
    if (!hostFlagEnabled('coding.intelligenceV1', env) || operation.kind !== 'file.replace' || operation.status !== 'succeeded') return;
    const thread = storedExecutionThread(service.store, operation.threadId);
    if (!thread?.projectId || !thread.workspaceId) return;
    const language = languageForPath(evidence.path);
    if (!language) return;
    const bound = await binding(thread.projectId, thread.id);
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
      observation = await intelligence.observe({
        workspaceIdentity: bound.workspaceIdentity, root: bound.root, language, descriptor, profileDigest,
        path, beforeDigest, afterDigest: evidence.sha256, text: bytes.toString('utf8'),
        editInvocationId: operation.id, wait: 'delayed', signal: detachedSignal(),
      });
      feedDiagnosticObservation(thread.projectId, thread.id, bound, descriptor, observation, startedAt);
    } catch {
      observation = unavailableObservation({ workspaceIdentity: bound.workspaceIdentity, language, beforeDigest, afterDigest: evidence.sha256, editInvocationId: operation.id });
    }
    recordObservation({ projectId: thread.projectId, threadId: thread.id, root: bound.root, path, operationId: operation.id, observation });
  };
  const completedWriteUnsubscribe = typeof service.onCompletedWrite === 'function'
    ? service.onCompletedWrite((operation, evidence) => {
      settlePreviewForCompletedWrite(operation, evidence);
      void observeCompletedWrite(operation, evidence).catch(() => {});
    })
    : () => {};

  const observeSchema = z.strictObject({
    threadId: identifier.optional(), language: z.string().min(1).max(64), path: z.string().min(1).max(4096),
    text: z.string().max(4 * 1024 * 1024), beforeDigest: Sha256Hex.nullable().optional(),
    editInvocationId: z.string().max(256).nullable().optional(), wait: z.enum(['inline', 'delayed']).optional(),
  });
  const navigateSchema = z.strictObject({
    threadId: identifier.optional(), language: z.string().min(1).max(64), path: z.string().min(1).max(4096),
    text: z.string().max(4 * 1024 * 1024).optional(), kind: z.enum(['definition', 'references', 'implementation', 'hover']),
    position: z.strictObject({ line: z.number().int().nonnegative(), character: z.number().int().nonnegative() }),
  });
  const previewSchema = z.strictObject({
    threadId: identifier.optional(), previewId: z.string().max(128).optional(),
    schemaDigest: Sha256Hex.optional(), chunk: z.string().max(1024 * 1024).optional(),
    finalArgumentsDigest: Sha256Hex.optional(), outcome: z.enum(['APPLIED', 'CONFLICT']).optional(),
    operationIds: z.array(identifier).max(64).optional(),
    command: z.enum(['begin', 'append', 'seal', 'validate', 'settle', 'discard']),
  });
  const renameSchema = z.strictObject({
    threadId: identifier.optional(), language: z.string().min(1).max(64).optional(), path: z.string().max(4096).optional(),
    text: z.string().max(4 * 1024 * 1024).optional(), position: z.strictObject({ line: z.number().int().nonnegative(), character: z.number().int().nonnegative() }).optional(),
    newName: z.string().max(512).optional(), approvalId: z.string().min(1).max(256).optional(), plan: z.unknown().optional(), planId: renamePlanIdSchema.optional(),
    command: z.enum(['plan', 'prepare', 'apply', 'recover', 'inspect']),
  });
  const debugSchema = z.strictObject({
    threadId: identifier.optional(), sessionId: z.string().max(128).optional(), approvalId: z.string().min(1).max(256).optional(),
    recipe: z.strictObject({ recipeId: z.string().min(1).max(256), executableDigest: Sha256Hex, confinementProfile: z.string().min(1).max(256) }).optional(),
    command: z.string().min(1).max(64), args: z.record(z.string(), z.unknown()).optional(),
  });

  app.register(async scope => {
    scope.addHook('onSend', async (_request, reply, payload) => { reply.header('Cache-Control', 'no-store'); return payload; });

    scope.get('/api/projects/:projectId/intelligence/capability', async request => {
      z.strictObject({ projectId: identifier }).parse(request.params);
      z.strictObject({ threadId: identifier.optional() }).parse(request.query);
      const backendSelection = selectBackend(options.approvedBackendId, options.backends ?? []);
      return {
        intelligence: hostFlagEnabled('coding.intelligenceV1', env),
        rename: hostFlagEnabled('coding.renameV1', env),
        debugger: hostFlagEnabled('coding.debuggerV1', env),
        languageServers: Object.fromEntries(Object.keys(APPROVED_SERVERS).map(language => [language, languageServerExecutionAvailable && installedExecutable(APPROVED_SERVERS[language]!.executable) !== null])),
        executionBackend: backendSelection.status === 'SELECTED' && backendSelection.backend && hasCurrentPlatformProof(backendSelection.backend) ? 'available' : backendSelection.status,
        debuggerBackend: debug !== null,
      };
    });

    scope.get('/api/projects/:projectId/intelligence/problems', async request => {
      gate('coding.intelligenceV1');
      const { projectId } = z.strictObject({ projectId: identifier }).parse(request.params);
      const query = z.strictObject({ threadId: identifier.optional() }).parse(request.query);
      await binding(projectId, query.threadId);
      const rows = scanDiagnosticRecords(service.store, projectId)
        .filter(row => query.threadId === undefined || row.threadId === query.threadId)
        .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)).slice(0, 100);
      return { problems: rows.map(row => ({ id: row.id, relativePath: row.relativePath, operationId: row.operationId, recordedAt: row.recordedAt, observation: row.observation, introduced: row.introduced, existing: row.existing })) };
    });

    scope.get('/api/projects/:projectId/previews', async request => {
      gate('coding.intelligenceV1');
      const { projectId } = z.strictObject({ projectId: identifier }).parse(request.params);
      const query = z.strictObject({ threadId: identifier.optional() }).parse(request.query);
      await binding(projectId, query.threadId);
      return { previews: previews.list(sha(`${projectId}:${query.threadId ?? ''}`)) };
    });

    scope.post('/api/projects/:projectId/intelligence/diagnostics', { bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
      const client = clientSignal(request, reply);
      gate('coding.intelligenceV1');
      const { projectId } = z.strictObject({ projectId: identifier }).parse(request.params);
      const input = observeSchema.parse(request.body);
      const bound = await binding(projectId, input.threadId);
      const resolved = resolve(bound.root, input.path);
      const canonicalTarget = await canonical(resolved, true).catch(() => null);
      if (!canonicalTarget || (canonicalTarget !== bound.root && !canonicalTarget.startsWith(bound.root + sep)))
        throw new HarnessError('CAPABILITY_DENIED', 'Diagnostics require a file path inside the project.');
      const descriptor = await languageServerDescriptor(input.language);
      const startedAt = new Date().toISOString();
      const result = await intelligence.observe({
        workspaceIdentity: bound.workspaceIdentity, root: bound.root, language: input.language,
        descriptor, profileDigest,
        path: canonicalTarget, beforeDigest: input.beforeDigest ?? null, afterDigest: sha(input.text), text: input.text,
        editInvocationId: input.editInvocationId ?? null, wait: input.wait ?? 'delayed', signal: client,
      });
      feedDiagnosticObservation(projectId, input.threadId, bound, descriptor, result, startedAt);
      recordObservation({ projectId, threadId: input.threadId, root: bound.root, path: canonicalTarget, operationId: input.editInvocationId ?? null, observation: result });
      return result;
    });

    scope.post('/api/projects/:projectId/intelligence/navigate', { bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
      const client = clientSignal(request, reply);
      gate('coding.intelligenceV1');
      const { projectId } = z.strictObject({ projectId: identifier }).parse(request.params);
      const input = navigateSchema.parse(request.body);
      const bound = await binding(projectId, input.threadId);
      const resolved = resolve(bound.root, input.path);
      const canonicalTarget = await canonical(resolved).catch(() => null);
      if (!canonicalTarget || (canonicalTarget !== bound.root && !canonicalTarget.startsWith(bound.root + sep)))
        throw new HarnessError('CAPABILITY_DENIED', 'Navigation requires an existing file inside the project.');
      const text = input.text ?? (await readBoundFile(canonicalTarget, 4 * 1024 * 1024)).toString('utf8');
      return intelligence.navigate({
        root: bound.root, path: canonicalTarget, language: input.language, descriptor: await languageServerDescriptor(input.language),
        profileDigest, kind: input.kind, position: input.position, grantedRoots: [bound.root],
        signal: client, text, afterDigest: sha(text),
      });
    });

    scope.post('/api/projects/:projectId/previews', { bodyLimit: 2 * 1024 * 1024, config: { desktopRequestBudget: 'preview' } }, async request => {
      gate('coding.intelligenceV1');
      const { projectId } = z.strictObject({ projectId: identifier }).parse(request.params);
      const input = previewSchema.parse(request.body);
      // Ownership is scoped to the streaming thread inside the project; a
      // sibling thread is a different owner and can never address the preview.
      const bound = await binding(projectId, input.threadId);
      const owner = sha(`${projectId}:${input.threadId ?? ''}`);
      // Bound read of a preview target's current preimage under the admitted
      // project root; a missing or unreadable target keeps its baseline
      // unknown rather than guessing it. Containment is proven on canonical
      // paths so a link inside the project cannot fingerprint an outside file.
      const boundRoot = await realpath(bound.root);
      const boundDigest = async (path: string): Promise<string | null> => {
        const resolved = resolve(boundRoot, path);
        if (resolved !== boundRoot && !resolved.startsWith(boundRoot + sep)) return null;
        try {
          const canonical = await realpath(resolved);
          if (canonical !== boundRoot && !canonical.startsWith(boundRoot + sep)) return null;
          return sha(await readBoundFile(canonical, CODE_INTELLIGENCE_LIMITS.previewBufferBytes));
        } catch { return null; }
      };
      switch (input.command) {
        case 'begin': {
          if (!input.schemaDigest) throw new HarnessError('INVALID_INPUT', 'A preview requires the tool schema digest.');
          return previews.begin(owner, input.schemaDigest);
        }
        case 'append': {
          if (!input.previewId || input.chunk === undefined) throw new HarnessError('INVALID_INPUT', 'Append requires a previewId and a chunk.');
          return previews.append(input.previewId, owner, input.chunk);
        }
        case 'seal': {
          if (!input.previewId) throw new HarnessError('INVALID_INPUT', 'Seal requires a previewId.');
          return previews.seal(input.previewId, owner, boundDigest);
        }
        case 'validate': {
          if (!input.previewId || !input.finalArgumentsDigest) throw new HarnessError('INVALID_INPUT', 'Validate requires a previewId and the final arguments digest.');
          return previews.validateFinal(input.previewId, owner, input.finalArgumentsDigest);
        }
        case 'settle': {
          if (!input.previewId) throw new HarnessError('INVALID_INPUT', 'Settle requires a previewId.');
          const preview = previews.get(input.previewId, owner);
          if (!preview) throw new HarnessError('NOT_FOUND', 'Unknown edit preview.');
          // The outcome is host-derived, never client-declared: APPLIED is
          // reachable only through committed approved writes covering every
          // sealed target — the receipt must have landed on this workspace's
          // file and the file must still hold exactly the proposed bytes.
          // Anything else is drift and settles CONFLICT.
          if (input.outcome === 'CONFLICT') return previews.settle(input.previewId, owner, 'CONFLICT');
          const receipts = input.operationIds ?? [];
          const covered = async (target: { path: string; beforeDigest: string | null; proposedDigest: string }): Promise<boolean> => {
            const sealedAt = await realpath(resolve(boundRoot, target.path)).catch(() => null);
            for (const id of receipts) {
              const operation = storedExecutionOperation(service.store, id);
              const args = operation?.args as { resourceId?: unknown; path?: unknown; expectedSha256?: unknown; content?: unknown } | undefined;
              if (!operation || operation.kind !== 'file.replace' || operation.status !== 'succeeded' || !operation.approved
                || operation.threadId !== input.threadId || args?.path !== target.path
                || args.expectedSha256 !== target.beforeDigest
                || typeof args.content !== 'string' || sha(args.content) !== target.proposedDigest
                || typeof args.resourceId !== 'string') continue;
              const grant = readResourceGrantAuthority(service.store, args.resourceId);
              if (!grant || grant.threadId !== input.threadId) continue;
              // `executeDomainOperation` resolves args.path against the
              // operation's grant, not the preview's workspace: the receipt
              // only covers this target when both resolve to the same file.
              const wrote = await realpath(resolve(grant.path, args.path as string)).catch(() => null);
              if (wrote !== null && wrote === sealedAt) return true;
            }
            return false;
          };
          let uncovered = false;
          for (const target of preview.targetFiles) {
            const current = await boundDigest(target.path);
            if (await covered(target)) {
              // The approved write changed the file legitimately; only a
              // post-write mutation counts as conflict.
              if (current !== target.proposedDigest) return previews.settle(input.previewId, owner, 'CONFLICT');
            } else if (current !== target.beforeDigest) {
              return previews.settle(input.previewId, owner, 'CONFLICT');
            } else uncovered = true;
          }
          if (uncovered)
            throw new HarnessError('APPROVAL_REQUIRED', 'An edit preview settles APPLIED only through committed approved writes covering every sealed target.');
          return previews.settle(input.previewId, owner, 'APPLIED');
        }
        case 'discard': {
          if (!input.previewId) throw new HarnessError('INVALID_INPUT', 'Discard requires a previewId.');
          previews.discard(input.previewId, owner);
          return { discarded: true };
        }
      }
    });

    scope.post('/api/projects/:projectId/intelligence/rename', { bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
      const client = clientSignal(request, reply);
      const { projectId } = z.strictObject({ projectId: identifier }).parse(request.params);
      const input = renameSchema.parse(request.body);
      if (input.command !== 'inspect') gate('coding.renameV1');
      const bound = await binding(projectId, input.threadId);
      switch (input.command) {
        case 'plan': {
          if (!input.language || !input.path || !input.position || !input.newName)
            throw new HarnessError('INVALID_INPUT', 'Plan requires language, path, position and newName.');
          const resolved = resolve(bound.root, input.path);
          const canonicalTarget = await canonical(resolved).catch(() => null);
          if (!canonicalTarget || (canonicalTarget !== bound.root && !canonicalTarget.startsWith(bound.root + sep)))
            throw new HarnessError('CAPABILITY_DENIED', 'Rename planning requires an existing file inside the project.');
          const text = input.text ?? (await readBoundFile(canonicalTarget, 4 * 1024 * 1024)).toString('utf8');
          const plan = await intelligence.planRename({
            root: bound.root, descriptor: await languageServerDescriptor(input.language), profileDigest,
            path: canonicalTarget, language: input.language, position: input.position, newName: input.newName,
            grantedRoots: [bound.root], workspaceIdentity: bound.workspaceIdentity, approvalId: input.approvalId ?? randomUUID(),
            signal: client, text, afterDigest: sha(text),
          });
          const review = [];
          for (const target of plan.textEdits) {
            const bytes = await readBoundFile(target.path, 32 * 1024 * 1024);
            const source = bytes.toString('utf8');
            review.push({
              path: target.path,
              beforeDigest: sha(bytes),
              hunks: target.edits.map(edit => ({ range: edit.range, beforeText: extractTextEdit(source, edit.range, 'UTF16'), afterText: edit.newText })),
            });
          }
          return { plan, review };
        }
        case 'prepare': {
          if (!input.threadId) throw new HarnessError('INVALID_INPUT', 'Preparing rename approval requires a threadId.');
          if (!input.plan) throw new HarnessError('INVALID_INPUT', 'Prepare requires the reviewed plan.');
          const plan = renamePlanV1Schema.parse(input.plan);
          if (plan.workspaceIdentity !== bound.workspaceIdentity)
            throw new HarnessError('PRECONDITION_FAILED', 'The reviewed rename plan belongs to another workspace.');
          const args = {
            plan, workspaceIdentity: bound.workspaceIdentity,
            exactApprovalId: plan.exactApprovalId, grantedRoots: [bound.root],
          };
          return service.prepareCodeIntelligenceOperation(input.threadId, 'code-intelligence.rename.apply', args,
            { planDigest: digest(plan), workspaceIdentity: bound.workspaceIdentity },
            `Apply reviewed rename ${plan.planId} across ${plan.textEdits.length} file${plan.textEdits.length === 1 ? '' : 's'} with exact preimages and recovery journal`);
        }
        case 'apply': {
          if (!input.plan || !input.approvalId) throw new HarnessError('INVALID_INPUT', 'Apply requires the reviewed plan and approval.');
          const plan = renamePlanV1Schema.parse(input.plan);
          consumeApproval(advisoryOwner(projectId, input.threadId, bound), input.approvalId,
            'code-intelligence.rename.apply', { plan, workspaceIdentity: bound.workspaceIdentity, exactApprovalId: plan.exactApprovalId, grantedRoots: [bound.root] });
          return intelligence.applyRename({ plan, approvalId: plan.exactApprovalId, journalRoot, grantedRoots: [bound.root], signal: client });
        }
        case 'inspect': {
          if (!input.planId) throw new HarnessError('INVALID_INPUT', 'Inspect requires a planId.');
          const planId = input.planId;
          const journalPath = renameJournalPath(journalRoot, planId);
          const journal = await readRenameJournal(dirname(journalPath), planId);
          const entries = [];
          const canonicalRoot = await canonical(bound.root);
          for (const record of journal.entries) {
            if (!inside(bound.root, record.path))
              throw new HarnessError('CAPABILITY_DENIED', 'The recovery journal targets a file outside the project root.');
            let disposition = record.disposition, detail: string | undefined;
            if (!journal.resolved && disposition === 'Unchanged') {
              const resolvedTarget = await canonical(record.path).catch(() => null);
              if (!resolvedTarget || !inside(canonicalRoot, resolvedTarget)) {
                disposition = 'Conflict';
                detail = resolvedTarget ? 'The file resolves outside the project root; manual recovery is required.' : 'The file is missing.';
              } else {
                const current = await readBoundFile(resolvedTarget, 32 * 1024 * 1024).catch(() => null);
                const currentDigest = current ? sha(current) : null;
                if (record.postimage !== null && currentDigest === record.postimage) {
                  disposition = 'Conflict';
                  detail = 'The durable journal did not record completion; current bytes match the postimage. Run recovery to reconcile.';
                } else if (currentDigest !== record.preimage) {
                  disposition = 'Conflict';
                  detail = currentDigest === null ? 'The file is missing.' : 'The file matches neither recorded image; manual recovery is required.';
                }
              }
            }
            entries.push({ path: record.path, disposition, ...(detail ? { detail } : {}) });
          }
          const conflicted = entries.some(record => record.disposition === 'Conflict');
          return renameRecoveryResultSchema.parse({
            planId: journal.planId,
            state: conflicted || !journal.resolved ? 'PARTIAL_RECOVERY_REQUIRED' : entries.some(record => record.disposition === 'Restored') ? 'RECOVERED' : 'APPLIED',
            entries,
          });
        }
        case 'recover': {
          if (!input.planId) throw new HarnessError('INVALID_INPUT', 'Recover requires a planId.');
          return intelligence.recoverRename({ journalRoot, planId: input.planId, grantedRoots: [bound.root], signal: client });
        }
      }
    });

    scope.post('/api/projects/:projectId/debug', { bodyLimit: 256 * 1024 }, async (request, reply) => {
      const client = clientSignal(request, reply);
      gate('coding.debuggerV1');
      const { projectId } = z.strictObject({ projectId: identifier }).parse(request.params);
      const input = debugSchema.parse(request.body);
      const owner = debugOwner(projectId, input.threadId);
      if (!debug) throw new HarnessError('UNSUPPORTED', 'No proven debugger backend is installed on this host.');
      const debugEvidence = (recipe: { recipeId: string; executableDigest: string; confinementProfile: string }) => {
        const selection = selectBackend(options.approvedBackendId, options.backends ?? []);
        const backend = selection.status === 'SELECTED' ? selection.backend : null;
        const proof = backend?.proof ?? null;
        const backendRecord = {
          version: 1, kind: 'debug-backend-environment', backendId: backend?.backendId ?? null,
          platform: backend?.platform ?? null, platformProofRef: proof?.platformProofRef ?? null,
          proofStatus: proof?.status ?? null, proofRecordedAt: proof?.recordedAt ?? null,
        };
        return {
          codeDigest: recipe.executableDigest,
          dependencyDigest: sha(JSON.stringify(backendRecord)),
          recipeDigest: digest(recipe),
          environmentId: `debug-env-${sha(JSON.stringify(backendRecord)).slice(0, 32)}`,
        };
      };
      const feedDebug = (command: string, outcome: 'PASS' | 'FAIL' | 'UNKNOWN', detail: string, recipe: { recipeId: string; executableDigest: string; confinementProfile: string }) => {
        const evidence = debugEvidence(recipe);
        feed({ threadId: input.threadId ?? projectId, runId: null, epoch: 0, projectId, workspaceId: null, accountBinding: null }, {
          version: 1, executionId: `debug-${randomUUID()}`, codeDigest: evidence.codeDigest, dependencyDigest: evidence.dependencyDigest,
          recipeDigest: evidence.recipeDigest,
          environmentId: evidence.environmentId, argv: ['debug', command], cwdIdentity: projectId,
          phase: 'TEST', startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), exitCode: null,
          outcome, artifactRefs: [], detail: detail.slice(0, 2000),
        });
      };
      const sessionRecipe = (sessionId: string) => {
        const session = debug.get(sessionId, owner);
        return session ? { recipeId: session.approvedRecipe, executableDigest: session.executableIdentity, confinementProfile: session.confinementProfile } : null;
      };
      if (input.command === 'launch') {
        if (!input.recipe || !input.approvalId) throw new HarnessError('INVALID_INPUT', 'Launch requires the approved recipe and its approval.');
        const bound = await binding(projectId, input.threadId);
        consumeApproval(advisoryOwner(projectId, input.threadId, bound), input.approvalId,
          'code-intelligence.debug.launch', { recipeDigest: digest(input.recipe), workspaceIdentity: bound.workspaceIdentity });
        const launched = await debug.launch({ owner, recipe: input.recipe, signal: client });
        feedDebug('launch', launched.state === 'UNKNOWN' ? 'UNKNOWN' : 'PASS', `debug launch recipe=${input.recipe.recipeId} state=${launched.state}`, input.recipe);
        return launched;
      }
      if (!input.sessionId) throw new HarnessError('INVALID_INPUT', 'The command requires a sessionId.');
      if ((['threads', 'stackTrace', 'scopes', 'variables'] as const).includes(input.command as never)) {
        const inspected = await debug.inspect(input.sessionId, owner, input.command as 'threads', input.args ?? {}, client);
        const recipeForEvidence = sessionRecipe(input.sessionId);
        if (recipeForEvidence) feedDebug(input.command, 'PASS', `debug inspect ${input.command}`, recipeForEvidence);
        return inspected;
      }
      if (input.command === 'terminate') { const recipeForEvidence = sessionRecipe(input.sessionId); await debug.terminate(input.sessionId, owner, client); if (recipeForEvidence) feedDebug('terminate', 'PASS', 'debug session terminated', recipeForEvidence); return { terminated: true }; }
      if (!(DEBUG_EFFECT_COMMANDS as readonly string[]).includes(input.command))
        throw new HarnessError('CAPABILITY_DENIED', 'Unknown debug command.');
      if (!input.approvalId) throw new HarnessError('APPROVAL_REQUIRED', 'Effectful debug commands require current approval.');
      const bound = await binding(projectId, input.threadId);
      const effectInput = {
        sessionId: input.sessionId, command: input.command,
        argsDigest: digest(input.args ?? {}), workspaceIdentity: bound.workspaceIdentity,
      };
      const admission = () => consumeApproval(advisoryOwner(projectId, input.threadId, bound), input.approvalId!,
        'code-intelligence.debug.effect', effectInput);
      const effected = await debug.effect(input.sessionId, owner, input.command as 'continue', input.args ?? {}, client, admission);
      const recipeForEvidence = sessionRecipe(input.sessionId);
      if (recipeForEvidence) feedDebug(input.command, 'PASS', `debug effect ${input.command}`, recipeForEvidence);
      return effected;
    });
  });

  app.addHook('onClose', async () => { completedWriteUnsubscribe(); preparedOperationUnsubscribe(); terminalOperationUnsubscribe(); approvalGuardUnsubscribe(); await intelligence.dispose(); await debug?.dispose(detachedSignal()); });
}
