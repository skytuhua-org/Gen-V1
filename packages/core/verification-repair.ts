import {randomUUID} from 'node:crypto';
import {HarnessError, type Operation, type Thread} from '../contracts/index.ts';
import {z} from 'zod';
import {approvalSchema, toolEffectSchema, toolOwnerSchema, type ApprovalV1, type ToolEffectRecord, type ToolOwner} from '../contracts/tool-effects.ts';
import {checkObservationV1Schema, visualObservationV1Schema, type CheckObservationV1, type VisualObservationV1} from '../contracts/verification.ts';
import {verificationIntentSchema, type VerificationIntent, type VerificationPrepareInput} from '../contracts/verification-workflow.ts';
import {verificationRepairNextSchema, verificationRepairPlanSchema, verificationRepairStartSchema, type VerificationRepairPlan, type VerificationRepairStop, type VerificationWorkflowView} from '../contracts/verification-repair.ts';
import {digest, type Store} from '../storage/store.ts';
import {assertVerificationSourceRoot, sourceDigestSync, type RecipeExecutionResult} from './project-verification.ts';
import {observationMatchesThreadOwner, verificationFailureIdentity} from './verification-gate.ts';
import {ownerFor, type ToolEffectLedger} from './tool-effects.ts';
import {storedExecutionArchiveMarker} from './execution-context-state.ts';
import type {ManagedVerificationRecord, VerificationWorkflow} from './verification-workflow.ts';

const now = () => new Date().toISOString();
const denied = (code: string, message: string) => new HarnessError(code, message);
const scopeOf = (intent: VerificationIntent) => digest({recipe: intent.recipe, binding: intent.binding, requirements: intent.requirements,
  sourceFiles: intent.sourceFiles, dependencyFiles: intent.dependencyFiles, readiness: intent.readiness, checklist: intent.checklist,
  qa: intent.qa ? {prompt: intent.qa.admission.prompt, model: intent.qa.model} : null});
const failureDigest = (values: (CheckObservationV1 | VisualObservationV1)[]) => digest(values.filter(value => value.outcome === 'FAIL').map(value => verificationFailureIdentity(value)).sort());
function errorStop(error: unknown): VerificationRepairStop {
  const code = error instanceof HarnessError ? error.code : '';
  if (['REPAIR_BUDGET', 'QA_BUDGET_EXHAUSTED'].includes(code)) return 'BUDGET';
  if (['CANCELLED_RUN', 'CANCELLED'].includes(code)) return 'CANCELLED';
  if (['BLOCKED_SOURCE_DRIFT', 'STALE_REVISION', 'REPAIR_SCOPE'].includes(code)) return 'CONFLICT';
  if (['APPROVAL_REQUIRED', 'CAPABILITY_DENIED', 'EXECUTION_BINDING_CHANGED', 'PROJECT_TRUST_INVALIDATED', 'VERIFICATION_BACKEND_UNAVAILABLE'].includes(code)) return 'REVOKED';
  return 'BLOCKED';
}
export interface PreparedRepair {readonly plan: VerificationRepairPlan; readonly input: VerificationPrepareInput; readonly initial: boolean; readonly expectedExecutionId: string}

/* Durable verification-repair rows control bounded retry custody, budget
 * accounting and recovery. Validate interpreted shape plus exact storage
 * key/custody before those decisions. */
function invalidVerificationRepairState(): never {
  throw new HarnessError('VERIFICATION_REPAIR_STORE_INVALID', 'Durable verification repair state is invalid.');
}
function checkedVerificationRepairState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidVerificationRepairState();
  return parsed.data;
}
function verificationRepairJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidVerificationRepairState(); }
}
function verificationRepairRow(store: Store, kind: string, id: string): {threadId: string | null; value: unknown} | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as {threadId: string | null; body: string} | undefined;
  return row === undefined ? null : {threadId: row.threadId, value: verificationRepairJson(row.body)};
}
function verificationRepairRows(store: Store, kind: string, threadId?: string): {id: string; threadId: string | null; value: unknown}[] {
  const rows = (threadId === undefined
    ? store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind)
    : store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all(kind, threadId)) as {id: string; threadId: string | null; body: string}[];
  return rows.map(row => ({id: row.id, threadId: row.threadId, value: verificationRepairJson(row.body)}));
}
const verificationRepairThreadSchema = z.looseObject({
  id: z.string().min(1), epoch: z.number().int().nonnegative(), runId: z.string().nullable(), modelId: z.string().nullable(), accountId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(), kind: z.enum(['main', 'side', 'delegate']).optional(), sideParentId: z.string().nullable().optional(),
});
const verificationOperationSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().positive(), kind: z.string().min(1),
  args: z.record(z.string(), z.unknown()), status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']), approved: z.boolean(),
});
const verificationManagedRowSchema = z.strictObject({
  operationId: z.string().min(1), intent: verificationIntentSchema,
  status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']), outcome: z.unknown().optional(), cleanupFailures: z.array(z.string()).optional(),
});
const verificationQaLifecycleSchema = z.looseObject({
  version: z.literal(1), workId: z.string().min(1), operationId: z.string().min(1), executionId: z.string().min(1), owner: toolOwnerSchema,
  budget: z.unknown(), observedTokens: z.number().int().nonnegative().nullable().optional(),
});
const repairCurrentSchema = z.strictObject({planId: z.string().min(1).max(160)});
function storedVerificationThread(store: Store, threadId: string): Thread | null {
  const row = verificationRepairRow(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedVerificationRepairState(verificationRepairThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || row.threadId !== threadId) invalidVerificationRepairState();
  return thread;
}
function storedVerificationOperation(store: Store, operationId: string): Operation | null {
  const row = verificationRepairRow(store, 'operation', operationId);
  if (!row) return null;
  const operation = checkedVerificationRepairState(verificationOperationSchema, row.value) as unknown as Operation;
  if (operation.id !== operationId || row.threadId !== operation.threadId) invalidVerificationRepairState();
  return operation;
}
function storedVerificationOperations(store: Store, threadId: string): Operation[] {
  return verificationRepairRows(store, 'operation', threadId).map(row => {
    const operation = checkedVerificationRepairState(verificationOperationSchema, row.value) as unknown as Operation;
    if (operation.id !== row.id || row.threadId !== operation.threadId) invalidVerificationRepairState();
    return operation;
  });
}
function storedManagedVerification(store: Store, threadId: string): ManagedVerificationRecord | null {
  const row = verificationRepairRow(store, 'verificationManaged', threadId);
  if (!row) return null;
  const managed = checkedVerificationRepairState(verificationManagedRowSchema, row.value) as ManagedVerificationRecord;
  if (row.threadId !== threadId) invalidVerificationRepairState();
  return managed;
}
function checkedRepairPlan(value: unknown, rowId: string, rowThreadId: string | null): VerificationRepairPlan {
  const plan = checkedVerificationRepairState(verificationRepairPlanSchema, value);
  if (plan.planId !== rowId || rowThreadId !== plan.owner.threadId) invalidVerificationRepairState();
  return plan;
}
function storedRepairPlan(store: Store, planId: string): VerificationRepairPlan | null {
  const row = verificationRepairRow(store, 'verificationRepair', planId);
  return row ? checkedRepairPlan(row.value, planId, row.threadId) : null;
}
function storedRepairPlans(store: Store, threadId?: string): VerificationRepairPlan[] {
  return verificationRepairRows(store, 'verificationRepair', threadId).map(row => checkedRepairPlan(row.value, row.id, row.threadId));
}
function storedQaLifecycle(store: Store, workId: string): z.infer<typeof verificationQaLifecycleSchema> | null {
  const row = verificationRepairRow(store, 'verificationQaLifecycle', workId);
  if (!row) return null;
  const receipt = checkedVerificationRepairState(verificationQaLifecycleSchema, row.value);
  if (receipt.workId !== workId || row.threadId !== receipt.owner.threadId) invalidVerificationRepairState();
  return receipt;
}
function storedToolEffect(store: Store, effectId: string): ToolEffectRecord | null {
  const row = verificationRepairRow(store, 'toolEffect', effectId);
  if (!row) return null;
  const effectSchema = toolEffectSchema.extend({threadId: z.string(), transitions: z.array(z.unknown()), outcome: z.strictObject({value: z.unknown().optional(), error: z.string().optional()}).optional()});
  const effect = checkedVerificationRepairState(effectSchema, row.value) as ToolEffectRecord;
  if (effect.invocationId !== effectId || row.threadId !== effect.owner.threadId) invalidVerificationRepairState();
  return effect;
}
function storedApproval(store: Store, approvalId: string): ApprovalV1 | null {
  const row = verificationRepairRow(store, 'approval', approvalId);
  if (!row) return null;
  const approval = checkedVerificationRepairState(approvalSchema, row.value) as ApprovalV1;
  if (approval.approvalId !== approvalId || row.threadId !== approval.owner.threadId) invalidVerificationRepairState();
  return approval;
}
function storedObservations<T extends CheckObservationV1 | VisualObservationV1>(store: Store, kind: 'checkObservation' | 'visualObservation', threadId: string): T[] {
  const schema = kind === 'checkObservation' ? checkObservationV1Schema : visualObservationV1Schema;
  return verificationRepairRows(store, kind, threadId).map(row => {
    const observation = checkedVerificationRepairState(schema, row.value) as T;
    if (row.threadId !== threadId || observation.owner.threadId !== threadId) invalidVerificationRepairState();
    return observation;
  });
}
function storedRepairCurrent(store: Store, threadId: string): void {
  const row = verificationRepairRow(store, 'verificationRepairCurrent', threadId);
  if (!row) return;
  const current = checkedVerificationRepairState(repairCurrentSchema, row.value);
  if (row.threadId !== threadId) invalidVerificationRepairState();
  void current;
}

/** A plan can prepare another reviewable operation, never approve an edit or
 * reuse a consumed executor. All writes run in the caller's host transaction. */
export class VerificationRepair {
  private readonly candidates = new WeakSet<PreparedRepair>();
  private readonly running = new Map<string, AbortController>();
  constructor(private readonly store: Store, private readonly workflow: VerificationWorkflow, private readonly operationEffects?: Pick<ToolEffectLedger, 'matchesRecoveredOperationDispatch'>) {}
  private load(planId: string, threadId: string): VerificationRepairPlan {
    storedRepairCurrent(this.store, threadId);
    const plan = storedRepairPlan(this.store, planId);
    if (!plan) throw denied('APPROVAL_REQUIRED', 'The repair plan is unavailable.');
    if (plan.owner.threadId !== threadId) throw denied('APPROVAL_REQUIRED', 'The repair belongs to another task.');
    return plan;
  }
  private current(owner: ToolOwner): Thread {
    const thread = storedVerificationThread(this.store, owner.threadId);
    if (!thread || digest(ownerFor(thread)) !== digest(owner)) throw denied('APPROVAL_REQUIRED', 'The repair parent owner changed.');
    return thread;
  }
  private observations(intent: VerificationIntent) {
    return [...storedObservations<CheckObservationV1>(this.store, 'checkObservation', intent.owner.threadId), ...storedObservations<VisualObservationV1>(this.store, 'visualObservation', intent.owner.threadId)]
      .filter(value => value.executionId === intent.executionId && digest(value.owner) === digest(intent.owner) && value.observationKind !== 'review-advisory');
  }
  private observedTokens(operation: Operation, intent: VerificationIntent): number | null {
    if (!intent.qa) return null;
    const receipt = storedQaLifecycle(this.store, intent.qa.admission.workId);
    if (!receipt || receipt.version !== 1 || receipt.workId !== intent.qa.admission.workId || receipt.operationId !== operation.id || receipt.executionId !== intent.executionId || digest(receipt.owner ?? null) !== digest(intent.owner) || digest(receipt.budget ?? null) !== digest(intent.qa.admission.budget)) return null;
    return typeof receipt.observedTokens === 'number' && Number.isSafeInteger(receipt.observedTokens) && receipt.observedTokens >= 0 ? receipt.observedTokens : null;
  }
  private stopped(plan: VerificationRepairPlan): VerificationRepairStop | null {
    return plan.stopped ?? (Date.now() >= Date.parse(plan.deadline) || plan.attempts.length >= 3 && plan.attempts.at(-1)?.outcome !== 'RUNNING' || plan.budget.tokens > 0 && plan.chargedTokens >= plan.budget.tokens ? 'BUDGET' : null);
  }
  private save(plan: VerificationRepairPlan): void {
    const parsed = verificationRepairPlanSchema.parse(plan); this.store.put('verificationRepair', plan.planId, plan.owner.threadId, parsed);
    this.store.put('verificationRepairCurrent', plan.owner.threadId, plan.owner.threadId, {planId: plan.planId});
  }

  private isExecutedFailure(thread: Thread, managed: ManagedVerificationRecord, intent: VerificationIntent): boolean {
    const operation = storedVerificationOperation(this.store, managed.operationId), effect = operation && storedToolEffect(this.store, `operation:${operation.id}@${operation.revision}`);
    const approval = effect?.approvalId ? storedApproval(this.store, effect.approvalId) : null;
    return Boolean(managed.status === 'failed' && managed.outcome === 'FAIL' && operation?.approved && operation.status === 'failed' && digest(operation.args) === digest({intent}) &&
      effect?.state === 'FAILED' && digest(effect.owner) === digest(intent.owner) && approval && approval.remainingUses === 0 && digest(approval.owner) === digest(intent.owner) &&
      this.operationEffects?.matchesRecoveredOperationDispatch(effect, operation, thread) && this.observations(intent).some(value => value.outcome === 'FAIL'));
  }
  view(threadId: string, qaAvailable: boolean): VerificationWorkflowView | null {
    const thread = storedVerificationThread(this.store, threadId), managed = storedManagedVerification(this.store, threadId);
    if (!thread || !managed) return null;
    const parsed = verificationIntentSchema.safeParse(managed.intent);
    if (!parsed.success || !observationMatchesThreadOwner(parsed.data, thread)) return null;
    const intent = parsed.data, owner = ownerFor(thread);
    let unavailableReason: string | null = null;
    try {
      this.workflow.rerunInput(owner, {executionId: intent.executionId});
      if (intent.qa && !qaAvailable) throw denied('QA_UNAVAILABLE', 'This host has no enabled restricted QA runtime.');
      if (intent.qa && (!owner.runId || !thread.modelId)) throw denied('QA_UNAVAILABLE', 'Resume this task before preparing checks that include QA. The approved QA review remains required.');
      if (storedVerificationOperations(this.store, threadId).some(operation => operation.kind === 'verification.run' && ['prepared', 'running', 'unknown'].includes(operation.status)))
        throw denied('VERIFICATION_BUSY', 'Resolve the outstanding verification operation before preparing another.');
    } catch (error) {if (error instanceof HarnessError && error.code === 'VERIFICATION_REPAIR_STORE_INVALID') throw error; unavailableReason = error instanceof Error ? error.message.slice(0, 500) : 'Verification preparation is unavailable.';}
    const plan = storedRepairPlans(this.store, threadId).find(value => value.recipeId === intent.recipe.recipeId && observationMatchesThreadOwner(value, thread));
    let repair: VerificationWorkflowView['repair'] = null;
    if (plan) {
      const stopped = this.stopped(plan), running = plan.attempts.some(attempt => attempt.outcome === 'RUNNING');
      const expectedExecutionId = plan.attempts.at(-1)?.executionId ?? plan.baselineExecutionId;
      const reason = scopeOf(intent) !== plan.scopeDigest || intent.executionId !== expectedExecutionId
        ? 'A separate verification replaced this repair plan. Its previous attempts and budget remain recorded.' : unavailableReason;
      const reservedTokens = plan.attempts.filter(attempt => attempt.outcome === 'RUNNING').reduce((total, attempt) => total + attempt.reservedTokens, 0);
      repair = {planId: plan.planId, revision: plan.revision, attempts: plan.attempts.length, maxAttempts: 3,
        state: stopped ? running ? 'STOPPING' : 'STOPPED' : plan.pendingOperationId ? running ? 'RUNNING' : 'AWAITING_APPROVAL' : reason ? 'BLOCKED' : 'READY',
        remainingTokens: Math.max(0, plan.budget.tokens - plan.chargedTokens - reservedTokens), reservedTokens, remainingMs: Math.max(0, Date.parse(plan.deadline) - Date.now()), deadline: plan.deadline,
        stopped, stopDetail: plan.stopDetail ?? (stopped === 'BUDGET' ? 'The repair deadline, token allocation or attempt limit is exhausted.' : null), unavailableReason: reason,
        canContinue: !stopped && !plan.pendingOperationId && !reason,
        canStop: !plan.stopped && thread.mode !== 'plan' && thread.kind !== 'delegate' && thread.kind !== 'side' && !thread.sideParentId && !storedExecutionArchiveMarker(this.store, threadId)};
    }
    return {ownerKey: digest(owner), executionId: intent.executionId, recipeId: intent.recipe.recipeId, qa: Boolean(intent.qa),
      canRerun: !unavailableReason, canStartRepair: !unavailableReason && !plan && this.isExecutedFailure(thread, managed, intent), unavailableReason,
      suggestedBudget: {tokens: intent.qa ? Math.min(300_000, (intent.qa.admission.budget.tokens ?? 1000) * 3) : 0, ms: 900_000}, repair};
  }
  prepare(owner: ToolOwner, kind: 'start' | 'next', raw: unknown): PreparedRepair {
    const thread = this.current(owner); let plan: VerificationRepairPlan, executionId: string;
    if (kind === 'start') {
      const request = verificationRepairStartSchema.parse(raw); executionId = request.executionId;
      this.workflow.rerunInput(owner, {executionId});
      const managed = storedManagedVerification(this.store, owner.threadId)!, intent = verificationIntentSchema.parse(managed.intent);
      if (!this.isExecutedFailure(thread, managed, intent))
        throw denied('REPAIR_REQUIRES_FAILURE', 'Start repair from the current settled executed failure.');
      if (storedRepairPlans(this.store, owner.threadId).some(value => value.recipeId === intent.recipe.recipeId && observationMatchesThreadOwner(value, thread))) throw denied('REPAIR_STOPPED', 'This recipe already has a bounded repair plan. Its history and budget cannot be reset.');
      const createdAt = now();
      plan = {version: 1, planId: `repair-${randomUUID()}`, owner, recipeId: intent.recipe.recipeId, scopeDigest: scopeOf(intent), baselineExecutionId: executionId,
        baselineFailureDigest: failureDigest(this.observations(intent)), budget: request.budget, deadline: new Date(Date.now() + request.budget.ms).toISOString(), revision: 1,
        chargedTokens: 0, pendingOperationId: null, attempts: [], stopped: null, stopDetail: null, createdAt, updatedAt: createdAt};
    } else {
      const request = verificationRepairNextSchema.parse(raw); plan = this.load(request.planId, owner.threadId);
      if (plan.revision !== request.revision) throw denied('STALE_REVISION', 'The repair progress changed; review the current state.');
      if (!observationMatchesThreadOwner(plan, thread)) throw denied('REPAIR_SCOPE', 'The repair project, working copy or account changed.');
      if (this.stopped(plan)) throw denied('REPAIR_STOPPED', `Repair stopped: ${this.stopped(plan)}.`);
      if (plan.pendingOperationId) throw denied('VERIFICATION_BUSY', 'Resolve the pending repair operation first.');
      executionId = plan.attempts.at(-1)?.executionId ?? plan.baselineExecutionId;
    }
    const input = this.workflow.rerunInput(owner, {executionId}), current = storedManagedVerification(this.store, owner.threadId)!;
    if (scopeOf(current.intent) !== plan.scopeDigest) throw denied('REPAIR_SCOPE', 'The repair must keep its exact approved recipe and requirement selectors.');
    const remainingMs = Date.parse(plan.deadline) - Date.now(), remainingTokens = plan.budget.tokens - plan.chargedTokens;
    if (remainingMs < 1000 || input.qa && remainingTokens < 1) throw denied('REPAIR_BUDGET', 'The remaining repair budget cannot admit another attempt.');
    if (input.qa) input.qa.budget = {tokens: Math.min(input.qa.budget.tokens, remainingTokens), ms: Math.min(input.qa.budget.ms, remainingMs)};
    const candidate = Object.freeze({plan, input, initial: kind === 'start', expectedExecutionId: executionId}); this.candidates.add(candidate); return candidate;
  }
  private assertCandidate(candidate: PreparedRepair): void {
    if (!this.candidates.has(candidate)) throw denied('APPROVAL_REQUIRED', 'Repair preparation has no host custody.');
    const {plan} = candidate, thread = storedVerificationThread(this.store, plan.owner.threadId);
    if (!thread || !observationMatchesThreadOwner(plan, thread)) throw denied('REPAIR_SCOPE', 'The repair owner changed before preparation committed.');
    if (candidate.initial) {
      if (storedRepairPlans(this.store, plan.owner.threadId).some(value => value.recipeId === plan.recipeId && observationMatchesThreadOwner(value, thread))) throw denied('REPAIR_STOPPED', 'This recipe already has a repair plan.');
    } else if (digest(this.load(plan.planId, plan.owner.threadId)) !== digest(plan)) throw denied('STALE_REVISION', 'The repair changed during preparation.');
    const managed = storedManagedVerification(this.store, plan.owner.threadId);
    if (managed?.intent.executionId !== candidate.expectedExecutionId || scopeOf(managed.intent) !== plan.scopeDigest) throw denied('REPAIR_SCOPE', 'Another verification replaced the repair source execution.');
    if (this.stopped(plan)) throw denied('REPAIR_BUDGET', 'The repair budget is exhausted.');
  }
  bind(candidate: PreparedRepair, intent: VerificationIntent): VerificationIntent {
    this.assertCandidate(candidate);
    if (scopeOf(intent) !== candidate.plan.scopeDigest) throw denied('REPAIR_SCOPE', 'The prepared recipe or approved execution environment changed.');
    const plan = candidate.plan;
    return verificationIntentSchema.parse({...intent, repair: {planId: plan.planId, planRevision: plan.revision + 1, attempt: plan.attempts.length + 1, scopeDigest: plan.scopeDigest, deadline: plan.deadline, budget: plan.budget}});
  }
  prepared(candidate: PreparedRepair, operation: Operation): void {
    this.assertCandidate(candidate); const plan = candidate.plan;
    this.save({...plan, pendingOperationId: operation.id, revision: plan.revision + 1, updatedAt: now()}); this.candidates.delete(candidate);
  }
  assertApproval(operation: Operation, intent: VerificationIntent): void {
    if (!intent.repair) return;
    const plan = this.load(intent.repair.planId, operation.threadId), thread = this.current(intent.owner);
    if (!observationMatchesThreadOwner(plan, thread) || plan.pendingOperationId !== operation.id || plan.revision !== intent.repair.planRevision || plan.attempts.length + 1 !== intent.repair.attempt || scopeOf(intent) !== plan.scopeDigest || digest(intent.repair) !== digest({planId: plan.planId, planRevision: plan.revision, attempt: plan.attempts.length + 1, scopeDigest: plan.scopeDigest, deadline: plan.deadline, budget: plan.budget})) throw denied('REPAIR_SCOPE', 'The exact repair approval no longer matches its plan.');
    if (this.stopped(plan)) throw denied('REPAIR_BUDGET', 'The repair plan has stopped or exhausted its budget.');
    if (intent.qa && (intent.qa.admission.budget.tokens === null || intent.qa.admission.budget.tokens > plan.budget.tokens - plan.chargedTokens || intent.qa.admission.budget.ms === null || intent.qa.admission.budget.ms > plan.budget.ms)) throw denied('REPAIR_BUDGET', 'The approved QA request exceeds the remaining repair allocation.');
    const prior = storedManagedVerification(this.store, operation.threadId);
    if (prior?.intent.executionId !== (plan.attempts.at(-1)?.executionId ?? plan.baselineExecutionId)) throw denied('REPAIR_SCOPE', 'Another verification replaced the repair execution.');
  }
  admit(operation: Operation, intent: VerificationIntent): void {
    if (!intent.repair) return; this.assertApproval(operation, intent);
    const plan = this.load(intent.repair.planId, operation.threadId), startedAt = now();
    this.save({...plan, revision: plan.revision + 1, updatedAt: startedAt, attempts: [...plan.attempts, {attempt: intent.repair.attempt, operationId: operation.id, executionId: intent.executionId, owner: intent.owner, outcome: 'RUNNING', failureDigest: null, reservedTokens: intent.qa?.admission.budget.tokens ?? 0, observedTokens: null, startedAt, endedAt: null}]});
  }
  private assertLive(operation: Operation, intent: VerificationIntent): void {
    const plan = this.load(intent.repair!.planId, operation.threadId), attempt = plan.attempts.at(-1);
    if (plan.stopped || plan.pendingOperationId !== operation.id || attempt?.operationId !== operation.id || attempt.executionId !== intent.executionId || attempt.outcome !== 'RUNNING' || digest(attempt.owner) !== digest(intent.owner)) throw denied('CANCELLED_RUN', 'The repair attempt is no longer active.');
    if (Date.now() >= Date.parse(plan.deadline)) throw denied('REPAIR_BUDGET', 'The repair deadline expired.');
  }
  async run(operation: Operation, intent: VerificationIntent, signal: AbortSignal, assertCurrent: () => void, execute: (signal: AbortSignal, fence: () => void) => Promise<RecipeExecutionResult>): Promise<RecipeExecutionResult> {
    if (!intent.repair) return execute(signal, assertCurrent);
    const key = intent.repair.planId; if (this.running.has(key)) throw denied('VERIFICATION_BUSY', 'This repair already owns an execution.');
    const control = new AbortController(), abort = () => control.abort(signal.reason), deadline = Date.parse(intent.repair.deadline);
    signal.addEventListener('abort', abort, {once: true}); if (signal.aborted) abort();
    const timer = setTimeout(() => control.abort(denied('REPAIR_BUDGET', 'The repair deadline expired.')), Math.max(0, deadline - Date.now())); this.running.set(key, control);
    const fence = () => {assertCurrent(); this.assertLive(operation, intent); if (control.signal.aborted) throw control.signal.reason ?? denied('CANCELLED_RUN', 'Repair was stopped.');};
    try {fence(); return await execute(control.signal, fence);} finally {clearTimeout(timer); signal.removeEventListener('abort', abort); if (this.running.get(key) === control) this.running.delete(key);}
  }
  private finish(operation: Operation, intent: VerificationIntent, result?: RecipeExecutionResult, error?: unknown): void {
    if (!intent.repair) return;
    const plan = this.load(intent.repair.planId, operation.threadId); if (plan.pendingOperationId !== operation.id) return;
    const attempt = plan.attempts.at(-1), owned = attempt?.operationId === operation.id && attempt.outcome === 'RUNNING' ? attempt : null;
    const observedTokens = this.observedTokens(operation, intent);
    const chargedTokens = plan.chargedTokens + (owned ? Math.max(owned.reservedTokens, observedTokens ?? 0) : 0);
    const outcome: VerificationRepairPlan['attempts'][number]['outcome'] = operation.status === 'unknown' ? 'UNKNOWN' : result?.outcome ?? (operation.status === 'cancelled' ? 'CANCELLED' : 'BLOCKED');
    const fingerprint = result?.outcome === 'FAIL' ? failureDigest(this.observations(intent)) : null;
    let stopped = plan.stopped, detail = plan.stopDetail;
    if (outcome === 'UNKNOWN' || result?.cleanupFailures.length) {stopped = 'BLOCKED'; detail = 'Owned cleanup or the execution outcome could not be confirmed.';}
    else if (Date.now() >= Date.parse(plan.deadline) || plan.budget.tokens > 0 && chargedTokens >= plan.budget.tokens) {stopped = 'BUDGET'; detail = 'The repair deadline or token allocation is exhausted.';}
    else if (error) {stopped = errorStop(error); detail = error instanceof Error ? error.message.slice(0, 500) : 'Repair execution was unavailable.';}
    else if (outcome === 'CANCELLED') stopped = 'CANCELLED';
    else if (result) {
      try {assertVerificationSourceRoot(this.store, operation.threadId, intent.recipe.workspaceIdentity.canonicalPath);
        const root = intent.recipe.workspaceIdentity.canonicalPath;
        if (digest({codeDigest: sourceDigestSync(root, intent.sourceFiles), dependencyDigest: sourceDigestSync(root, intent.dependencyFiles)}) !== digest(intent.sourceCut)) throw denied('BLOCKED_SOURCE_DRIFT', 'Sources changed during the repair attempt.');
      } catch (changed) {stopped = errorStop(changed); detail = changed instanceof Error ? changed.message.slice(0, 500) : 'Repair source authority changed.';}
      if (!stopped) {
        if (outcome === 'PASS') stopped = 'PASSED';
        else if (outcome === 'BLOCKED') stopped = 'BLOCKED';
        else if (fingerprint === (plan.attempts.at(-2)?.failureDigest ?? plan.baselineFailureDigest)) stopped = 'UNCHANGED_FAILURE';
        else if (plan.attempts.length >= 3) stopped = 'BUDGET';
      }
    }
    const endedAt = now(), attempts = owned ? [...plan.attempts.slice(0, -1), {...owned, outcome, observedTokens, failureDigest: fingerprint, endedAt}] : plan.attempts;
    this.save({...plan, attempts, chargedTokens, pendingOperationId: null, stopped, stopDetail: detail, revision: plan.revision + 1, updatedAt: endedAt});
  }
  settled(operation: Operation, intent: VerificationIntent, result: RecipeExecutionResult): void {this.finish(operation, intent, result);}
  failed(operation: Operation, error: unknown): void {const parsed = verificationIntentSchema.safeParse(operation.args.intent); if (parsed.success) this.finish(operation, parsed.data, undefined, error);}
  rejected(operation: Operation): void {this.failed(operation, denied('CANCELLED_RUN', 'The user declined the repair operation.'));}
  stop(threadId: string, raw: unknown): VerificationRepairPlan {
    const request = verificationRepairNextSchema.parse(raw), plan = this.load(request.planId, threadId), thread = storedVerificationThread(this.store, threadId);
    if (plan.revision !== request.revision) throw denied('STALE_REVISION', 'The repair changed before Stop.');
    if (!observationMatchesThreadOwner(plan, thread)) throw denied('APPROVAL_REQUIRED', 'The repair belongs to a different current owner.');
    if (plan.stopped) return plan;
    const next = {...plan, stopped: 'CANCELLED' as const, stopDetail: 'The user stopped this repair plan.', revision: plan.revision + 1, updatedAt: now()};
    if (plan.pendingOperationId) {const operation = storedVerificationOperation(this.store, plan.pendingOperationId); if (operation?.status === 'prepared') this.store.put('operation', operation.id, threadId, {...operation, status: 'cancelled', approved: false});}
    this.save(next); return next;
  }
  cancelOwned(planId: string): void {this.running.get(planId)?.abort(denied('CANCELLED_RUN', 'The user stopped this repair plan.'));}
  preparationFailed(candidate: PreparedRepair, error: unknown): void {
    if (candidate.initial || !this.candidates.has(candidate)) return;
    const current = this.load(candidate.plan.planId, candidate.plan.owner.threadId);
    if (digest(current) !== digest(candidate.plan)) return;
    this.store.internal('verification.repair.blocked', current.owner.threadId, () => this.save({...current, stopped: errorStop(error), stopDetail: error instanceof Error ? error.message.slice(0, 500) : 'Repair preparation failed.', revision: current.revision + 1, updatedAt: now()})); this.candidates.delete(candidate);
  }
  recover(): void {
    for (const controller of this.running.values()) controller.abort(denied('CANCELLED_RUN', 'Repair host custody was lost.'));
    const pending = storedRepairPlans(this.store).filter(plan => plan.pendingOperationId || plan.attempts.some(attempt => attempt.outcome === 'RUNNING'));
    if (!pending.length) return;
    this.store.internal('verification.repair.recovered', null, () => {for (const raw of pending) {const plan = verificationRepairPlanSchema.parse(raw), operation = plan.pendingOperationId ? storedVerificationOperation(this.store, plan.pendingOperationId) : null;
      if (operation?.status === 'prepared') this.store.put('operation', operation.id, operation.threadId, {...operation, status: 'cancelled', approved: false});
      let chargedTokens = plan.chargedTokens, lost = false;
      const attempts = plan.attempts.map(attempt => {
        if (attempt.outcome !== 'RUNNING') return attempt;
        lost = true;
        const ownedOperation = storedVerificationOperation(this.store, attempt.operationId), parsed = verificationIntentSchema.safeParse(ownedOperation?.args.intent);
        const intent = parsed.success ? parsed.data : null;
        const observedTokens = ownedOperation?.threadId === plan.owner.threadId && intent?.repair?.planId === plan.planId && intent.repair.attempt === attempt.attempt && intent.repair.scopeDigest === plan.scopeDigest && intent.executionId === attempt.executionId && digest(intent.owner) === digest(attempt.owner) ? this.observedTokens(ownedOperation, intent) : null;
        chargedTokens += Math.max(attempt.reservedTokens, observedTokens ?? 0);
        return {...attempt, outcome: 'UNKNOWN' as const, observedTokens, endedAt: now()};
      });
      this.save({...plan, stopped: lost ? 'BLOCKED' : plan.stopped ?? 'CANCELLED', stopDetail: 'Host recovery cannot inherit or replay the former repair execution.', pendingOperationId: null,
        chargedTokens, attempts, revision: plan.revision + 1, updatedAt: now()});
    }});
  }
}
