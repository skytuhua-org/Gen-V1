import type {Store} from '../storage/store.ts';
import type {RunContext, Thread} from '../contracts/index.ts';
import {attemptUsageInputV1Schema, type AttemptUsageInputV1} from '../contracts/token-efficiency.ts';
import {TaskAttemptEvidenceLog, modelAttemptDigest} from '../runtime/request-metrics.ts';
import type {AgentWorkV1} from '../contracts/agent-work.ts';
import {modelProvider} from './accounts.ts';
import {
  BUDGET_ID,
  BUDGET_KIND,
  CHILD_ATTEMPT_LIMIT,
  CHILD_USAGE_KIND,
  childUsageId,
  storedAgentBudgetLedger,
  storedChildUsageEpoch,
  type BudgetLedger,
  type ChildSettlement,
  type ChildUsageEpoch,
} from './agent-work-state.ts';

/** The trusted host factory supplies an independent final census of this run's
 * attempted dispatches. A result, ACK, SDK aggregate or teardown cannot seal it. */
export interface AgentWorkChildUsageSink {
  record(receipt: AttemptUsageInputV1): boolean;
  seal(owner: RunContext, attemptIds: readonly string[]): boolean;
}

/** Child usage custody and charge reconciliation. The coordinator owns work
 * lifecycle; this boundary owns attempt evidence interpretation and the exact
 * conservative budget debit derived from it. Observer failures must never
 * alter dispatch, output, or cleanup. */
export class AgentWorkUsageAccounting {
  constructor(
    private readonly store: Store,
    private readonly attemptEvidence: TaskAttemptEvidenceLog,
    private readonly hooks: {
      observedUsage?: (work: AgentWorkV1) => {tokens: number | null; ms: number | null} | null;
      captureAttemptUsage?: boolean;
    },
  ) {}

  epoch(workId: string, epoch: number): ChildUsageEpoch | null {
    return storedChildUsageEpoch(this.store, workId, epoch);
  }

  private put(workId: string, usage: ChildUsageEpoch): void {
    this.store.put(CHILD_USAGE_KIND, childUsageId(workId, usage.childOwner.epoch), usage.parentOwner.threadId, usage);
  }

  rebind(workId: string, epoch: number, childOwner: ChildUsageEpoch['childOwner']): void {
    const usage = this.epoch(workId, epoch);
    if (usage) this.put(workId, {...usage, childOwner});
  }

  reserve(work: AgentWorkV1, parent: RunContext, thread: Thread | null): void {
    if (!this.hooks.captureAttemptUsage) return;
    this.put(work.workId, {
      parentOwner: {threadId: parent.threadId, runId: parent.runId, epoch: parent.epoch}, childOwner: work.childOwner,
      modelId: thread?.modelId ?? null, accountId: thread?.accountId ?? null, requestedTokens: work.budget.tokens,
      chargedTokens: 0, knownTokens: null, actualTokens: null, budgetFloor: 0, settlement: null,
      teardownConfirmed: false, attemptDigests: [], census: null, overflow: false,
    });
  }

  private amounts(usage: ChildUsageEpoch): {knownTokens: number | null; actualTokens: number | null; budgetFloor: number} {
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

  private reconcileCharge(usage: ChildUsageEpoch, ledger: BudgetLedger): void {
    const cap = usage.requestedTokens ?? 0;
    try {
      const amounts = this.amounts(usage);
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

  settleReservation(work: AgentWorkV1, ledger: BudgetLedger, settlement: ChildSettlement): void {
    ledger.reservedTokens -= work.budget.tokens ?? 0;
    ledger.reservedMs -= work.budget.ms ?? 0;
    ledger.spentMs += work.budget.ms ?? 0;
    const usage = this.epoch(work.workId, work.childOwner.epoch);
    if (!usage) {
      // Records created before this sidecar retain their original conservative
      // charge; a host-observed QA/native total can only raise that floor.
      const observed = this.hooks.observedUsage?.(work);
      ledger.spentTokens += Math.max(work.budget.tokens ?? 0, observed?.tokens ?? 0);
      return;
    }
    usage.settlement = settlement;
    this.reconcileCharge(usage, ledger);
    this.put(work.workId, usage);
  }

  update(workId: string, epoch: number, owner: RunContext, update: (usage: ChildUsageEpoch) => boolean): boolean {
    let accepted = false;
    try {
      this.store.privateDiagnosticTransaction(() => {
        const usage = this.epoch(workId, epoch);
        if (!usage || usage.childOwner.threadId !== owner.threadId || usage.childOwner.runId !== owner.runId || usage.childOwner.epoch !== owner.epoch || !owner.runId) return;
        if (!update(usage)) return;
        const ledger = storedAgentBudgetLedger(this.store);
        const priorCharge = usage.chargedTokens;
        this.reconcileCharge(usage, ledger);
        if (usage.chargedTokens !== priorCharge) this.store.put(BUDGET_KIND, BUDGET_ID, null, ledger);
        this.put(workId, usage);
        accepted = true;
      });
    } catch { return false; /* An observer cannot alter dispatch, output or cleanup. */ }
    return accepted;
  }

  sink(workId: string, epoch: number): AgentWorkChildUsageSink {
    return {
      record: candidate => {
        const parsed = attemptUsageInputV1Schema.safeParse(candidate);
        if (!parsed.success) return false;
        const receipt = parsed.data;
        return this.update(workId, epoch, receipt.owner, usage => {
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
        return this.update(workId, epoch, owner, usage => {
          if (usage.census && (usage.census.length !== census.length || usage.census.some((id, index) => id !== census[index]))) return false;
          usage.census = census;
          return true;
        });
      },
    };
  }
}
