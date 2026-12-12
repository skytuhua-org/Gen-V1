import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Sha256Hex } from '../contracts/hashing.ts';
import type { RunContext } from '../contracts/index.ts';
import type { CompactionBindingV1, CompactionCandidateV1, CompactionMetadataV1 } from '../contracts/request-context.ts';

const sameBinding = (a: CompactionBindingV1, b: CompactionBindingV1) =>
  a.generation === b.generation && a.modelId === b.modelId && a.accountId === b.accountId &&
  a.workspaceId === b.workspaceId && a.instructionDigest === b.instructionDigest &&
  a.toolRegistryDigest === b.toolRegistryDigest && a.sourceCut === b.sourceCut;
const exactBytes = (value: number) => Number.isSafeInteger(value) && value >= 0;

/** No native call or transcript mutation; previews preserve references, not grants. */
export function previewCompaction(input: {
  binding: CompactionBindingV1; unresolvedRefs: readonly string[];
  toolPairs: readonly { call: string; result: string }[];
}): CompactionCandidateV1 {
  return Object.freeze({ binding: Object.freeze({ ...input.binding }), retained: Object.freeze([...input.unresolvedRefs]),
    toolPairs: Object.freeze(input.toolPairs.map(pair => Object.freeze({ ...pair }))), status: 'READY' });
}

/** Eligibility does not indicate application. Only a verified native CAS may apply it. */
export function evaluateCompactionCandidate(input: {
  candidate: CompactionCandidateV1; expected: CompactionBindingV1; current: CompactionBindingV1;
  cancelled: boolean; retainedTailBytes: number; maxRetainedTailBytes: number; nativeCasAvailable: boolean;
}): { status: 'ELIGIBLE' | 'DISCARDED' | 'UNSUPPORTED_COMPACTION' } {
  if (input.cancelled || input.candidate.status !== 'READY' ||
    !sameBinding(input.candidate.binding, input.expected) || !sameBinding(input.expected, input.current) ||
    !exactBytes(input.retainedTailBytes) || !exactBytes(input.maxRetainedTailBytes) ||
    input.retainedTailBytes > input.maxRetainedTailBytes) return { status: 'DISCARDED' };
  return { status: input.nativeCasAvailable ? 'ELIGIBLE' : 'UNSUPPORTED_COMPACTION' };
}

const compactionApproaches = ['DETERMINISTIC_MASK', 'NATIVE_SUMMARY', 'HYBRID'] as const;
type CompactionApproach = typeof compactionApproaches[number];
type MoneyBasis = { readonly kind: 'MONEY_MICROS'; readonly currency: string; readonly pricingDigest: string };
type CompactionCostBasis = MoneyBasis | { readonly kind: 'LOGICAL_TOKENS'; readonly modelRevision: string;
  readonly tokenizerDigest: string; readonly framingDigest: string };

interface CompactionCostCut {
  readonly binding: CompactionBindingV1;
  readonly owner: Readonly<RunContext>;
  readonly requestId: string;
  readonly grantDigest: string;
  readonly configurationDigest: string;
}

interface CompactionCostBound {
  readonly cut: CompactionCostCut;
  readonly basis: CompactionCostBasis;
  readonly inferenceHorizon: number;
}

interface CompactionCostOffer extends CompactionCostBound {
  /** Host proof that this exact projected arm preserves the complete protected source. */
  readonly protectedProjectionRef: string | null;
  /** Applies to each inference through the stated lower-bound horizon. */
  readonly perInferenceUpperBound: number | null;
  /** Complete incremental bounds over the comparison horizon, including failed attempts. */
  readonly summaryCostUpperBound: number | null;
  /** Additional cache loss beyond the per-inference bounds. Logical-token comparisons count additional logical work.
   * Monetary comparisons include cache-pricing effects. */
  readonly cacheLossUpperBound: number | null;
  readonly rereadAndRetryUpperBound: number | null;
  readonly paidSummary: { readonly basis: MoneyBasis; readonly costUpperBoundMicros: number } | null;
  readonly summaryApproval: {
    readonly cut: CompactionCostCut;
    readonly protectedProjectionRef: string;
    readonly approvalRef: string;
    readonly basis: MoneyBasis;
    readonly approvedMicros: number;
    readonly reservedMicros: number;
  } | null;
}

/** Current host authority, foreground work proof and calibrated full-cost bounds for one protected cut. */
export interface CompactionCostDecisionInput {
  readonly candidate: CompactionCandidateV1;
  readonly current: CompactionCostCut | null;
  readonly nextInference: { readonly cut: CompactionCostCut; readonly phase: 'foreground';
    readonly remainingInferencesLowerBound: number | null } | null;
  readonly keep: (CompactionCostBound & { readonly perInferenceLowerBound: number | null }) | null;
  readonly alternatives: Readonly<Record<CompactionApproach, CompactionCostOffer | null>>;
  readonly cancelled: boolean;
  readonly retainedTailBytes: number;
  readonly maxRetainedTailBytes: number;
  readonly nativeCasAvailable: boolean;
}

type CompactionCostVerdict = { readonly status: 'QUALIFIED'; readonly minimumSavings: number }
  | { readonly status: 'HOLD_NATIVE_COMPACTION' | 'NO_POSITIVE_NET' };
const knownCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const evidenceRef = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const digest = (value: unknown) => Sha256Hex.safeParse(value).success;

function validCostBasis(basis: CompactionCostBasis | null | undefined): basis is CompactionCostBasis {
  if (basis?.kind === 'LOGICAL_TOKENS') {
    return evidenceRef(basis.modelRevision) && digest(basis.tokenizerDigest) && digest(basis.framingDigest);
  }
  return basis?.kind === 'MONEY_MICROS' && /^[A-Z]{3}$/.test(basis.currency) && digest(basis.pricingDigest);
}

function approvedSummary(offer: CompactionCostOffer, summaryCost: number): boolean {
  const { paidSummary, summaryApproval } = offer;
  if (!summaryApproval || paidSummary?.basis?.kind !== 'MONEY_MICROS') return false;
  return validCostBasis(paidSummary.basis) && isDeepStrictEqual(paidSummary.basis, summaryApproval.basis) &&
    isDeepStrictEqual(offer.cut, summaryApproval.cut) && offer.protectedProjectionRef === summaryApproval.protectedProjectionRef &&
    evidenceRef(summaryApproval.approvalRef) && knownCount(paidSummary.costUpperBoundMicros) &&
    knownCount(summaryApproval.approvedMicros) && knownCount(summaryApproval.reservedMicros) &&
    paidSummary.costUpperBoundMicros <= summaryApproval.reservedMicros && summaryApproval.reservedMicros <= summaryApproval.approvedMicros &&
    (offer.basis.kind !== 'MONEY_MICROS' || (isDeepStrictEqual(offer.basis, paidSummary.basis) && paidSummary.costUpperBoundMicros <= summaryCost));
}

/** Advisory comparison. Applying any approach still requires its own admission at the current source boundary. */
export function evaluateCompactionCosts(input: CompactionCostDecisionInput): {
  readonly recommendation: 'KEEP' | CompactionApproach;
  readonly alternatives: Readonly<Record<CompactionApproach, CompactionCostVerdict>>;
  readonly basis: CompactionCostBasis | null;
} {
  const held = { status: 'HOLD_NATIVE_COMPACTION' } as const;
  const alternatives: Record<CompactionApproach, CompactionCostVerdict> = {
    DETERMINISTIC_MASK: held, NATIVE_SUMMARY: held, HYBRID: held,
  };
  const { current, nextInference, keep } = input;
  if (!current || !nextInference || !keep || nextInference.phase !== 'foreground' ||
      !knownCount(nextInference.remainingInferencesLowerBound) || nextInference.remainingInferencesLowerBound === 0 ||
      keep.inferenceHorizon !== nextInference.remainingInferencesLowerBound ||
      !knownCount(keep.perInferenceLowerBound) || !validCostBasis(keep.basis) ||
      !isDeepStrictEqual(nextInference.cut, current) || !isDeepStrictEqual(keep.cut, current) ||
      !evidenceRef(current.requestId) || !evidenceRef(current.owner.threadId) ||
      !evidenceRef(current.owner.runId) || !knownCount(current.owner.epoch) ||
      !knownCount(current.binding.generation) || !evidenceRef(current.binding.modelId) || !evidenceRef(current.binding.workspaceId) ||
      ![current.grantDigest, current.configurationDigest, current.binding.sourceCut,
        current.binding.instructionDigest, current.binding.toolRegistryDigest].every(digest)) {
    return { recommendation: 'KEEP', alternatives, basis: null };
  }

  const eligibility = evaluateCompactionCandidate({ ...input, expected: nextInference.cut.binding, current: current.binding,
    nativeCasAvailable: input.nativeCasAvailable === true });
  if (eligibility.status !== 'ELIGIBLE') return { recommendation: 'KEEP', alternatives, basis: null };
  let recommendation: 'KEEP' | CompactionApproach = 'KEEP';
  let bestNet = 0n;
  for (const approach of compactionApproaches) {
    const offer = input.alternatives[approach];
    if (!offer || offer.inferenceHorizon !== keep.inferenceHorizon ||
        !isDeepStrictEqual(offer.cut, current) || !isDeepStrictEqual(offer.basis, keep.basis) ||
        !evidenceRef(offer.protectedProjectionRef)) continue;
    const { perInferenceUpperBound, summaryCostUpperBound, cacheLossUpperBound, rereadAndRetryUpperBound } = offer;
    if (!knownCount(perInferenceUpperBound) || !knownCount(summaryCostUpperBound) ||
        !knownCount(cacheLossUpperBound) || !knownCount(rereadAndRetryUpperBound)) continue;
    if (approach === 'DETERMINISTIC_MASK') {
      if (summaryCostUpperBound !== 0 || offer.paidSummary !== null) continue;
    } else if (!approvedSummary(offer, summaryCostUpperBound)) continue;

    const savingsPerInference = BigInt(keep.perInferenceLowerBound) - BigInt(perInferenceUpperBound);
    const net = savingsPerInference * BigInt(nextInference.remainingInferencesLowerBound)
      - BigInt(summaryCostUpperBound) - BigInt(cacheLossUpperBound) - BigInt(rereadAndRetryUpperBound);
    if (net <= 0n) {
      alternatives[approach] = { status: 'NO_POSITIVE_NET' };
    } else {
      const minimumSavings = net > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(net);
      alternatives[approach] = { status: 'QUALIFIED', minimumSavings };
      if (net > bestNet) {
        bestNet = net;
        recommendation = approach;
      }
    }
  }
  return { recommendation, alternatives, basis: keep.basis };
}

const bindingKey = (binding: CompactionBindingV1) => JSON.stringify([binding.generation, binding.modelId, binding.accountId,
  binding.workspaceId, binding.instructionDigest, binding.toolRegistryDigest, binding.sourceCut]);
const validInterval = (interval: { firstSeq: number; lastSeq: number } | null | undefined): interval is { firstSeq: number; lastSeq: number } | null => {
  if (interval == null) return true;
  if (!Number.isSafeInteger(interval.firstSeq) || !Number.isSafeInteger(interval.lastSeq) || interval.firstSeq < 0 || interval.lastSeq < 0 || interval.firstSeq > interval.lastSeq)
    throw new RangeError('Compaction source interval must be nonnegative integers with firstSeq <= lastSeq');
  return true;
};
const terminal = (status: CompactionCandidateV1['status']) => status === 'DISCARDED' || status === 'APPLIED' || status === 'FAILED';

/** Host candidate registry: one identity per exact binding, minted once and retained across retries. */
export function createCompactionCandidateRegistry(options: { mintId?: () => string } = {}) {
  const mint = options.mintId ?? randomUUID;
  const byId = new Map<string, { metadata: CompactionMetadataV1; candidate: CompactionCandidateV1 }>();
  const activeByBinding = new Map<string, string>();
  const entryFor = (candidateId: string) => {
    const entry = byId.get(candidateId);
    if (!entry) throw new Error('Unknown compaction candidate');
    return entry;
  };
  const transition = (candidateId: string, status: CompactionCandidateV1['status']) => {
    const entry = entryFor(candidateId);
    if (terminal(entry.candidate.status)) throw new Error('Compaction candidate is already terminal');
    entry.candidate = Object.freeze({ ...entry.candidate, status });
    if (terminal(status)) activeByBinding.delete(bindingKey(entry.metadata.binding));
  };
  return {
    prepare(input: { binding: CompactionBindingV1; unresolvedRefs: readonly string[];
      toolPairs: readonly { call: string; result: string }[]; sourceInterval?: { firstSeq: number; lastSeq: number } | null;
    }): { metadata: CompactionMetadataV1; candidate: CompactionCandidateV1 } {
      if (!Number.isSafeInteger(input.binding.generation) || input.binding.generation < 0 || !input.binding.modelId || !input.binding.workspaceId ||
        !input.binding.instructionDigest || !input.binding.toolRegistryDigest || !input.binding.sourceCut)
        throw new Error('Invalid compaction binding identity');
      const interval = input.sourceInterval ?? null;
      validInterval(interval);
      const key = bindingKey(input.binding);
      const active = activeByBinding.get(key);
      if (active !== undefined) return entryFor(active);
      const candidateId = mint();
      if (!candidateId || byId.has(candidateId)) throw new Error('Compaction candidate identity must be unique');
      const preview = previewCompaction({ binding: input.binding, unresolvedRefs: input.unresolvedRefs, toolPairs: input.toolPairs });
      const candidate = Object.freeze({ ...preview, status: 'PREPARING' as const });
      const metadata: CompactionMetadataV1 = Object.freeze({ version: 1 as const, candidateId, binding: Object.freeze({ ...input.binding }),
        summaryRef: null, sourceInterval: interval ? Object.freeze({ ...interval }) : null, usageObservationRef: null });
      const entry = { metadata, candidate };
      byId.set(candidateId, entry);
      activeByBinding.set(key, candidateId);
      return entry;
    },
    markReady(candidateId: string) { transition(candidateId, 'READY'); },
    markDiscarded(candidateId: string) { transition(candidateId, 'DISCARDED'); },
    markFailed(candidateId: string) { transition(candidateId, 'FAILED'); },
    markApplied(candidateId: string) { transition(candidateId, 'APPLIED'); },
    get(candidateId: string) { return byId.get(candidateId); },
  };
}

/** Host apply gate. A stale, cancelled or oversized binding never reaches the native apply operation.
 * Without a native adapter this reports UNSUPPORTED_COMPACTION; it never emulates a native reset. */
export async function applyCompactionCandidate(input: {
  candidate: CompactionCandidateV1; expected: CompactionBindingV1; current: CompactionBindingV1;
  cancelled: boolean; retainedTailBytes: number; maxRetainedTailBytes: number;
  nativeApply?: (candidate: CompactionCandidateV1) => Promise<{ generation: number; usageObservationRef: string }>;
}): Promise<{ status: 'APPLIED'; generation: number; usageObservationRef: string } | { status: 'DISCARDED' | 'UNSUPPORTED_COMPACTION' | 'FAILED' }> {
  const eligibility = evaluateCompactionCandidate({ candidate: input.candidate, expected: input.expected, current: input.current,
    cancelled: input.cancelled, retainedTailBytes: input.retainedTailBytes, maxRetainedTailBytes: input.maxRetainedTailBytes,
    nativeCasAvailable: input.nativeApply !== undefined });
  if (eligibility.status !== 'ELIGIBLE') return { status: eligibility.status };
  try {
    const applied = await input.nativeApply!(input.candidate);
    if (!Number.isSafeInteger(applied.generation) || applied.generation <= input.current.generation || !applied.usageObservationRef)
      return { status: 'FAILED' };
    return { status: 'APPLIED', generation: applied.generation, usageObservationRef: applied.usageObservationRef };
  } catch { return { status: 'FAILED' }; }
}

/** Experimental precompute coordinator: one background summary from a fixed prefix, OFF unless the host
 * enables it. Summarization is injected; this module never calls a model or mutates active context. */
export function createPrecomputeExperiment(options: {
  enabled: () => boolean; maxRetainedTailBytes: number;
  summarize: (input: { binding: CompactionBindingV1; prefixDigest: string; sourceText?: string }) => Promise<{ summaryRef: string; costBytes: number }>;
}) {
  let slot: { binding: CompactionBindingV1; prefixDigest: string; token: number; summaryRef: string | null } | null = null;
  // Cancellation invalidates a candidate; it cannot stop the injected call or
  // release its concurrency slot before that call has actually settled.
  let inFlight = false;
  let tokens = 0;
  const accounting = { attempts: 0, failed: 0, discarded: 0, costBytes: 0 };
  const discard = () => { if (slot) { slot = null; accounting.discarded++; } };
  return {
    prepare(input: { binding: CompactionBindingV1; prefixDigest: string; sourceText?: string }): { status: 'STARTED' | 'ALREADY_RUNNING' | 'DISABLED' } {
      if (!options.enabled()) { discard(); return { status: 'DISABLED' }; }
      if (!input.prefixDigest || !Number.isSafeInteger(input.binding.generation) || input.binding.generation < 0) throw new Error('Invalid precompute prefix or binding');
      if (inFlight) return { status: 'ALREADY_RUNNING' };
      if (slot) {
        if (sameBinding(slot.binding, input.binding) && slot.prefixDigest === input.prefixDigest) return { status: 'ALREADY_RUNNING' };
        discard();
      }
      const token = ++tokens;
      slot = { binding: { ...input.binding }, prefixDigest: input.prefixDigest, token, summaryRef: null };
      inFlight = true;
      accounting.attempts++;
      const failed = (cause: unknown) => {
        inFlight = false;
        const cost = (cause as { costBytes?: unknown } | null)?.costBytes;
        if (typeof cost === 'number' && Number.isSafeInteger(cost) && cost >= 0) accounting.costBytes += cost;
        accounting.failed++;
        if (slot?.token === token) slot = null;
      };
      try {
        void options.summarize({ binding: { ...input.binding }, prefixDigest: input.prefixDigest, ...(input.sourceText !== undefined ? { sourceText: input.sourceText } : {}) }).then(result => {
          inFlight = false;
          if (typeof result.costBytes === 'number' && Number.isSafeInteger(result.costBytes) && result.costBytes >= 0) accounting.costBytes += result.costBytes;
          if (slot?.token !== token) return;
          if (!options.enabled()) { discard(); return; }
          if (result.summaryRef) slot.summaryRef = result.summaryRef; else discard();
        }, failed);
      } catch (cause) { failed(cause); }
      return { status: 'STARTED' };
    },
    use(input: { current: CompactionBindingV1; prefixDigest: string; retainedTailBytes: number }): { status: 'READY'; summaryRef: string } | { status: 'DISCARDED' | 'NOT_READY' } {
      if (!slot) return { status: 'NOT_READY' };
      if (!options.enabled()) { discard(); return { status: 'DISCARDED' }; }
      if (slot.summaryRef === null) return { status: 'NOT_READY' };
      if (!sameBinding(slot.binding, input.current) || slot.prefixDigest !== input.prefixDigest ||
        !exactBytes(input.retainedTailBytes) || !exactBytes(options.maxRetainedTailBytes) || input.retainedTailBytes > options.maxRetainedTailBytes) {
        discard();
        return { status: 'DISCARDED' };
      }
      return { status: 'READY', summaryRef: slot.summaryRef };
    },
    cancel() { tokens++; discard(); },
    accounting() { return { ...accounting }; },
  };
}

export interface AutomaticCompactionLineageV1 {
  readonly measuredContextTokens: number;
}

/** Cost-driven automatic trigger decision. Pure: the host supplies the latest
 * measured native context occupancy and the lineage of its last automatic
 * attempt. A retry is allowed only once the context has either shrunk enough
 * to prove the last compaction worked, or grown enough beyond the failed
 * basis that summarization amortizes again. */
export function evaluateAutomaticCompactionTrigger(input: {
  readonly contextTokens: number | null;
  readonly thresholdTokens: number;
  readonly lineage: AutomaticCompactionLineageV1 | null;
}): { readonly trigger: true } | { readonly trigger: false; readonly reason: 'BELOW_THRESHOLD' | 'NO_MEASUREMENT' | 'NO_PROGRESS' | 'INVALID_INPUT' } {
  const { contextTokens, thresholdTokens, lineage } = input;
  if (!Number.isSafeInteger(thresholdTokens) || thresholdTokens < 1) return { trigger: false, reason: 'INVALID_INPUT' };
  if (typeof contextTokens !== 'number' || !Number.isSafeInteger(contextTokens) || contextTokens < 0) return { trigger: false, reason: 'NO_MEASUREMENT' };
  if (contextTokens < thresholdTokens) return { trigger: false, reason: 'BELOW_THRESHOLD' };
  if (lineage) {
    const basis = lineage.measuredContextTokens;
    if (contextTokens >= basis * 0.6 && contextTokens < basis * 1.25) return { trigger: false, reason: 'NO_PROGRESS' };
  }
  return { trigger: true };
}
