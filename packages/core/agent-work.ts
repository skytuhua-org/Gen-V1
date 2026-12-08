import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import Ajv from 'ajv';
import {z} from 'zod';
import {Store, digest} from '../storage/store.ts';
import {Sha256Hex} from '../contracts/hashing.ts';
import {HarnessError, type DataRecord, type ResourceGrant, type RunContext, type RuntimeEvent, type Thread, type ToolCall} from '../contracts/index.ts';
import {attemptUsageInputV1Schema, type AttemptUsageInputV1} from '../contracts/token-efficiency.ts';
import {TaskAttemptEvidenceLog, modelAttemptDigest} from '../runtime/request-metrics.ts';
import type {CapabilityFlagKey} from './capability-flags.ts';
import {AgentInbox} from './agent-inbox.ts';
import {modelProvider} from './accounts.ts';
import {
  AGENT_WORK_LIMITS,
  AGENT_WORK_TERMINAL_STATES,
  AgentWorkAdmissionV1Schema,
  AgentWorkV1Schema,
  agentResultSchemaFor,
  type AgentWorkAdmissionV1,
  type AgentWorkRole,
  type AgentWorkV1,
} from '../contracts/agent-work.ts';
import type {ProvisionManifestV1,RepositoryGroupV1} from '../contracts/workspace-checkpoints.ts';

/** Live-dispatch surface over the native runtime adapter. The coordinator
 * owns ordering, dedupe and bookkeeping; the adapter owns model history. */
export interface AgentWorkSend {
  inputId: string;
  kind: string;
  text: string;
  /** Exact child run authority under which the adapter is asked to accept the input. */
  owner: RunContext;
}
export interface AgentWorkSendReceipt {
  inputId: string;
  owner: RunContext;
  /** Stable adapter/native receipt identity; transport success alone is not delivery. */
  receiptId: string;
  entered: true;
}
export interface AgentWorkChild {
  /** True only when the adapter declares a demonstrated live-steer channel. */
  supportsLiveSteer: boolean;
  /** Resolves with an explicit adapter input-entry receipt, rejects on ambiguity or failure. */
  send(input: AgentWorkSend): Promise<AgentWorkSendReceipt>;
  cancel(): Promise<void>;
  /** Resolves once the adapter has released its native resources. */
  dispose(): Promise<void>;
}

/** The trusted host factory supplies an independent final census of this run's
 * attempted dispatches. A result, ACK, SDK aggregate or teardown cannot seal it. */
export interface AgentWorkChildUsageSink {
  record(receipt: AttemptUsageInputV1): boolean;
  seal(owner: RunContext, attemptIds: readonly string[]): boolean;
}

interface CodeWorktreeProof { worktreeId: string; path: string; profileDigest: string; allocationId?: string; backendProofRef?: string }
export interface QaProof { verifierId: string }

export interface AgentWorkHooks {
  store: Store;
  assertRun: (ctx: RunContext) => void;
  isEnabled: (key: CapabilityFlagKey) => boolean;
  qaEnabled?: () => boolean;
  observedUsage?: (work: AgentWorkV1) => {tokens: number | null; ms: number | null} | null;
  /** Registered host capabilities proving a role may run. Absent => ROLE_UNAVAILABLE. */
  roleProofs?: {
    codeWorktree?: (ctx: RunContext, target: {workId: string; childThreadId: string; approvalId?: string; allocationOperationId?: string; provisionManifest?: ProvisionManifestV1; repositoryGroup?: RepositoryGroupV1}) => Promise<CodeWorktreeProof | null> | CodeWorktreeProof | null;
    qa?: (ctx: RunContext, admission: AgentWorkAdmissionV1) => Promise<QaProof> | QaProof;
  };
  /** Effect entry points scoped to each gated role. Read roles never reach these. */
  roleHandlers?: {
    codeWorktree?: (call: ToolCall, work: AgentWorkV1) => Promise<unknown>;
    qa?: (call: ToolCall, work: AgentWorkV1) => Promise<unknown>;
  };
  /** Typed evidence verifier: decides whether a durable record authoritatively
   * proves the reported output's claimed requirements. Absent => the default
   * M06-style checks (trusted host provenance, passing outcome, requirement
   * binding) apply. Record existence alone is never acceptance. */
  evidenceVerifier?: (input: {work: AgentWorkV1; requirementIds: string[]; record: DataRecord; ref: {id: string; revision: number}}) => Promise<{accepted: boolean; reason?: string}> | {accepted: boolean; reason?: string};
  /** Read-only resource access for the read roles; always invoked with write=false. */
  resourceResolver?: (grant: ResourceGrant, write: boolean, call: ToolCall) => Promise<unknown> | unknown;
  /** Global reservation limits; failed and cancelled work still counts. */
  globalBudget?: {tokens: number | null; ms: number | null};
  /** Explicit private host qualification. Existing factories receive no usage sink by default. */
  captureAttemptUsage?: boolean;
  /** Typed native runtime factory. `ctx` resolves the work's current child
   * run context (threadId/runId/epoch) at call time — the runId is minted
   * only when the work records RUNNING, so it must be read lazily. */
  runtimeFactory?: (work: AgentWorkV1, spec: {prompt: string; grants: ResourceGrant[]; allowSpawn: false; ctx: () => RunContext; usage?: AgentWorkChildUsageSink}) => Promise<AgentWorkChild> | AgentWorkChild;
  /** M11 operator-approved static new-child model routing. Null preserves the
   * pre-feature parent binding only when the host feature is disabled; an
   * enabled host resolver throws rather than silently falling back. */
  newTaskProfile?: (role: AgentWorkRole) => Promise<{providerId: string; accountId: string | null; modelId: string; thinkingLevel?: string | null} | null> | {providerId: string; accountId: string | null; modelId: string; thinkingLevel?: string | null} | null;
}

interface LiveWork { child: AgentWorkChild; runId: string; delivery: Promise<void>; usageOwner?: RunContext }
interface ClosingWork { child: AgentWorkChild; cancel: boolean; result: Promise<void>; failed: boolean; owner?: RunContext }
interface BudgetLedger { reservedTokens: number; reservedMs: number; spentTokens: number; spentMs: number; admitted: number; completed: number; failed: number; cancelled: number; interrupted: number }
type ChildSettlement = 'COMPLETED_REPORTED' | 'FAILED' | 'CANCELLED' | 'INTERRUPTED';
interface ChildUsageEpoch {
  parentOwner: RunContext;
  childOwner: AgentWorkV1['childOwner'];
  modelId: string | null;
  accountId: string | null;
  requestedTokens: number | null;
  chargedTokens: number;
  knownTokens: number | null;
  actualTokens: number | null;
  budgetFloor: number;
  settlement: ChildSettlement | null;
  teardownConfirmed: boolean;
  attemptDigests: string[];
  census: string[] | null;
  overflow: boolean;
}
interface AdmissionRecord { workId: string; commandId: string; admission: AgentWorkAdmissionV1; bindingDigest: string; grants: ResourceGrant[]; proofMeta: Record<string, unknown>; createdAt: string }
interface WorkArtifact { id: string; workId: string; kind: 'raw-output' | 'late-output'; value: string; createdAt: string }

/** Path containment for grant paths, normalized for Windows separators and
 * case; a grant outside the proven worktree loses its writable bit. */
function pathWithin(candidate: string, root: string): boolean {
  const norm = (value: string) => resolve(value).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const parent = norm(root), child = norm(candidate);
  return child === parent || child.startsWith(parent + '/');
}

const WORK_KIND = 'agentWork';
const ADMISSION_KIND = 'agentWorkAdmission';
const ARTIFACT_KIND = 'agentWorkArtifact';
const BUDGET_KIND = 'agentWorkBudget';
const BUDGET_ID = 'global';
const CHILD_USAGE_KIND = 'privateAgentWorkUsageEpoch';
const CHILD_ATTEMPT_LIMIT = 256;
const childUsageId = (workId: string, epoch: number) => `${workId}:${epoch}`;
const OUTPUT_PROVENANCE = 'harness:agent-output';
/** Host-authoritative M06 verification provenance. Only records written by a
 * trusted verifier may prove a reported output; model-authored records
 * (harness:agent-output) never prove themselves. */
const VERIFICATION_PROVENANCE = 'harness:verification';
const outId = (workId: string) => `agent-output:${workId}`;

const ajv = new Ajv({allErrors: true, strict: false, validateFormats: false});

/** Tools each role may call. Anything else is denied before any effect. */
const READ_TOOLS = new Set(['repository_files', 'repository_search', 'repository_read', 'repository_status', 'repository_diff', 'repository_log', 'text_import', 'knowledge_publish', 'skills_list', 'skill_view']);
const QA_TOOLS = new Set(['verification.run', 'verification.observe', 'context.read']);
const WORKTREE_TOOLS = new Set(['worktree.read', 'worktree.write', 'worktree.git', 'worktree_read', 'worktree_write', 'worktree_git']);

/** Metadata uses the same role allowlists as the effect gate below. */
export function agentWorkToolNames(role: AgentWorkRole): readonly string[] {
  const tools = role === 'CODE_WORKTREE' ? WORKTREE_TOOLS : role === 'QA' ? QA_TOOLS : READ_TOOLS;
  return ['agent_result', 'agent_progress', ...tools];
}

const EMPTY_LEDGER: BudgetLedger = {reservedTokens: 0, reservedMs: 0, spentTokens: 0, spentMs: 0, admitted: 0, completed: 0, failed: 0, cancelled: 0, interrupted: 0};

/* Durable agent-work rows are authority for child custody, exactly-once
 * admission/resume, resource delegation, output evidence and budget accounting.
 * Validate interpreted fields plus exact storage key/custody before use. */
function invalidAgentWorkState(): never {
  throw new HarnessError('AGENT_WORK_STORE_INVALID', 'Durable agent work state is invalid.');
}
function checkedAgentWorkState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidAgentWorkState();
  return parsed.data;
}
function agentWorkJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidAgentWorkState(); }
}
function agentWorkRow(store: Store, kind: string, id: string): {threadId: string | null; value: unknown} | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as {threadId: string | null; body: string} | undefined;
  return row === undefined ? null : {threadId: row.threadId, value: agentWorkJson(row.body)};
}
function agentWorkRows(store: Store, kind: string, threadId?: string): {id: string; threadId: string | null; value: unknown}[] {
  const rows = (threadId === undefined
    ? store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind)
    : store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all(kind, threadId)) as {id: string; threadId: string | null; body: string}[];
  return rows.map(row => ({id: row.id, threadId: row.threadId, value: agentWorkJson(row.body)}));
}
const agentRowId = z.string().min(1).max(500);
const safeCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const agentThreadSchema = z.looseObject({
  id: z.string().min(1), epoch: z.number().int().nonnegative(), runId: z.string().nullable(), modelId: z.string().nullable(), sessionPath: z.string().nullable(),
  accountId: z.string().nullable().optional(), projectId: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(),
  kind: z.enum(['main', 'side', 'delegate']).optional(), parentThreadId: z.string().optional(), jobId: z.string().optional(), projectName: z.string().nullable(),
});
const agentResourceSchema = z.looseObject({
  id: agentRowId, threadId: z.string().min(1), kind: z.enum(['project', 'file', 'database', 'export', 'attachment']),
  path: z.string().min(1), label: z.string(), writable: z.boolean(), createdAt: z.string().min(1),
});
const agentDataSchema = z.looseObject({
  id: agentRowId, threadId: z.string().min(1), revision: z.number().int().positive(), value: z.unknown(), provenance: z.string().min(1), createdAt: z.string().min(1),
});
const agentBudgetLedgerSchema = z.strictObject({
  reservedTokens: safeCount, reservedMs: safeCount, spentTokens: safeCount, spentMs: safeCount,
  admitted: safeCount, completed: safeCount, failed: safeCount, cancelled: safeCount, interrupted: safeCount,
});
const agentParentOwnerSchema = z.strictObject({threadId: z.string().min(1), runId: z.string().min(1), epoch: z.number().int().nonnegative()});
const agentChildOwnerSchema = z.strictObject({threadId: z.string().min(1), runId: z.string().nullable(), epoch: z.number().int().nonnegative()});
const childUsageEpochSchema = z.strictObject({
  parentOwner: agentParentOwnerSchema, childOwner: agentChildOwnerSchema, modelId: z.string().nullable(), accountId: z.string().nullable(),
  requestedTokens: z.number().int().positive().nullable(), chargedTokens: safeCount, knownTokens: safeCount.nullable(), actualTokens: safeCount.nullable(),
  budgetFloor: safeCount, settlement: z.enum(['COMPLETED_REPORTED', 'FAILED', 'CANCELLED', 'INTERRUPTED']).nullable(), teardownConfirmed: z.boolean(),
  attemptDigests: z.array(z.string()).max(CHILD_ATTEMPT_LIMIT), census: z.array(z.string()).max(CHILD_ATTEMPT_LIMIT).nullable(), overflow: z.boolean(),
});
const admissionRecordSchema = z.strictObject({
  workId: agentRowId, commandId: z.string().min(1), admission: AgentWorkAdmissionV1Schema, bindingDigest: Sha256Hex,
  grants: z.array(agentResourceSchema).max(AGENT_WORK_LIMITS.grants), proofMeta: z.record(z.string(), z.unknown()), createdAt: z.string().min(1),
});
const workArtifactSchema = z.strictObject({
  id: agentRowId, workId: agentRowId, kind: z.enum(['raw-output', 'late-output']),
  value: z.string().refine(value => Buffer.byteLength(value, 'utf8') <= AGENT_WORK_LIMITS.rawOutputBytes), createdAt: z.string().min(1),
});
export function storedAgentThread(store: Store, threadId: string): Thread | null {
  const row = agentWorkRow(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedAgentWorkState(agentThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || row.threadId !== threadId) invalidAgentWorkState();
  return thread;
}
function checkedAgentWork(value: unknown, rowId: string, rowThreadId: string | null): AgentWorkV1 {
  const work = checkedAgentWorkState(AgentWorkV1Schema, value);
  if (work.workId !== rowId || rowThreadId !== work.parentOwner.threadId) invalidAgentWorkState();
  return work;
}
export function storedAgentWorkRecord(store: Store, workId: string): AgentWorkV1 | null {
  const row = agentWorkRow(store, WORK_KIND, workId);
  return row ? checkedAgentWork(row.value, workId, row.threadId) : null;
}
function storedAgentWorkRecords(store: Store): AgentWorkV1[] {
  return agentWorkRows(store, WORK_KIND).map(row => checkedAgentWork(row.value, row.id, row.threadId));
}
function storedAgentBudgetLedger(store: Store): BudgetLedger {
  const row = agentWorkRow(store, BUDGET_KIND, BUDGET_ID);
  if (!row) return {...EMPTY_LEDGER};
  if (row.threadId !== null) invalidAgentWorkState();
  return checkedAgentWorkState(agentBudgetLedgerSchema, row.value);
}
function storedChildUsageEpoch(store: Store, workId: string, epoch: number): ChildUsageEpoch | null {
  const key = childUsageId(workId, epoch), row = agentWorkRow(store, CHILD_USAGE_KIND, key);
  if (!row) return null;
  const usage = checkedAgentWorkState(childUsageEpochSchema, row.value);
  if (row.threadId !== usage.parentOwner.threadId || childUsageId(workId, usage.childOwner.epoch) !== key) invalidAgentWorkState();
  return usage;
}
function storedAgentAdmission(store: Store, workId: string, parentThreadId?: string): AdmissionRecord | null {
  const row = agentWorkRow(store, ADMISSION_KIND, workId);
  if (!row) return null;
  const admission = checkedAgentWorkState(admissionRecordSchema, row.value) as unknown as AdmissionRecord;
  if (admission.workId !== workId || admission.admission.workId !== workId || row.threadId === null || (parentThreadId !== undefined && row.threadId !== parentThreadId)) invalidAgentWorkState();
  return admission;
}
function storedAgentData(store: Store, dataId: string): DataRecord | null {
  const row = agentWorkRow(store, 'data', dataId);
  if (!row) return null;
  const data = checkedAgentWorkState(agentDataSchema, row.value) as unknown as DataRecord;
  if (data.id !== dataId || row.threadId !== data.threadId) invalidAgentWorkState();
  return data;
}
function storedAgentResource(store: Store, resourceId: string): ResourceGrant | null {
  const row = agentWorkRow(store, 'resource', resourceId);
  if (!row) return null;
  const grant = checkedAgentWorkState(agentResourceSchema, row.value) as unknown as ResourceGrant;
  if (grant.id !== resourceId || row.threadId !== grant.threadId) invalidAgentWorkState();
  return grant;
}
function storedAgentResources(store: Store, threadId: string): ResourceGrant[] {
  return agentWorkRows(store, 'resource', threadId).map(row => {
    const grant = checkedAgentWorkState(agentResourceSchema, row.value) as unknown as ResourceGrant;
    if (grant.id !== row.id || row.threadId !== grant.threadId) invalidAgentWorkState();
    return grant;
  });
}
function storedWorkArtifacts(store: Store): WorkArtifact[] {
  return agentWorkRows(store, ARTIFACT_KIND).map(row => {
    const artifact = checkedAgentWorkState(workArtifactSchema, row.value);
    if (artifact.id !== row.id || row.threadId !== null) invalidAgentWorkState();
    return artifact;
  });
}

function serializeArtifactValue(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value) ?? 'undefined';
}
function truncateUtf8ScalarSafe(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  let bytes = 0, end = 0;
  for (const char of value) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > maxBytes) break;
    bytes += size; end += char.length;
  }
  return value.slice(0, end);
}

/** M09 typed multi-agent work coordinator. The host stays the sole SQLite
 * writer; children receive a strict authority subset computed as
 * parent grants ∩ role policy ∩ project/worktree binding, revalidated on
 * every dispatch and on resume. */
export class AgentWorkCoordinator {
  readonly inbox: AgentInbox;
  private readonly live = new Map<string, LiveWork>();
  private readonly starting = new Map<string, Promise<AgentWorkChild>>();
  private readonly closing = new Map<string, ClosingWork>();
  /** Inputs whose native adapter send is in flight. Cancellation/reorder/edit
   * must not race an authority-bearing dispatch after it has begun. */
  private readonly dispatchingInputs = new Map<string, string>();
  private readonly attemptEvidence: TaskAttemptEvidenceLog;
  private closed = false;
  constructor(private readonly hooks: AgentWorkHooks) {
    this.inbox = new AgentInbox({store: hooks.store});
    this.attemptEvidence = new TaskAttemptEvidenceLog(hooks.store);
  }

  private enabled(role?: AgentWorkRole): boolean { return this.hooks.isEnabled('agents.workV1') || role === 'QA' && this.hooks.qaEnabled?.() === true; }
  private assertOpen(): void { if (this.closed) throw new HarnessError('RUNTIME_DISPOSED', 'The agent work coordinator has closed.'); }

  private parent(ctx: RunContext): Thread {
    const thread = storedAgentThread(this.hooks.store, ctx.threadId);
    if (!thread) throw new HarnessError('CAPABILITY_DENIED', `Unknown parent thread ${ctx.threadId}`);
    // No recursion: a delegate child can never admit further work.
    if (thread.kind === 'delegate') throw new HarnessError('CAPABILITY_DENIED', 'Delegate threads cannot admit child work');
    return thread;
  }

  roleAvailability(_ctx: RunContext, role: AgentWorkRole): {available: boolean; reason?: string} {
    if (!this.enabled(role)) return {available: false, reason: 'agents.workV1 disabled'};
    switch (role) {
      case 'PLAN_READ':
      case 'RESEARCH_READ': return {available: true};
      case 'CODE_WORKTREE':
        if (!this.hooks.isEnabled('workspace.writeDelegateV1')) return {available: false, reason: 'workspace.writeDelegateV1 disabled'};
        if (!this.hooks.roleProofs?.codeWorktree) return {available: false, reason: 'no managed-worktree profile proof'};
        return {available: true};
      case 'QA':
        if (!this.hooks.roleProofs?.qa) return {available: false, reason: 'no verification capability proof'};
        return {available: true};
    }
  }

  private ledger(): BudgetLedger { return storedAgentBudgetLedger(this.hooks.store); }
  private stored(workId: string): AgentWorkV1 | null { return storedAgentWorkRecord(this.hooks.store, workId); }

  private usageEpoch(workId: string, epoch: number): ChildUsageEpoch | null {
    return storedChildUsageEpoch(this.hooks.store, workId, epoch);
  }

  private putUsageEpoch(workId: string, usage: ChildUsageEpoch): void {
    this.hooks.store.put(CHILD_USAGE_KIND, childUsageId(workId, usage.childOwner.epoch), usage.parentOwner.threadId, usage);
  }

  private reserveChildUsage(work: AgentWorkV1, parent: RunContext, thread: Thread | null): void {
    if (!this.hooks.captureAttemptUsage) return;
    this.putUsageEpoch(work.workId, {
      parentOwner: {threadId: parent.threadId, runId: parent.runId, epoch: parent.epoch}, childOwner: work.childOwner,
      modelId: thread?.modelId ?? null, accountId: thread?.accountId ?? null, requestedTokens: work.budget.tokens,
      chargedTokens: 0, knownTokens: null, actualTokens: null, budgetFloor: 0, settlement: null,
      teardownConfirmed: false, attemptDigests: [], census: null, overflow: false,
    });
  }

  private childUsageAmounts(usage: ChildUsageEpoch): {knownTokens: number | null; actualTokens: number | null; budgetFloor: number} {
    const observed = new Set(usage.attemptDigests);
    let complete = usage.settlement !== null && usage.teardownConfirmed && !usage.overflow
      && usage.census !== null && usage.census.length === observed.size && usage.census.every(id => observed.has(id));
    let known = false;
    let tokens = 0;
    if (observed.size > 0) {
      const rows = this.attemptEvidence.report(usage.parentOwner.threadId).attempts;
      for (const receipt of rows) {
        if (!observed.delete(receipt.attemptDigest)) continue;
        const {logicalInput, totalOutput} = receipt.normalized;
        if (logicalInput !== null || totalOutput !== null) known = true;
        tokens += (logicalInput ?? 0) + (totalOutput ?? 0);
        if (receipt.attemptScope !== 'physical_attempt' || receipt.outcome === 'unknown'
          || (receipt.dispatch !== 'not_dispatched' && (receipt.dispatch !== 'dispatched' || logicalInput === null || totalOutput === null))) complete = false;
      }
    }
    const safe = Number.isSafeInteger(tokens);
    return {
      knownTokens: known && safe ? tokens : null,
      actualTokens: complete && observed.size === 0 && safe ? tokens : null,
      budgetFloor: safe ? tokens : Number.MAX_SAFE_INTEGER,
    };
  }

  private reconcileChildCharge(usage: ChildUsageEpoch, ledger: BudgetLedger): void {
    const cap = usage.requestedTokens ?? 0;
    try {
      const amounts = this.childUsageAmounts(usage);
      usage.knownTokens = amounts.knownTokens;
      usage.budgetFloor = Math.max(usage.budgetFloor, amounts.budgetFloor);
      usage.actualTokens = amounts.actualTokens !== null && amounts.actualTokens >= usage.budgetFloor ? amounts.actualTokens : null;
    } catch { usage.actualTokens = null; /* Keep the established debit if diagnostic reads fail. */ }
    // Terminal measurement is amendable. Keep the requested debit in custody
    // so a late receipt cannot revoke credit already used by another admission.
    const charge = usage.settlement === null
      ? Math.max(0, usage.budgetFloor - cap)
      : Math.max(cap, usage.budgetFloor);
    ledger.spentTokens += charge - usage.chargedTokens;
    usage.chargedTokens = charge;
  }

  private settleChildReservation(work: AgentWorkV1, ledger: BudgetLedger, settlement: ChildSettlement): void {
    ledger.reservedTokens -= work.budget.tokens ?? 0;
    ledger.reservedMs -= work.budget.ms ?? 0;
    ledger.spentMs += work.budget.ms ?? 0;
    const usage = this.usageEpoch(work.workId, work.childOwner.epoch);
    if (!usage) {
      // Records created before this sidecar retain their original conservative
      // charge; a host-observed QA/native total can only raise that floor.
      const observed = this.hooks.observedUsage?.(work);
      ledger.spentTokens += Math.max(work.budget.tokens ?? 0, observed?.tokens ?? 0);
      return;
    }
    usage.settlement = settlement;
    this.reconcileChildCharge(usage, ledger);
    this.putUsageEpoch(work.workId, usage);
  }

  private updateChildUsage(workId: string, epoch: number, owner: RunContext, update: (usage: ChildUsageEpoch) => boolean): boolean {
    let accepted = false;
    try {
      this.hooks.store.privateDiagnosticTransaction(() => {
        const usage = this.usageEpoch(workId, epoch);
        if (!usage || usage.childOwner.threadId !== owner.threadId || usage.childOwner.runId !== owner.runId || usage.childOwner.epoch !== owner.epoch || !owner.runId) return;
        if (!update(usage)) return;
        const ledger = this.ledger();
        const priorCharge = usage.chargedTokens;
        this.reconcileChildCharge(usage, ledger);
        if (usage.chargedTokens !== priorCharge) this.hooks.store.put(BUDGET_KIND, BUDGET_ID, null, ledger);
        this.putUsageEpoch(workId, usage);
        accepted = true;
      });
    } catch { return false; /* An observer cannot alter dispatch, output or cleanup. */ }
    return accepted;
  }

  private childUsageSink(workId: string, epoch: number): AgentWorkChildUsageSink {
    return {
      record: candidate => {
        const parsed = attemptUsageInputV1Schema.safeParse(candidate);
        if (!parsed.success) return false;
        const receipt = parsed.data;
        return this.updateChildUsage(workId, epoch, receipt.owner, usage => {
          if (receipt.taskKey !== usage.childOwner.threadId || receipt.parentAttemptId === receipt.attemptId
            || receipt.binding.modelId !== usage.modelId || receipt.binding.accountId !== usage.accountId || receipt.binding.providerId !== modelProvider(receipt.binding.modelId)) return false;
          const status = this.attemptEvidence.record(usage.parentOwner.threadId, {...receipt, taskKey: usage.parentOwner.threadId, phase: 'child'});
          if (status === 'rejected') return false;
          if (status === 'overflow') usage.overflow = true;
          else {
            const id = modelAttemptDigest(receipt.attemptId);
            if (!usage.attemptDigests.includes(id)) usage.attemptDigests.push(id);
          }
          return true;
        });
      },
      seal: (owner, attemptIds) => {
        if (!Array.isArray(attemptIds) || attemptIds.length > CHILD_ATTEMPT_LIMIT) return false;
        const ids = [...attemptIds];
        if (ids.some(id => typeof id !== 'string' || id.length === 0 || id.length > 200) || new Set(ids).size !== ids.length) return false;
        const census = ids.map(modelAttemptDigest).sort();
        return this.updateChildUsage(workId, epoch, owner, usage => {
          if (usage.census && (usage.census.length !== census.length || usage.census.some((id, index) => id !== census[index]))) return false;
          usage.census = census;
          return true;
        });
      },
    };
  }

  private worksLive(threadId: string): AgentWorkV1[] {
    return storedAgentWorkRecords(this.hooks.store).filter(work => work.parentOwner.threadId === threadId &&
      (!AGENT_WORK_TERMINAL_STATES.has(work.state) || this.starting.has(work.workId) || this.closing.has(work.workId)));
  }

  /** Grants the child may actually hold right now: named parent resources
   * intersected with role policy and, for CODE_WORKTREE, the proven
   * worktree's path bound. Recomputed at every dispatch so revoked or
   * re-scoped parent rights never leak into a child. */
  private async admittedAuthority(ctx: RunContext, spec: {role: AgentWorkRole; grantSubset: string[]; workId: string; childThreadId: string; approvalId?: string; allocationOperationId?: string; provisionManifest?: ProvisionManifestV1; repositoryGroup?: RepositoryGroupV1}, denyCode: string): Promise<{grants: ResourceGrant[]; proofMeta: Record<string, unknown>; worktreeProof: CodeWorktreeProof | null}> {
    const parentGrants = storedAgentResources(this.hooks.store, ctx.threadId);
    const selected = spec.grantSubset.map(id => {
      const grant = parentGrants.find(item => item.id === id);
      if (!grant) throw new HarnessError(denyCode, `Grant ${id} is not a parent-thread resource`);
      return grant;
    });
    const readOnly = spec.role === 'PLAN_READ' || spec.role === 'RESEARCH_READ';
    const proofMeta: Record<string, unknown> = {};
    if (spec.role === 'CODE_WORKTREE' && !spec.approvalId && !spec.allocationOperationId) throw new HarnessError('APPROVAL_REQUIRED', 'CODE_WORKTREE admission requires an exact parent approval');
    const worktreeProof = spec.role === 'CODE_WORKTREE' ? await this.hooks.roleProofs?.codeWorktree?.(ctx, {workId: spec.workId, childThreadId: spec.childThreadId, approvalId: spec.approvalId, allocationOperationId: spec.allocationOperationId, provisionManifest: spec.provisionManifest, repositoryGroup: spec.repositoryGroup}) ?? null : null;
    if (spec.role === 'CODE_WORKTREE' && worktreeProof === null) throw new HarnessError('ROLE_UNAVAILABLE', 'Role CODE_WORKTREE is unavailable: no managed-worktree profile proof');
    if (worktreeProof) proofMeta.worktree = worktreeProof;
    if (spec.role === 'QA') {
      const qaProof = await this.hooks.roleProofs?.qa?.(ctx, spec as AgentWorkAdmissionV1) ?? null;
      if (qaProof === null) throw new HarnessError('ROLE_UNAVAILABLE', 'Role QA is unavailable: no verification capability proof');
      proofMeta.qa = qaProof;
    }
    const allocationBound = worktreeProof?.allocationId !== undefined;
    const grants = selected.map(grant => (readOnly || (worktreeProof !== null && !allocationBound && !pathWithin(grant.path, worktreeProof.path))) ? {...grant, writable: false} : grant);
    return {grants, proofMeta, worktreeProof};
  }

  async admit(ctx: RunContext, raw: unknown, signal: AbortSignal): Promise<AgentWorkV1> {
    this.assertOpen();
    this.hooks.assertRun(ctx);
    const parent = this.parent(ctx);
    const spec = AgentWorkAdmissionV1Schema.parse(raw);
    if (!this.enabled(spec.role)) throw new HarnessError('CAPABILITY_DENIED', 'agents.workV1 is disabled');
    const availability = this.roleAvailability(ctx, spec.role);
    if (!availability.available) throw new HarnessError('ROLE_UNAVAILABLE', `Role ${spec.role} is unavailable: ${availability.reason}`);
    const priorAdmission = storedAgentAdmission(this.hooks.store, spec.workId, ctx.threadId);
    if (priorAdmission?.commandId !== spec.commandId) {
      if (this.stored(spec.workId)) throw new HarnessError('INVALID_AGENT_WORK', `Work ${spec.workId} already exists`);
      if (storedAgentThread(this.hooks.store, spec.childThreadId)) throw new HarnessError('INVALID_AGENT_WORK', `Child thread ${spec.childThreadId} already exists`);
    }
    if (this.worksLive(ctx.threadId).length >= AGENT_WORK_LIMITS.concurrent) throw new HarnessError('AGENT_LIMIT', `At most ${AGENT_WORK_LIMITS.concurrent} active work items run in parallel`);
    const allWorks = storedAgentWorkRecords(this.hooks.store).filter(work => work.parentOwner.threadId === ctx.threadId);
    if (allWorks.length >= AGENT_WORK_LIMITS.worksPerTask) throw new HarnessError('AGENT_LIMIT', `Task ${ctx.threadId} has reached ${AGENT_WORK_LIMITS.worksPerTask} work items`);
    if (signal.aborted) throw new HarnessError('CANCELLED_RUN', 'Admission was cancelled');

    // Authority subset: parent grants ∩ role policy ∩ worktree binding,
    // computed against the current parent so revoked or re-scoped rights
    // never reach the child. Role proofs are bound into the admission.
    const {grants: effectiveGrants, proofMeta, worktreeProof: admittedWorktreeProof} = await this.admittedAuthority(ctx, spec, 'CAPABILITY_DENIED');
    this.assertOpen();
    if (signal.aborted) throw new HarnessError('CANCELLED_RUN', 'Admission was cancelled');
    this.hooks.assertRun(ctx);

    // Global budget reservation; completed, failed and cancelled work all
    // still count against the lifetime budget.
    const ledger = this.ledger();
    if (spec.budget.tokens !== null && this.hooks.globalBudget?.tokens != null && ledger.reservedTokens + ledger.spentTokens + spec.budget.tokens > this.hooks.globalBudget.tokens)
      throw new HarnessError('AGENT_BUDGET_EXHAUSTED', `Token reservation ${spec.budget.tokens} exceeds the remaining agent budget`);
    if (spec.budget.ms !== null && this.hooks.globalBudget?.ms != null && ledger.reservedMs + ledger.spentMs + spec.budget.ms > this.hooks.globalBudget.ms)
      throw new HarnessError('AGENT_BUDGET_EXHAUSTED', `Wall-time reservation ${spec.budget.ms} exceeds the remaining agent budget`);

    const now = new Date().toISOString();
    const work: AgentWorkV1 = AgentWorkV1Schema.parse({
      version: 1,
      workId: spec.workId,
      parentOwner: {threadId: ctx.threadId, runId: ctx.runId, epoch: ctx.epoch},
      childOwner: {threadId: spec.childThreadId, runId: null, epoch: 1},
      role: spec.role,
      inputContractDigest: digest(spec),
      expectedOutputSchema: spec.expectedOutputSchema,
      grantSubset: spec.grantSubset,
      budget: spec.budget,
      state: 'QUEUED',
      outputRef: null,
      repairAttempts: 0,
      createdSeq: this.hooks.store.sequence,
      createdAt: now,
      updatedAt: now,
      revision: 1,
    });
    // An exact command replay must remain recoverable even if the operator later
    // edits or removes the static mapping; it never creates or rebinds anything.
    const profile = priorAdmission?.commandId === spec.commandId ? null : this.hooks.newTaskProfile ? await this.hooks.newTaskProfile(spec.role) : null;
    if (profile && modelProvider(profile.modelId) !== profile.providerId)
      throw new HarnessError('MODEL_PROFILE_UNAVAILABLE', `The approved model for ${spec.role} does not belong to ${profile.providerId}.`);
    const childModelId = profile?.modelId ?? parent.modelId;
    const childAccountId = profile ? profile.accountId : parent.accountId;
    const bindingDigest = digest({modelId: parent.modelId, accountId: parent.accountId ?? null, projectId: parent.projectId, workspaceId: parent.workspaceId});
    const childThread: Thread = {
      id: spec.childThreadId, title: `agent-work:${spec.workId}`, projectName: parent.projectName,
      createdAt: now, updatedAt: now, status: 'working', epoch: 1, runId: null,
      modelId: childModelId, sessionPath: null, accountId: childAccountId,
      kind: 'delegate', parentThreadId: ctx.threadId, jobId: spec.workId,
      projectId: parent.projectId, workspaceId: spec.role === 'CODE_WORKTREE' ? admittedWorktreeProof?.worktreeId ?? undefined : parent.workspaceId,
      ...(profile?.thinkingLevel !== undefined ? {thinkingLevel: profile.thinkingLevel} : {}),
    };
    const receipt = this.hooks.store.command({id: spec.commandId, type: 'agentWork.admit', threadId: ctx.threadId, payload: spec as unknown as Record<string, unknown>}, () => {
      // The capacity checks above ran before the awaited authority proof, so
      // a racing admit could have committed in between; the durable decision
      // has to re-verify both caps inside this transaction.
      if (this.worksLive(ctx.threadId).length >= AGENT_WORK_LIMITS.concurrent) throw new HarnessError('AGENT_LIMIT', `At most ${AGENT_WORK_LIMITS.concurrent} active work items run in parallel`);
      if (storedAgentWorkRecords(this.hooks.store).filter(item => item.parentOwner.threadId === ctx.threadId).length >= AGENT_WORK_LIMITS.worksPerTask) throw new HarnessError('AGENT_LIMIT', `Task ${ctx.threadId} has reached ${AGENT_WORK_LIMITS.worksPerTask} work items`);
      this.hooks.store.put(WORK_KIND, work.workId, ctx.threadId, work);
      this.hooks.store.put('thread', childThread.id, childThread.id, childThread);
      this.reserveChildUsage(work, ctx, childThread);
      const admission: AdmissionRecord = {workId: work.workId, commandId: spec.commandId, admission: spec, bindingDigest, grants: effectiveGrants, proofMeta, createdAt: now};
      this.hooks.store.put(ADMISSION_KIND, work.workId, ctx.threadId, admission);
      const next = this.ledger();
      // The budget checks above also ran before the awaited authority proof;
      // re-verify against the ledger as committed inside this transaction so
      // racing admits cannot over-reserve.
      if (spec.budget.tokens !== null && this.hooks.globalBudget?.tokens != null && next.reservedTokens + next.spentTokens + spec.budget.tokens > this.hooks.globalBudget.tokens) throw new HarnessError('AGENT_BUDGET_EXHAUSTED', `Token reservation ${spec.budget.tokens} exceeds the remaining agent budget`);
      if (spec.budget.ms !== null && this.hooks.globalBudget?.ms != null && next.reservedMs + next.spentMs + spec.budget.ms > this.hooks.globalBudget.ms) throw new HarnessError('AGENT_BUDGET_EXHAUSTED', `Wall-time reservation ${spec.budget.ms} exceeds the remaining agent budget`);
      next.reservedTokens += spec.budget.tokens ?? 0; next.reservedMs += spec.budget.ms ?? 0; next.admitted += 1;
      this.hooks.store.put(BUDGET_KIND, BUDGET_ID, null, next);
      return work;
    });
    const admitted = (receipt.result as AgentWorkV1) ?? work;
    if (admitted.workId !== spec.workId) return admitted; // command replay: already admitted.
    if (this.stored(spec.workId)!.state !== 'QUEUED')
      return this.stored(spec.workId)!; // replayed command; nothing to dispatch.
    return this.dispatch(work, spec, effectiveGrants);
  }

  private async dispatch(work: AgentWorkV1, spec: AgentWorkAdmissionV1, grants: ResourceGrant[]): Promise<AgentWorkV1> {
    const {workId} = work;
    const existing = this.starting.get(workId);
    if (existing) { await existing; return this.stored(workId) ?? work; }
    let child: AgentWorkChild | undefined;
    let live: LiveWork | undefined;
    try {
      // No typed runtime registered => nothing can receive START. Record an
      // honest FAILED instead of minting a phantom RUNNING behind a no-op.
      if (!work.parentOwner.runId) throw new HarnessError('CANCELLED_RUN', 'Parent run authority is unavailable.');
      const parentRun = {threadId: work.parentOwner.threadId, runId: work.parentOwner.runId, epoch: work.parentOwner.epoch};
      const opening = Promise.resolve().then(() => {
        this.assertOpen();
        this.hooks.assertRun(parentRun);
        const factory = this.hooks.runtimeFactory;
        if (!factory) throw new HarnessError('RUNTIME_FAILURE', 'No typed agent-work runtime is registered on this host; the admission cannot record RUNNING');
        return factory(work, {prompt: spec.prompt, grants, allowSpawn: false,
          ...(this.hooks.captureAttemptUsage && {usage: this.childUsageSink(workId, work.childOwner.epoch)}),
          ctx: () => {
            const current = this.stored(work.workId);
            if (!current?.childOwner.runId) throw new HarnessError('RUNTIME_FAILURE', 'The child run context is unavailable before RUNNING is recorded');
            return {threadId: current.childOwner.threadId, runId: current.childOwner.runId, epoch: current.childOwner.epoch};
          }});
      });
      this.starting.set(workId, opening);
      try { child = await opening; } finally { this.starting.delete(workId); }
      // A stop/revocation landing while the runtime started cancels the work;
      // a late startup must never overwrite that terminal state or send START.
      this.hooks.assertRun(parentRun);
      const current = this.stored(workId);
      if (this.closed || !current || current.state !== 'QUEUED' || current.childOwner.epoch !== work.childOwner.epoch) {
        this.closeChild(workId, child, false);
        return current ?? work;
      }
      const runId = randomUUID();
      live = {child, runId, delivery: Promise.resolve(), usageOwner: this.hooks.captureAttemptUsage
        ? {threadId: current.childOwner.threadId, runId, epoch: current.childOwner.epoch} : undefined};
      this.live.set(workId, live);
      const running: AgentWorkV1 = {...current, state: 'RUNNING', childOwner: {...current.childOwner, runId}, updatedAt: new Date().toISOString(), revision: current.revision + 1};
      this.hooks.store.internal('agentWork.running', current.parentOwner.threadId, () => {
        this.hooks.store.put(WORK_KIND, work.workId, current.parentOwner.threadId, running);
        const thread = storedAgentThread(this.hooks.store, current.childOwner.threadId);
        if (thread) this.hooks.store.put('thread', thread.id, thread.id, {...thread, runId, status: 'working'});
        const usage = this.hooks.captureAttemptUsage ? this.usageEpoch(workId, current.childOwner.epoch) : null;
        if (usage) this.putUsageEpoch(workId, {...usage, childOwner: running.childOwner});
      });
      if (this.live.get(workId) !== live) return this.stored(workId) ?? running;
      this.assertOpen();
      this.hooks.assertRun(parentRun);
      const startInput = {inputId: `start:${work.workId}`, kind: 'START', text: spec.prompt, owner: {threadId: current.childOwner.threadId, runId, epoch: current.childOwner.epoch}};
      try {
        const receipt = await child.send(startInput);
        if (!this.validReceipt(receipt, startInput)) throw new HarnessError('NATIVE_INPUT_ACK_INVALID', 'The adapter did not return the exact START receipt');
      }
      catch (error) { throw new HarnessError('RUNTIME_FAILURE', 'Child dispatch failed', error); }
      this.pumpInputs(work.workId);
      return this.stored(work.workId)!;
    } catch (error) {
      const ownsLive = live !== undefined && this.live.get(workId) === live;
      if (ownsLive) this.releaseLive(workId, true);
      else if (child && !live) this.closeChild(workId, child, false);
      const current = this.stored(workId);
      if (current?.childOwner.epoch === work.childOwner.epoch && (ownsLive || (!live && current.state === 'QUEUED')))
        this.finish(workId, 'FAILED', {failureReason: 'RUNTIME_FAILURE'});
      throw error;
    }
  }

  private finish(workId: string, state: 'FAILED' | 'CANCELLED' | 'INTERRUPTED', extra: Partial<AgentWorkV1>): void {
    const work = this.stored(workId);
    if (!work || AGENT_WORK_TERMINAL_STATES.has(work.state)) return;
    const next: AgentWorkV1 = {...work, ...extra, state, updatedAt: new Date().toISOString(), revision: work.revision + 1};
    this.hooks.store.internal('agentWork.' + state.toLowerCase(), work.parentOwner.threadId, () => {
      this.hooks.store.put(WORK_KIND, workId, work.parentOwner.threadId, next);
      const ledger = this.ledger();
      this.settleChildReservation(work, ledger, state);
      if (state === 'FAILED') ledger.failed += 1; else if (state === 'CANCELLED') ledger.cancelled += 1; else ledger.interrupted += 1;
      this.hooks.store.put(BUDGET_KIND, BUDGET_ID, null, ledger);
      const thread = storedAgentThread(this.hooks.store, work.childOwner.threadId);
      if (thread) this.hooks.store.put('thread', thread.id, thread.id, {...thread, runId: null, status: state === 'CANCELLED' ? 'stopped' : 'interrupted'});
    });
  }

  private releaseLive(workId: string, cancel: boolean): void {
    const live = this.live.get(workId);
    if (!live) return;
    this.live.delete(workId);
    this.closeChild(workId, live.child, cancel, live.usageOwner);
  }

  private closeChild(workId: string, child: AgentWorkChild, cancel: boolean, owner?: RunContext): void {
    // Claim cleanup before calling into the adapter. Only successful disposal
    // releases its capacity slot, even if the durable work is already terminal.
    const result = Promise.resolve().then(async () => {
      const errors: unknown[] = [];
      try { if (cancel) await child.cancel(); } catch (error) { errors.push(error); }
      try { await child.dispose(); } catch (error) { errors.push(error); }
      if (errors.length) throw new AggregateError(errors, 'Agent work adapter cleanup could not be confirmed.');
      if (owner) this.updateChildUsage(workId, owner.epoch, owner, usage => { usage.teardownConfirmed = true; return true; });
    });
    const closing: ClosingWork = {child, cancel, result, failed: false, owner};
    this.closing.set(workId, closing);
    void result.then(() => { this.closing.delete(workId); }, () => { closing.failed = true; });
  }

  private artifact(workId: string, kind: WorkArtifact['kind'], value: unknown): WorkArtifact {
    const record: WorkArtifact = {id: `${kind}:${workId}:${randomUUID()}`, workId, kind,
      value: truncateUtf8ScalarSafe(serializeArtifactValue(value), AGENT_WORK_LIMITS.rawOutputBytes),
      createdAt: new Date().toISOString()};
    this.hooks.store.internal('agentWork.artifact', this.stored(workId)?.parentOwner.threadId ?? null,
      () => this.hooks.store.put(ARTIFACT_KIND, record.id, null, record));
    return record;
  }

  private validateOutput(work: AgentWorkV1, raw: unknown): {valid: boolean; issues: string; parsed?: unknown} {
    const issues: string[] = [];
    const compiled = ajv.compile(work.expectedOutputSchema);
    if (!compiled(raw)) issues.push(...(compiled.errors ?? []).map(error => `${error.instancePath || '/'} ${error.message}`));
    const role = agentResultSchemaFor(work.role).safeParse(raw);
    if (!role.success) issues.push(...role.error.issues.map(issue => `${issue.path.join('.') || '(root)'} ${issue.message}`));
    return issues.length ? {valid: false, issues: issues.slice(0, 8).join('; ')} : {valid: true, issues: '', parsed: role.success ? role.data : raw};
  }

  /** Strict per-role result intake. One repair is offered; a second invalid
   * result fails OUTPUT_SCHEMA_INVALID with the raw output kept privately. */
  async submitResult(workId: string, supplied: RunContext, raw: unknown): Promise<AgentWorkV1> {
    const work = this.stored(workId);
    if (!work) throw new HarnessError('INVALID_AGENT_WORK', `Unknown work ${workId}`);
    if (AGENT_WORK_TERMINAL_STATES.has(work.state)) { this.artifact(workId, 'late-output', raw); return work; }
    const live = this.live.get(workId);
    if (!live || supplied.threadId !== work.childOwner.threadId || supplied.runId !== live.runId || supplied.epoch !== work.childOwner.epoch)
      throw new HarnessError('CANCELLED_RUN', 'Result does not match the live child run');
    const verdict = this.validateOutput(work, raw);
    if (!verdict.valid) {
      if (work.repairAttempts === 0) {
        const repairing: AgentWorkV1 = {...work, repairAttempts: 1, updatedAt: new Date().toISOString(), revision: work.revision + 1};
        this.hooks.store.internal('agentWork.repair', work.parentOwner.threadId, () => this.hooks.store.put(WORK_KIND, workId, work.parentOwner.threadId, repairing));
        this.artifact(workId, 'raw-output', raw);
        const repairInput = {inputId: `repair:${workId}`, kind: 'REPAIR', text: `Your result was rejected by the declared output contract: ${verdict.issues}. Submit once more against the same schema.`, owner: {threadId: work.childOwner.threadId, runId: live.runId, epoch: work.childOwner.epoch}};
        const receipt = await live.child.send(repairInput);
        if (!this.validReceipt(receipt, repairInput)) throw new HarnessError('NATIVE_INPUT_ACK_INVALID', 'The adapter did not return the exact repair-input receipt');
        return this.stored(workId)!;
      }
      this.artifact(workId, 'raw-output', raw);
      this.releaseLive(workId, true);
      this.finish(workId, 'FAILED', {failureReason: 'OUTPUT_SCHEMA_INVALID'});
      return this.stored(workId)!;
    }
    const now = new Date().toISOString();
    const outputRef = {id: outId(workId), revision: 1};
    this.releaseLive(workId, false);
    this.hooks.store.internal('agentWork.completed', work.parentOwner.threadId, () => {
      this.hooks.store.put('data', outputRef.id, work.parentOwner.threadId, {id: outputRef.id, threadId: work.parentOwner.threadId, revision: 1, value: verdict.parsed, provenance: OUTPUT_PROVENANCE, createdAt: now});
      const next: AgentWorkV1 = {...work, state: 'COMPLETED_REPORTED', outputRef, updatedAt: now, revision: work.revision + 1};
      this.hooks.store.put(WORK_KIND, workId, work.parentOwner.threadId, next);
      const ledger = this.ledger();
      this.settleChildReservation(work, ledger, 'COMPLETED_REPORTED');
      ledger.completed += 1;
      this.hooks.store.put(BUDGET_KIND, BUDGET_ID, null, ledger);
      const thread = storedAgentThread(this.hooks.store, work.childOwner.threadId);
      if (thread) this.hooks.store.put('thread', thread.id, thread.id, {...thread, status: 'completed'});
    });
    return this.stored(workId)!;
  }

  /** Host re-check of reported evidence; reported output can never set VERIFIED. */
  async verify(ctx: RunContext, workId: string): Promise<AgentWorkV1> {
    this.hooks.assertRun(ctx);
    const work = this.stored(workId);
    if (!work || work.parentOwner.threadId !== ctx.threadId) throw new HarnessError('INVALID_AGENT_WORK', `Unknown work ${workId}`);
    if (work.state === 'VERIFIED') return work;
    if (work.state !== 'COMPLETED_REPORTED') throw new HarnessError('INVALID_AGENT_WORK', `Work ${workId} is ${work.state}, not COMPLETED_REPORTED`);
    const record = storedAgentData(this.hooks.store, work.outputRef!.id);
    if (!record || record.revision !== work.outputRef!.revision || record.provenance !== OUTPUT_PROVENANCE)
      throw new HarnessError('INVALID_AGENT_EVIDENCE', 'Reported output record is missing or changed');
    const parsed = agentResultSchemaFor(work.role).safeParse(record.value);
    if (!parsed.success) throw new HarnessError('INVALID_AGENT_EVIDENCE', 'Reported output no longer satisfies its contract');
    const output = parsed.data as {outcome?: string; evidenceRefs: {id: string; revision: number}[]; requirementIds?: string[]};
    if (output.outcome && output.outcome !== 'COMPLETED')
      throw new HarnessError('INVALID_AGENT_EVIDENCE', `Reported outcome ${output.outcome} cannot be verified — only COMPLETED reports may upgrade`);
    if (!output.evidenceRefs.length)
      throw new HarnessError('INVALID_AGENT_EVIDENCE', 'Reported output carries no evidence to verify');
    const requirementIds = output.requirementIds ?? [];
    for (const ref of output.evidenceRefs) {
      const evidence = storedAgentData(this.hooks.store, ref.id);
      if (!evidence || evidence.threadId !== work.parentOwner.threadId || evidence.revision !== ref.revision)
        throw new HarnessError('INVALID_AGENT_EVIDENCE', `Evidence ${ref.id}@${ref.revision} does not resolve inside the parent task`);
      const verdict = await this.evidenceVerdict(work, requirementIds, evidence, ref);
      if (!verdict.accepted)
        throw new HarnessError('INVALID_AGENT_EVIDENCE', `Evidence ${ref.id}@${ref.revision} rejected: ${verdict.reason}`);
    }
    const next: AgentWorkV1 = {...work, state: 'VERIFIED', updatedAt: new Date().toISOString(), revision: work.revision + 1};
    this.hooks.store.internal('agentWork.verified', work.parentOwner.threadId, () => this.hooks.store.put(WORK_KIND, workId, work.parentOwner.threadId, next));
    return next;
  }

  /** Default evidence verdict using M06-style data contracts: trusted host
   * verification provenance, a passing check outcome when declared, and a
   * requirement binding inside the reported requirementIds. */
  private async evidenceVerdict(work: AgentWorkV1, requirementIds: string[], record: DataRecord, ref: {id: string; revision: number}): Promise<{accepted: boolean; reason?: string}> {
    if (this.hooks.evidenceVerifier) return this.hooks.evidenceVerifier({work, requirementIds, record, ref});
    if (record.provenance !== VERIFICATION_PROVENANCE)
      return {accepted: false, reason: `untrusted provenance ${record.provenance}`};
    const value = (record.value ?? null) as {outcome?: unknown; requirementId?: unknown; requirementIds?: unknown} | null;
    if (typeof value?.outcome === 'string' && value.outcome !== 'PASS')
      return {accepted: false, reason: `check outcome ${value.outcome}`};
    const bound = value?.requirementId ?? value?.requirementIds;
    const declared = Array.isArray(bound) ? bound : typeof bound === 'string' ? [bound] : [];
    if (declared.some(id => typeof id !== 'string' || !requirementIds.includes(id)))
      return {accepted: false, reason: 'bound to a requirement outside the reported output'};
    return {accepted: true};
  }

  markWaitingHuman(ctx: RunContext, workId: string): AgentWorkV1 {
    this.hooks.assertRun(ctx);
    const work = this.stored(workId);
    if (!work || work.parentOwner.threadId !== ctx.threadId) throw new HarnessError('INVALID_AGENT_WORK', `Unknown work ${workId}`);
    if (AGENT_WORK_TERMINAL_STATES.has(work.state)) throw new HarnessError('INVALID_AGENT_WORK', `Work ${workId} is already ${work.state}`);
    const next: AgentWorkV1 = {...work, state: 'WAITING_HUMAN', updatedAt: new Date().toISOString(), revision: work.revision + 1};
    this.hooks.store.internal('agentWork.waiting', work.parentOwner.threadId, () => this.hooks.store.put(WORK_KIND, workId, work.parentOwner.threadId, next));
    return next;
  }

  /** Runtime events from the live child adapter. An `error` or a `settled`
   * run that never submitted a result fails the work instead of leaving it
   * RUNNING with its slot and budget reservation held forever; `session`
   * keeps the child thread's persisted session path current for resume. */
  onChildEvent(workId: string, event: RuntimeEvent): void {
    const work = this.stored(workId);
    const live = this.live.get(workId);
    if (!work || !live) return;
    if (event.threadId !== work.childOwner.threadId || event.runId !== live.runId || event.epoch !== work.childOwner.epoch) return;
    if (event.type === 'session' && typeof event.sessionPath === 'string') {
      const sessionPath = event.sessionPath;
      this.hooks.store.internal('agentWork.session', work.childOwner.threadId, () => {
        const thread = storedAgentThread(this.hooks.store, work.childOwner.threadId);
        if (thread) this.hooks.store.put('thread', thread.id, thread.id, {...thread, sessionPath});
      });
      return;
    }
    if (event.type === 'input.processing') {
      // The native inference boundary is the handling receipt. If a processing
      // observation arrives while the host still considers delivery UNKNOWN,
      // it is also the authoritative reconciliation for entry.
      const ids = Array.isArray(event.inputIds) ? event.inputIds.filter((id): id is string => typeof id === 'string') : [];
      for (const inputId of ids) {
        const record = this.inbox.inspect(inputId);
        if (!record || record.targetOwner.threadId !== work.childOwner.threadId || record.targetOwner.epoch !== work.childOwner.epoch
          || (record.targetOwner.runId !== null && record.targetOwner.runId !== live.runId)) continue;
        try {
          if (record.delivery === 'UNKNOWN') this.inbox.reconcileUnknown(inputId, 'entered');
          const current = this.inbox.inspect(inputId);
          if (current && (current.delivery === 'ACCEPTED' || current.delivery === 'ENTERED_RUNTIME')) this.inbox.markHandled(inputId);
        } catch { /* One stale receipt must not discard the rest of the batch. */ }
      }
      return;
    }
    if (event.type === 'error') {
      this.releaseLive(workId, true);
      this.finish(workId, 'FAILED', {failureReason: 'RUNTIME_FAILURE'});
      return;
    }
    if (event.type === 'settled' && !AGENT_WORK_TERMINAL_STATES.has(work.state) && work.state !== 'COMPLETED_REPORTED') {
      this.releaseLive(workId, true);
      this.finish(workId, 'FAILED', {failureReason: 'RUNTIME_FAILURE'});
    }
  }

  /** Tool dispatch for a live child. Everything outside the role's allowlist
   * is denied before any effect: no delegation, no scripts, no MCP, no
   * sibling-worktree handles. */
  async invokeTool(workId: string, supplied: RunContext, call: ToolCall): Promise<unknown> {
    const work = this.stored(workId);
    if (!work) throw new HarnessError('INVALID_AGENT_WORK', `Unknown work ${workId}`);
    if (call.name === 'agent_result') return this.submitResult(workId, supplied, call.args.output);
    const live = this.live.get(workId);
    if (!live || AGENT_WORK_TERMINAL_STATES.has(work.state)
      || supplied.threadId !== work.childOwner.threadId || supplied.runId !== live.runId || supplied.epoch !== work.childOwner.epoch)
      throw new HarnessError('CANCELLED_RUN', 'Tool call does not match the live child run');
    if (call.name === 'agent_progress') return {acknowledged: true};
    const admission = storedAgentAdmission(this.hooks.store, workId, work.parentOwner.threadId)!;
    const readOnly = work.role === 'PLAN_READ' || work.role === 'RESEARCH_READ';
    if (readOnly) {
      if (!READ_TOOLS.has(call.name)) throw new HarnessError('AGENT_TOOL_DENIED', `Tool ${call.name} is outside the ${work.role} allowlist`);
      if (call.args.write === true || call.args.writable === true) throw new HarnessError('AGENT_TOOL_DENIED', 'Read roles hold no write authority');
      const grantId = call.args.resourceId ?? call.args.grantId;
      const grant = admission.grants.find(item => item.id === grantId);
      if (!grant) throw new HarnessError('AGENT_TOOL_DENIED', `Grant ${String(grantId)} is outside the child's authority subset`);
      const current = storedAgentResource(this.hooks.store, grant.id);
      if (!current || current.threadId !== work.parentOwner.threadId)
        throw new HarnessError('PERMISSION_REVOKED', `Grant ${grant.id} is no longer held by the parent`);
      if (!this.hooks.resourceResolver) throw new HarnessError('AGENT_TOOL_DENIED', 'No read resolver is bound for this host');
      return this.hooks.resourceResolver({...current, writable: grant.writable}, false, {...call, args: {...call.args, resourceId: grant.id}});
    }
    if (work.role === 'QA') {
      if (!QA_TOOLS.has(call.name) || !this.hooks.roleHandlers?.qa) throw new HarnessError('AGENT_TOOL_DENIED', `Tool ${call.name} is outside the QA allowlist`);
      return this.hooks.roleHandlers.qa(call, work);
    }
    // CODE_WORKTREE: worktree-scoped effects only, through the gated handler.
    if (!WORKTREE_TOOLS.has(call.name) || !this.hooks.roleHandlers?.codeWorktree) throw new HarnessError('AGENT_TOOL_DENIED', `Tool ${call.name} is outside the CODE_WORKTREE allowlist`);
    if (call.name === 'worktree.write' || call.name === 'worktree_write') {
      const grantId = call.args.resourceId ?? call.args.grantId;
      const grant = admission.grants.find(item => item.id === grantId && item.writable);
      if (!grant) throw new HarnessError('AGENT_TOOL_DENIED', 'Write call names a grant outside the worktree authority');
      const current = storedAgentResource(this.hooks.store, grant.id);
      if (!current || current.threadId !== work.parentOwner.threadId || !current.writable)
        throw new HarnessError('PERMISSION_REVOKED', `Grant ${grant.id} is no longer writable by the parent`);
    }
    return this.hooks.roleHandlers.codeWorktree(call, work);
  }

  /** Ordered, deduplicated input delivery to a live child. Host acceptance
   * is only a queue position: native adapter acceptance marks ENTERED_RUNTIME
   * and a native input-processing observation marks HANDLED. */
  sendInput(ctx: RunContext, args: {inputId: string; workId: string; kind: 'STEER' | 'FOLLOW_UP' | 'MESSAGE'; text: string; dedupeKey: string; sourceRefs?: {id: string; revision: number}[]}) {
    this.hooks.assertRun(ctx);
    const work = this.stored(args.workId);
    if (!work || work.parentOwner.threadId !== ctx.threadId) throw new HarnessError('INVALID_AGENT_WORK', `Unknown work ${args.workId}`);
    const live = this.live.get(args.workId);
    const record = this.inbox.admit({
      inputId: args.inputId, taskId: ctx.threadId, targetOwner: work.childOwner,
      kind: args.kind, text: args.text, dedupeKey: args.dedupeKey, sourceRefs: args.sourceRefs,
    }, {liveSteer: live?.child.supportsLiveSteer === true && work.state === 'RUNNING'});
    if (record.delivery !== 'ACCEPTED') return record;
    if (AGENT_WORK_TERMINAL_STATES.has(work.state)) return this.inbox.rejectQueued(record.inputId, `Work ${args.workId} is ${work.state}; input cannot be delivered`);
    if (!live) return record; // QUEUED/starting work keeps a durable queue position.
    this.dispatchInput(args.workId, record.inputId);
    return record;
  }

  /** Queue mutation is revision/state checked and fenced against an adapter
   * send already in flight. Direct inbox helpers remain lower-level test/API
   * primitives; production commands go through these custody checks. */
  cancelInput(targetThreadId: string, inputId: string): void {
    if (this.dispatchingInputs.has(inputId)) throw new HarnessError('INVALID_AGENT_INPUT', `Input ${inputId} already entered native dispatch`);
    this.inbox.cancel(targetThreadId, inputId);
  }

  editInput(targetThreadId: string, inputId: string, text: string, expectedRevision: number) {
    if (this.dispatchingInputs.has(inputId)) throw new HarnessError('INVALID_AGENT_INPUT', `Input ${inputId} already entered native dispatch`);
    // A command retry after a crash between effect and receipt replays the
    // already-applied exact edit instead of failing on the advanced revision.
    const current = this.inbox.inspect(inputId);
    if (current?.targetOwner.threadId === targetThreadId && current.revision === expectedRevision + 1 && this.inbox.text(inputId) === text) return current;
    return this.inbox.edit(targetThreadId, inputId, text, expectedRevision);
  }

  reorderInputs(targetThreadId: string, orderedIds: string[]): void {
    const dispatching = orderedIds.find(inputId => this.dispatchingInputs.has(inputId));
    if (dispatching) throw new HarnessError('INVALID_AGENT_INPUT', `Input ${dispatching} already entered native dispatch`);
    this.inbox.reorder(targetThreadId, orderedIds);
  }

  /** Attach every durable ACCEPTED input for this exact live owner to the
   * serialized native delivery chain. Requeued/retried identities remain the
   * same records; no prompt is duplicated. */
  private pumpInputs(workId: string): void {
    const work = this.stored(workId), live = this.live.get(workId);
    if (!work || !live) return;
    for (const record of this.inbox.queue(work.childOwner.threadId)) this.dispatchInput(workId, record.inputId);
  }

  private validReceipt(receipt: AgentWorkSendReceipt | void, input: AgentWorkSend): receipt is AgentWorkSendReceipt {
    return !!receipt && receipt.entered === true && receipt.inputId === input.inputId && typeof receipt.receiptId === 'string' && receipt.receiptId.length > 0
      && receipt.owner.threadId === input.owner.threadId && receipt.owner.runId === input.owner.runId && receipt.owner.epoch === input.owner.epoch;
  }

  private dispatchInput(workId: string, inputId: string): void {
    const work = this.stored(workId), live = this.live.get(workId);
    if (!work || !live) return;
    live.delivery = live.delivery.then(async () => {
      const current = this.inbox.inspect(inputId);
      if (!current || current.delivery !== 'ACCEPTED') return;
      // Inputs admitted while startup was pending carry runId=null for this
      // same child epoch; the minted run completes that owner. A non-null or
      // older-epoch owner remains fenced and can never ride a later epoch.
      if (this.live.get(work.workId) !== live || current.targetOwner.threadId !== work.childOwner.threadId
        || (current.targetOwner.runId !== null && current.targetOwner.runId !== live.runId) || current.targetOwner.epoch !== work.childOwner.epoch) {
        this.inbox.markUnknown(inputId);
        return;
      }
      // Steering without a declared and demonstrated live-steer adapter stays
      // queued after current; it is never relabelled or forced through send().
      if (current.kind === 'STEER' && !live.child.supportsLiveSteer) return;
      const text = this.inbox.text(inputId) ?? '';
      this.dispatchingInputs.set(inputId, workId);
      try {
        const request = {inputId, kind: current.kind, text, owner: {threadId: work.childOwner.threadId, runId: live.runId, epoch: work.childOwner.epoch}};
        const receipt = await live.child.send(request);
        if (!this.validReceipt(receipt, request)) throw new HarnessError('NATIVE_INPUT_ACK_INVALID', 'The adapter did not return the exact input-entry receipt');
        const latest = this.inbox.inspect(inputId);
        if (!latest || latest.delivery !== 'ACCEPTED') return;
        if (this.live.get(work.workId) === live) this.inbox.markEntered(inputId);
        else this.inbox.markUnknown(inputId);
      } catch {
        const latest = this.inbox.inspect(inputId);
        if (latest?.delivery === 'ACCEPTED') this.inbox.markUnknown(inputId);
      } finally {
        this.dispatchingInputs.delete(inputId);
      }
    }).catch(() => {});
  }

  private async awaitChildCleanup(workId: string): Promise<void> {
    const opening = this.starting.get(workId);
    if (opening) await opening.catch(() => {});
    await this.closing.get(workId)?.result;
  }

  /** Parent stop/archive: revoke dispatch first, then cancel the child and
   * confirm teardown. Late results become historical artifacts only. */
  async revokeForParent(parentThreadId: string): Promise<void> {
    const works = storedAgentWorkRecords(this.hooks.store).filter(item => item.parentOwner.threadId === parentThreadId);
    for (const work of works) {
      if (AGENT_WORK_TERMINAL_STATES.has(work.state)) continue;
      this.releaseLive(work.workId, true);
      this.finish(work.workId, 'CANCELLED', {failureReason: 'PERMISSION_REVOKED'});
    }
    await Promise.all(works.map(work => this.awaitChildCleanup(work.workId)));
  }

  /** Confirm no live, starting or closing adapter remains for one work item.
   * Managed-child deletion uses this as the child-teardown precondition. */
  async confirmChildTeardown(workId: string): Promise<void> {
    if (this.live.has(workId) || this.starting.has(workId)) throw new HarnessError('APPROVAL_REQUIRED', 'The managed child adapter is still active.');
    const closing = this.closing.get(workId);
    if (closing) await closing.result;
    if (this.live.has(workId) || this.starting.has(workId) || this.closing.has(workId)) throw new HarnessError('APPROVAL_REQUIRED', 'The managed child teardown could not be confirmed.');
  }

  async stop(ctx: RunContext, workId: string): Promise<AgentWorkV1> {
    const work = this.stored(workId);
    if (!work || work.parentOwner.threadId !== ctx.threadId) throw new HarnessError('INVALID_AGENT_WORK', `Unknown work ${workId}`);
    if (!AGENT_WORK_TERMINAL_STATES.has(work.state)) { this.releaseLive(workId, true); this.finish(workId, 'CANCELLED', {}); }
    await this.awaitChildCleanup(workId);
    return this.stored(workId)!;
  }

  /** Resume never inherits handles: a fresh child epoch is dispatched only
   * after the durable admission's account, project, schema and grant bindings
   * all re-verify against the current parent. */
  async resume(ctx: RunContext, workId: string): Promise<AgentWorkV1> {
    this.assertOpen();
    const work = this.stored(workId);
    if (!this.enabled(work?.role)) throw new HarnessError('CAPABILITY_DENIED', 'agents.workV1 is disabled');
    this.hooks.assertRun(ctx);
    if (!work || work.parentOwner.threadId !== ctx.threadId) throw new HarnessError('INVALID_AGENT_WORK', `Unknown work ${workId}`);
    if (work.state === 'COMPLETED_REPORTED' || work.state === 'VERIFIED') throw new HarnessError('INVALID_AGENT_WORK', `Work ${workId} already reported`);
    if (!AGENT_WORK_TERMINAL_STATES.has(work.state)) throw new HarnessError('INVALID_AGENT_WORK', `Work ${workId} is still ${work.state}`);
    if (this.starting.has(workId)) throw new HarnessError('INVALID_AGENT_WORK', `Work ${workId} still has an adapter starting.`);
    await this.closing.get(workId)?.result;
    this.assertOpen();
    const parent = this.parent(ctx);
    const admission = storedAgentAdmission(this.hooks.store, workId, work.parentOwner.threadId);
    if (!admission) throw new HarnessError('STALE_AGENT_AUTHORITY', `No durable admission for ${workId}`);
    const binding = digest({modelId: parent.modelId, accountId: parent.accountId ?? null, projectId: parent.projectId, workspaceId: parent.workspaceId});
    if (binding !== admission.bindingDigest) throw new HarnessError('STALE_AGENT_AUTHORITY', 'Parent account, project or workspace binding changed since admission');
    if (digest(admission.admission.expectedOutputSchema) !== digest(work.expectedOutputSchema)) throw new HarnessError('STALE_AGENT_AUTHORITY', 'Output contract changed since admission');
    const availability = this.roleAvailability(ctx, work.role);
    if (!availability.available) throw new HarnessError('ROLE_UNAVAILABLE', `Role ${work.role} is unavailable: ${availability.reason}`);
    if (this.worksLive(ctx.threadId).length >= AGENT_WORK_LIMITS.concurrent) throw new HarnessError('AGENT_LIMIT', `At most ${AGENT_WORK_LIMITS.concurrent} active work items run in parallel`);
    // Authority is rebuilt against the current parent — revoked grants refuse
    // resume outright and re-scoped rights (including a narrowed worktree
    // binding) flow into the refreshed admission, never the stale snapshot.
    const {grants: effectiveGrants, proofMeta} = await this.admittedAuthority(ctx, {role: work.role, grantSubset: work.grantSubset, workId: work.workId, childThreadId: work.childOwner.threadId, approvalId: admission.admission.approvalId, allocationOperationId: admission.admission.allocationOperationId}, 'STALE_AGENT_AUTHORITY');
    // A parent stop during the awaited authority check must not let this
    // pending resume start a child on the revoked run.
    this.assertOpen();
    this.hooks.assertRun(ctx);

    const ledger = this.ledger();
    if (work.budget.tokens !== null && this.hooks.globalBudget?.tokens != null && ledger.reservedTokens + ledger.spentTokens + work.budget.tokens > this.hooks.globalBudget.tokens)
      throw new HarnessError('AGENT_BUDGET_EXHAUSTED', 'Resumed work exceeds the remaining agent budget');
    if (work.budget.ms !== null && this.hooks.globalBudget?.ms != null && ledger.reservedMs + ledger.spentMs + work.budget.ms > this.hooks.globalBudget.ms)
      throw new HarnessError('AGENT_BUDGET_EXHAUSTED', 'Resumed work exceeds the remaining agent wall-time budget');

    const epoch = work.childOwner.epoch + 1;
    const resumed: AgentWorkV1 = AgentWorkV1Schema.parse({...work,
      state: 'QUEUED', parentOwner: {threadId: ctx.threadId, runId: ctx.runId, epoch: ctx.epoch}, childOwner: {threadId: work.childOwner.threadId, runId: null, epoch},
      outputRef: null, repairAttempts: 0, failureReason: undefined,
      updatedAt: new Date().toISOString(), revision: work.revision + 1});
    this.hooks.store.internal('agentWork.resumed', ctx.threadId, () => {
      // Concurrent resumes cannot both reserve: the state re-check and the
      // reservation commit inside one transaction.
      const current = this.stored(workId);
      if (!current || current.revision !== work.revision || !AGENT_WORK_TERMINAL_STATES.has(current.state))
        throw new HarnessError('INVALID_AGENT_WORK', `Work ${workId} is already ${current?.state ?? 'missing'}`);
      // The live-cap check above also ran before the awaited authority proof;
      // re-verify it inside the reservation transaction.
      if (this.worksLive(ctx.threadId).length >= AGENT_WORK_LIMITS.concurrent) throw new HarnessError('AGENT_LIMIT', `At most ${AGENT_WORK_LIMITS.concurrent} active work items run in parallel`);
      this.hooks.store.put(WORK_KIND, workId, ctx.threadId, resumed);
      this.hooks.store.put(ADMISSION_KIND, workId, ctx.threadId, {...admission, grants: effectiveGrants, proofMeta});
      const next = this.ledger();
      // The budget checks above also ran before the awaited authority proof;
      // re-verify inside this transaction so racing resumes cannot
      // over-reserve.
      if (work.budget.tokens !== null && this.hooks.globalBudget?.tokens != null && next.reservedTokens + next.spentTokens + work.budget.tokens > this.hooks.globalBudget.tokens) throw new HarnessError('AGENT_BUDGET_EXHAUSTED', 'Resumed work exceeds the remaining agent budget');
      if (work.budget.ms !== null && this.hooks.globalBudget?.ms != null && next.reservedMs + next.spentMs + work.budget.ms > this.hooks.globalBudget.ms) throw new HarnessError('AGENT_BUDGET_EXHAUSTED', 'Resumed work exceeds the remaining agent wall-time budget');
      next.reservedTokens += work.budget.tokens ?? 0; next.reservedMs += work.budget.ms ?? 0;
      this.hooks.store.put(BUDGET_KIND, BUDGET_ID, null, next);
      const thread = storedAgentThread(this.hooks.store, work.childOwner.threadId);
      this.reserveChildUsage(resumed, ctx, thread);
      if (thread) this.hooks.store.put('thread', thread.id, thread.id, {...thread, epoch, runId: null, status: 'working'});
    });
    return this.dispatch(resumed, admission.admission, effectiveGrants);
  }

  /** Restart: every non-terminal work becomes INTERRUPTED with its durable
   * facts intact; the visible graph is rebuilt from records only. */
  recover(): void {
    for (const work of storedAgentWorkRecords(this.hooks.store)) {
      if (AGENT_WORK_TERMINAL_STATES.has(work.state)) continue;
      this.finish(work.workId, 'INTERRUPTED', {failureReason: 'UNKNOWN'});
    }
    this.inbox.recover();
  }

  reconstruct(parentThreadId: string): {workId: string; role: AgentWorkRole; state: AgentWorkV1['state']; childThreadId: string; childKnown: boolean; outputRef: AgentWorkV1['outputRef']}[] {
    return storedAgentWorkRecords(this.hooks.store)
      .filter(work => work.parentOwner.threadId === parentThreadId)
      .map(work => ({
        workId: work.workId, role: work.role, state: work.state,
        childThreadId: work.childOwner.threadId,
        childKnown: storedAgentThread(this.hooks.store, work.childOwner.threadId) !== null,
        outputRef: work.outputRef,
      }));
  }

  /** Whether the live child accepts runtime steering right now. */
  supportsLiveSteer(workId: string): boolean {
    const live = this.live.get(workId);
    return live ? live.child.supportsLiveSteer : false;
  }

  inspect(workId: string): AgentWorkV1 | null { return this.stored(workId) ?? null; }
  listForParent(threadId: string): AgentWorkV1[] { return storedAgentWorkRecords(this.hooks.store).filter(work => work.parentOwner.threadId === threadId); }
  dispatchedGrants(workId: string): ResourceGrant[] | null { return storedAgentAdmission(this.hooks.store, workId, this.stored(workId)?.parentOwner.threadId)?.grants ?? null; }
  rawOutputArtifact(workId: string): WorkArtifact | null {
    return storedWorkArtifacts(this.hooks.store).filter(item => item.workId === workId && item.kind === 'raw-output').at(-1) ?? null;
  }
  lateArtifacts(workId: string): WorkArtifact[] { return storedWorkArtifacts(this.hooks.store).filter(item => item.workId === workId && item.kind === 'late-output'); }
  /** Private verification projection. `actualTokens` requires an independent
   * census and confirmed teardown. `knownTokens` can be a partial subtotal.
   * Settlement retires the active reservation and retains its conservative debit. */
  childUsage(workId: string, epoch: number) {
    const usage = this.usageEpoch(workId, epoch);
    if (!usage) return null;
    const {knownTokens, actualTokens, settlement} = usage;
    return {
      parentOwner: usage.parentOwner, childOwner: usage.childOwner, settlement,
      requestedTokens: usage.requestedTokens, reservedTokens: settlement === null ? usage.requestedTokens ?? 0 : 0,
      knownTokens, actualTokens, chargedTokens: usage.chargedTokens,
      releasedTokens: 0,
    };
  }
  budgetLedger(): BudgetLedger { return this.ledger(); }
  budgetLimits(): {tokens: number | null; ms: number | null} { return this.hooks.globalBudget ?? {tokens: null, ms: null}; }

  async cancel(ctx: RunContext): Promise<void> { await this.revokeForParent(ctx.threadId); }

  async dispose(): Promise<void> {
    this.closed = true;
    for (const workId of [...this.live.keys()]) this.releaseLive(workId, false);
    for (const [workId, closing] of this.closing) if (closing.failed) this.closeChild(workId, closing.child, closing.cancel, closing.owner);
    await Promise.allSettled([...this.starting.values()]);
    const results = await Promise.allSettled([...this.closing.values()].map(closing => closing.result));
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length) throw new AggregateError(failures, 'Could not confirm cleanup of every agent work adapter.');
  }
}
