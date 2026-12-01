export interface OptionalInferenceSource {
  readonly phase: 'extraction' | 'consolidation' | 'learning' | 'prediction';
  readonly ownerDigest: string;
  readonly sourceDigest: string;
  readonly sourceRevision: number;
  readonly hasNewEvidence: boolean;
}

interface OptionalInferencePolicy {
  readonly enabled: boolean;
  readonly settled: boolean;
  readonly foregroundPending: boolean;
  readonly ownerDigest: string;
  readonly sourceDigest: string;
  readonly sourceRevision: number;
  readonly processedSourceDigest: string | null;
  /** Read from current host approval. A token reservation is not reported usage. */
  readonly budget: {
    readonly remainingCalls: number;
    readonly remainingTokens: number | null;
    readonly reservedTokens: number | null;
  } | null;
}

export type ReadOptionalInferencePolicy = (source: OptionalInferenceSource) => OptionalInferencePolicy | null;

/** Pin opt-in to the instance. A withdrawn reader cannot restore legacy dispatch. */
export function bindOptionalInferencePolicy(getReader: () => ReadOptionalInferencePolicy | undefined) {
  const reader = getReader();
  if (!reader) return undefined;
  const isCurrent = () => getReader() === reader;
  const read: ReadOptionalInferencePolicy = source => {
    if (!isCurrent()) return null;
    const policy = reader(source);
    return isCurrent() ? policy : null;
  };
  return { read, isCurrent };
}

type SkipReason = 'CANCELLED' | 'DISABLED' | 'POLICY_UNAVAILABLE' | 'STALE_SOURCE' | 'STALE_PROVIDER' | 'UNSETTLED_SOURCE'
  | 'FOREGROUND_PENDING' | 'NO_NEW_EVIDENCE' | 'BUDGET_UNKNOWN' | 'BUDGET_EXHAUSTED';

export interface OptionalInferenceSkip {
  phase: OptionalInferenceSource['phase'];
  reason: SkipReason;
  dispatched: false;
}

const isCount = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** An eligibility check only. The existing scheduler still owns reservation and dispatch. */
export function optionalInferenceSkip(
  source: OptionalInferenceSource,
  readPolicy: ReadOptionalInferencePolicy,
  signal?: AbortSignal,
): OptionalInferenceSkip | undefined {
  const skip = (reason: SkipReason): OptionalInferenceSkip => ({ phase: source.phase, reason, dispatched: false });
  if (signal?.aborted) return skip('CANCELLED');
  let policy: OptionalInferencePolicy | null;
  try { policy = readPolicy(Object.freeze({ ...source })); }
  catch { return skip('POLICY_UNAVAILABLE'); }
  if (signal?.aborted) return skip('CANCELLED');
  if (!policy) return skip('POLICY_UNAVAILABLE');
  if (policy.enabled !== true) return skip('DISABLED');
  if (policy.ownerDigest !== source.ownerDigest || policy.sourceDigest !== source.sourceDigest ||
      policy.sourceRevision !== source.sourceRevision) return skip('STALE_SOURCE');
  if (policy.settled !== true) return skip('UNSETTLED_SOURCE');
  if (policy.foregroundPending !== false) return skip('FOREGROUND_PENDING');
  if (!source.hasNewEvidence || policy.processedSourceDigest === source.sourceDigest) return skip('NO_NEW_EVIDENCE');

  const budget = policy.budget;
  if (!budget || !isCount(budget.remainingCalls)) return skip('BUDGET_UNKNOWN');
  if (budget.remainingCalls === 0) return skip('BUDGET_EXHAUSTED');
  if (!isCount(budget.remainingTokens) || !isCount(budget.reservedTokens) || budget.reservedTokens === 0) {
    return skip('BUDGET_UNKNOWN');
  }
  if (budget.reservedTokens > budget.remainingTokens) return skip('BUDGET_EXHAUSTED');
}
