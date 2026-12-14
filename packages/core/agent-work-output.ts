import {randomUUID} from 'node:crypto';
import Ajv from 'ajv';
import {Store} from '../storage/store.ts';
import {HarnessError, type DataRecord, type RunContext} from '../contracts/index.ts';
import {
  AGENT_WORK_LIMITS,
  AGENT_WORK_TERMINAL_STATES,
  agentResultSchemaFor,
  type AgentWorkV1,
} from '../contracts/agent-work.ts';
import {
  ARTIFACT_KIND,
  BUDGET_ID,
  BUDGET_KIND,
  OUTPUT_PROVENANCE,
  VERIFICATION_PROVENANCE,
  WORK_KIND,
  outId,
  serializeArtifactValue,
  storedAgentData,
  storedAgentThread,
  truncateUtf8ScalarSafe,
  type BudgetLedger,
  type ChildSettlement,
  type WorkArtifact,
} from './agent-work-state.ts';

interface OutputLiveWork {
  child: {
    send(input: {inputId: string; kind: string; text: string; owner: RunContext}): Promise<unknown>;
  };
  runId: string;
}

export interface AgentWorkOutputDependencies {
  store: Store;
  stored: (workId: string) => AgentWorkV1 | null;
  live: (workId: string) => OutputLiveWork | undefined;
  ledger: () => BudgetLedger;
  settleReservation: (work: AgentWorkV1, ledger: BudgetLedger, state: ChildSettlement) => void;
  releaseLive: (workId: string, cancel: boolean) => void;
  finish: (workId: string, state: 'FAILED' | 'CANCELLED' | 'INTERRUPTED', extra: Partial<AgentWorkV1>) => void;
  validReceipt: (receipt: unknown, input: {inputId: string; kind: string; text: string; owner: RunContext}) => boolean;
  evidenceVerifier?: (input: {work: AgentWorkV1; requirementIds: string[]; record: DataRecord; ref: {id: string; revision: number}}) => Promise<{accepted: boolean; reason?: string}> | {accepted: boolean; reason?: string};
}

const ajv = new Ajv({allErrors: true, strict: false, validateFormats: false});

/** Result intake and host evidence verification for agent work. The boundary
 * owns output schema custody, repair intake, artifact retention and the final
 * VERIFIED transition; the coordinator retains adapter/session ownership. */
export class AgentWorkOutputBoundary {
  constructor(private readonly deps: AgentWorkOutputDependencies) {}

  private artifact(workId: string, kind: WorkArtifact['kind'], value: unknown): WorkArtifact {
    const record: WorkArtifact = {id: `${kind}:${workId}:${randomUUID()}`, workId, kind,
      value: truncateUtf8ScalarSafe(serializeArtifactValue(value), AGENT_WORK_LIMITS.rawOutputBytes),
      createdAt: new Date().toISOString()};
    this.deps.store.internal('agentWork.artifact', this.deps.stored(workId)?.parentOwner.threadId ?? null,
      () => this.deps.store.put(ARTIFACT_KIND, record.id, null, record));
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
    const work = this.deps.stored(workId);
    if (!work) throw new HarnessError('INVALID_AGENT_WORK', `Unknown work ${workId}`);
    if (AGENT_WORK_TERMINAL_STATES.has(work.state)) { this.artifact(workId, 'late-output', raw); return work; }
    const live = this.deps.live(workId);
    if (!live || supplied.threadId !== work.childOwner.threadId || supplied.runId !== live.runId || supplied.epoch !== work.childOwner.epoch)
      throw new HarnessError('CANCELLED_RUN', 'Result does not match the live child run');
    const verdict = this.validateOutput(work, raw);
    if (!verdict.valid) {
      if (work.repairAttempts === 0) {
        const repairing: AgentWorkV1 = {...work, repairAttempts: 1, updatedAt: new Date().toISOString(), revision: work.revision + 1};
        this.deps.store.internal('agentWork.repair', work.parentOwner.threadId, () => this.deps.store.put(WORK_KIND, workId, work.parentOwner.threadId, repairing));
        this.artifact(workId, 'raw-output', raw);
        const repairInput = {inputId: `repair:${workId}`, kind: 'REPAIR', text: `Your result was rejected by the declared output contract: ${verdict.issues}. Submit once more against the same schema.`, owner: {threadId: work.childOwner.threadId, runId: live.runId, epoch: work.childOwner.epoch}};
        const receipt = await live.child.send(repairInput);
        if (!this.deps.validReceipt(receipt, repairInput)) throw new HarnessError('NATIVE_INPUT_ACK_INVALID', 'The adapter did not return the exact repair-input receipt');
        return this.deps.stored(workId)!;
      }
      this.artifact(workId, 'raw-output', raw);
      this.deps.releaseLive(workId, true);
      this.deps.finish(workId, 'FAILED', {failureReason: 'OUTPUT_SCHEMA_INVALID'});
      return this.deps.stored(workId)!;
    }
    const now = new Date().toISOString();
    const outputRef = {id: outId(workId), revision: 1};
    this.deps.releaseLive(workId, false);
    this.deps.store.internal('agentWork.completed', work.parentOwner.threadId, () => {
      this.deps.store.put('data', outputRef.id, work.parentOwner.threadId, {id: outputRef.id, threadId: work.parentOwner.threadId, revision: 1, value: verdict.parsed, provenance: OUTPUT_PROVENANCE, createdAt: now});
      const next: AgentWorkV1 = {...work, state: 'COMPLETED_REPORTED', outputRef, updatedAt: now, revision: work.revision + 1};
      this.deps.store.put(WORK_KIND, workId, work.parentOwner.threadId, next);
      const ledger = this.deps.ledger();
      this.deps.settleReservation(work, ledger, 'COMPLETED_REPORTED');
      ledger.completed += 1;
      this.deps.store.put(BUDGET_KIND, BUDGET_ID, null, ledger);
      const thread = storedAgentThread(this.deps.store, work.childOwner.threadId);
      if (thread) this.deps.store.put('thread', thread.id, thread.id, {...thread, status: 'completed'});
    });
    return this.deps.stored(workId)!;
  }

  /** Host re-check of reported evidence; reported output can never set VERIFIED. */
  async verify(ctx: RunContext, workId: string): Promise<AgentWorkV1> {
    const work = this.deps.stored(workId);
    if (!work || work.parentOwner.threadId !== ctx.threadId) throw new HarnessError('INVALID_AGENT_WORK', `Unknown work ${workId}`);
    if (work.state === 'VERIFIED') return work;
    if (work.state !== 'COMPLETED_REPORTED') throw new HarnessError('INVALID_AGENT_WORK', `Work ${workId} is ${work.state}, not COMPLETED_REPORTED`);
    const record = storedAgentData(this.deps.store, work.outputRef!.id);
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
      const evidence = storedAgentData(this.deps.store, ref.id);
      if (!evidence || evidence.threadId !== work.parentOwner.threadId || evidence.revision !== ref.revision)
        throw new HarnessError('INVALID_AGENT_EVIDENCE', `Evidence ${ref.id}@${ref.revision} does not resolve inside the parent task`);
      const verdict = await this.evidenceVerdict(work, requirementIds, evidence, ref);
      if (!verdict.accepted)
        throw new HarnessError('INVALID_AGENT_EVIDENCE', `Evidence ${ref.id}@${ref.revision} rejected: ${verdict.reason}`);
    }
    const next: AgentWorkV1 = {...work, state: 'VERIFIED', updatedAt: new Date().toISOString(), revision: work.revision + 1};
    this.deps.store.internal('agentWork.verified', work.parentOwner.threadId, () => this.deps.store.put(WORK_KIND, workId, work.parentOwner.threadId, next));
    return next;
  }

  /** Default evidence verdict using M06-style data contracts: trusted host
   * verification provenance, a passing check outcome when declared, and a
   * requirement binding inside the reported requirementIds. */
  private async evidenceVerdict(work: AgentWorkV1, requirementIds: string[], record: DataRecord, ref: {id: string; revision: number}): Promise<{accepted: boolean; reason?: string}> {
    if (this.deps.evidenceVerifier) return this.deps.evidenceVerifier({work, requirementIds, record, ref});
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
}
