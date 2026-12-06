import { createHash } from 'node:crypto';
import { attemptUsageEvidenceV1Schema, attemptUsageInputV1Schema, type AttemptUsageEvidenceV1, type AttemptUsageInputV1 } from '../contracts/token-efficiency.ts';
import type { Store } from '../storage/store.ts';
import { aggregateAttemptUsage, upsertAttemptUsage } from './token-usage-normalization.ts';
import {
  modelRequestObservationV1Schema,
  type ModelRequestObservationV1,
  type ModelRequestOutcomeV1,
  type ModelRequestTimingsV1,
  type ModelRequestUsageV1,
} from '../contracts/model-request.ts';

const MODEL_REQUEST_STAGES = [
  'acquired',
  'runtimeReady',
  'requestSent',
  'firstProviderDelta',
  'firstPublicDelta',
  'settled',
  'teardownConfirmed',
] as const;
export type ModelRequestStage = (typeof MODEL_REQUEST_STAGES)[number];

const STAGE_SET = new Set<string>(MODEL_REQUEST_STAGES);

/**
 * Records one owned model request: a stable request id, the owner/binding it
 * was admitted under and monotonic elapsed timings per stage. `queued` is the
 * epoch-ms admission point; each stage is an elapsed-ms offset from it on the
 * injected monotonic clock (never wall time). Stages that never complete stay
 * null — absent does not mean zero.
 */
export class RequestMetrics {
  private readonly start: number;
  private readonly timings: ModelRequestTimingsV1 = {
    queued: 0,
    acquired: null,
    runtimeReady: null,
    requestSent: null,
    firstProviderDelta: null,
    firstPublicDelta: null,
    settled: null,
    teardownConfirmed: null,
  };
  private done = false;

  constructor(
    private readonly observation: Omit<ModelRequestObservationV1, 'timings' | 'usage' | 'outcome' | 'usageConvention' | 'error'>,
    private readonly now: () => number = () => performance.now(),
    queuedAt: number = Date.now(),
  ) {
    this.start = now();
    this.timings.queued = queuedAt;
  }

  private elapsed(observedAt = this.now()): number {
    return Math.max(0, observedAt - this.start);
  }

  /** Mark a stage at its observed time on this clock; the first write wins. */
  mark(stage: ModelRequestStage, observedAt?: number): number | null {
    if (!STAGE_SET.has(stage)) return null;
    // A buffered transport publishes after teardown is confirmed: the
    // observation is already finished when the response is actually sent, so
    // firstPublicDelta may still be stamped late. It can never be backdated.
    if (this.done) {
      if (stage !== 'firstPublicDelta') return null;
      if (this.timings.firstPublicDelta === null) {
        this.timings.firstPublicDelta = this.elapsed(observedAt);
        if (this.snapshot) this.snapshot = {
          ...this.snapshot,
          timings: { ...this.snapshot.timings, firstPublicDelta: this.timings.firstPublicDelta },
        };
      }
      return this.timings.firstPublicDelta;
    }
    if (this.timings[stage] === null) this.timings[stage] = this.elapsed(observedAt);
    return this.timings[stage];
  }

  /**
   * Complete the observation exactly once. `usage` may be partially reported;
   * `usageConvention` is 'provider-reported' only when the provider supplied a
   * usage record at all — every field inside it may still be null.
   */
  finish(outcome: ModelRequestOutcomeV1, usage: ModelRequestUsageV1 | null, error?: string): ModelRequestObservationV1 {
    if (this.done) return this.snapshot;
    this.done = true;
    // teardownConfirmed is only stamped by an explicit mark after a successful
    // teardown; an absent mark means the teardown was never confirmed.
    const result: ModelRequestObservationV1 = {
      ...this.observation,
      timings: { ...this.timings },
      usage: usage ?? { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, cost: null },
      usageConvention: usage ? 'provider-reported' : 'unreported',
      outcome,
      ...(error ? { error: error.slice(0, 500) } : {}),
    };
    this.snapshot = result;
    return result;
  }

  private snapshot!: ModelRequestObservationV1;

  /** The finished observation, including any late firstPublicDelta stamp. */
  get result(): ModelRequestObservationV1 | null {
    return this.snapshot ?? null;
  }

  get finished(): boolean {
    return this.done;
  }

  get requestId(): string {
    return this.observation.requestId;
  }
}

/** Bounded private diagnostics buffer; publication is a separate decision. */
export class RequestMetricsLog {
  private readonly entries: ModelRequestObservationV1[] = [];
  constructor(private readonly limit = 256) {}
  record(observation: ModelRequestObservationV1): void {
    this.entries.push(observation);
    if (this.entries.length > this.limit) this.entries.splice(0, this.entries.length - this.limit);
  }
  list(): readonly ModelRequestObservationV1[] {
    return this.entries;
  }
}


const ATTEMPT_KIND = 'privateTaskModelAttempt';
const COVERAGE_KIND = 'privateTaskModelAttemptCoverage';
const DEFAULT_TASK_LIMIT = 256;

export function modelAttemptDigest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export type TaskAttemptRecordResult = 'inserted' | 'updated' | 'unchanged' | 'rejected' | 'overflow';

/** Durable private model evidence. The caller must already hold the exact run
 * and account binding. Ordinary snapshots and events do not contain these rows. */
export class TaskAttemptEvidenceLog {
  constructor(private readonly store: Store, private readonly limit = DEFAULT_TASK_LIMIT) {}

  record(taskKey: string, candidate: AttemptUsageInputV1): TaskAttemptRecordResult {
    const parsed = attemptUsageInputV1Schema.safeParse(candidate);
    if (!parsed.success || parsed.data.taskKey !== taskKey) return 'rejected';
    const input = parsed.data;
    const write = (): TaskAttemptRecordResult => {
      const stored = this.store.get(ATTEMPT_KIND, input.attemptId);
      const prior = stored === null ? null : attemptUsageEvidenceV1Schema.safeParse(stored);
      if (prior && !prior.success) return 'rejected';
      const rows = new Map<string, AttemptUsageEvidenceV1>();
      if (prior?.success) rows.set(input.attemptId, prior.data);
      const update = upsertAttemptUsage(rows, input);
      if (update.status === 'unchanged' || update.status === 'rejected') return update.status;
      if (!prior && this.store.all(ATTEMPT_KIND, taskKey).length >= this.limit) {
        this.store.put(COVERAGE_KIND, taskKey, taskKey, true);
        return 'overflow';
      }
      this.store.put(ATTEMPT_KIND, input.attemptId, taskKey, update.ledger.get(input.attemptId)!);
      return update.status;
    };
    let result: TaskAttemptRecordResult = 'rejected';
    this.store.privateDiagnosticTransaction(() => { result = write(); });
    return result;
  }

  report(taskKey: string, currency: string | null = null, pricingVersion: string | null = null) {
    const entries = new Map<string, AttemptUsageEvidenceV1>();
    // Read both attempt rows and the overflow witness on one SQLite cut.
    const stored = this.store.db.prepare('SELECT kind, id, body FROM entities WHERE thread_id = ? AND kind IN (?, ?) ORDER BY rowid')
      .all(taskKey, ATTEMPT_KIND, COVERAGE_KIND) as {kind: string; id: string; body: string}[];
    const retainedLimitReached = stored.some(row => row.kind === COVERAGE_KIND && row.id === taskKey);
    let invalidRows = 0;
    for (const row of stored) {
      if (row.kind !== ATTEMPT_KIND) continue;
      let value: unknown;
      try { value = JSON.parse(row.body); } catch { invalidRows++; continue; }
      const parsed = attemptUsageEvidenceV1Schema.safeParse(value);
      if (!parsed.success || parsed.data.taskKey !== taskKey || parsed.data.attemptId !== row.id || entries.has(parsed.data.attemptId)) {
        invalidRows++;
        continue;
      }
      entries.set(parsed.data.attemptId, parsed.data);
    }
    const totals = aggregateAttemptUsage(entries, currency, pricingVersion);
    let missingLineage = 0;
    for (const receipt of entries.values()) {
      if (receipt.attemptScope === 'physical_attempt' && ['child', 'prediction'].includes(receipt.phase) &&
        (!receipt.parentAttemptId || !entries.has(receipt.parentAttemptId))) missingLineage++;
    }
    const missingCoverage = Number(retainedLimitReached) + invalidRows + missingLineage + Number(entries.size === 0);
    if (missingCoverage) {
      totals.unknownAttemptCoverage += missingCoverage;
      totals.usageIncomplete += missingCoverage;
    }
    // Retention alone cannot prove that every phase and storage write arrived.
    // Compare the private usage ledger against the separate durable broker
    // dispatch census. The census is redacted here to counts only; request IDs
    // and account/model bindings never leave this private report.
    for (const total of Object.values(totals)) {
      if (typeof total !== 'object') continue;
      total.unknownCount += missingCoverage;
      total.completeTotal = null;
    }
    const dispatchRows = this.store.db.prepare('SELECT kind, id, body FROM entities WHERE thread_id = ? AND kind IN (?, ?) ORDER BY rowid')
      .all(taskKey, 'modelRequest', 'compactionModelRequest') as {kind: string; id: string; body: string}[];
    const census = new Map<string, ModelRequestObservationV1>();
    let invalidDispatchRows = 0;
    for (const row of dispatchRows) {
      let body: unknown;
      try { body = JSON.parse(row.body); } catch { invalidDispatchRows++; continue; }
      const wrapped = body && typeof body === 'object' ? (body as {value?: unknown}).value : null;
      const parsed = modelRequestObservationV1Schema.safeParse(wrapped);
      const expectedId = row.kind === 'modelRequest' ? 'modelRequest:' : 'compactionModelRequest:';
      if (!parsed.success || parsed.data.owner.threadId !== taskKey || row.id !== expectedId + parsed.data.requestId || census.has(parsed.data.requestId)) {
        invalidDispatchRows++;
        continue;
      }
      census.set(parsed.data.requestId, parsed.data);
    }
    const attemptRequests = new Set([...entries.values()].map(receipt => receipt.requestId));
    const uncoveredDispatches = [...census.keys()].filter(requestId => !attemptRequests.has(requestId)).length;
    const unobservedAttempts = [...attemptRequests].filter(requestId => !census.has(requestId)).length;
    const unresolvedAttempts = [...entries.values()].filter(receipt => receipt.attemptScope === 'unresolved').length;
    const wholeTaskCoverage = census.size === 0
      ? 'unverified' as const
      : invalidRows === 0 && invalidDispatchRows === 0 && missingLineage === 0 && !retainedLimitReached && uncoveredDispatches === 0 && unobservedAttempts === 0 && unresolvedAttempts === 0
        ? 'complete' as const
        : 'incomplete' as const;
    return {
      retainedLimitReached, invalidRows, missingLineage, wholeTaskCoverage, dispatchObservations: census.size,
      invalidDispatchRows, uncoveredDispatches, unobservedAttempts, unresolvedAttempts, totals,
      attempts: [...entries.values()].map(receipt => ({
        version: receipt.version, attemptDigest: modelAttemptDigest(receipt.attemptId),
        phase: receipt.phase, attemptScope: receipt.attemptScope, dispatch: receipt.dispatch, outcome: receipt.outcome,
        source: receipt.source, normalized: receipt.normalized, cost: receipt.cost, usageComplete: receipt.usageComplete,
      })),
    };
  }
}
