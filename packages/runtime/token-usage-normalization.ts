import { isDeepStrictEqual } from 'node:util';
import {
  type AttemptUsageEvidenceV1,
  type AttemptUsageFormat,
  type AttemptUsageInputV1,
  attemptUsageInputV1Schema,
} from '../contracts/token-efficiency.ts';

// Exact raw wire shapes only. Sources: openai@7.47.0 ResponseUsage and
// CompletionUsage; @anthropic-ai/sdk@0.133.0 Messages Usage and the
// Anthropic prompt-caching guide's base + cache creation + cache read formula.
// SDK aggregates and transformed data (for example Pi's Usage) need their own proof.
const CONVENTIONS: Record<AttemptUsageFormat, AttemptUsageEvidenceV1['convention']> = {
  'openai-responses': 'inclusive_cache_subset',
  'openai-chat-completions': 'inclusive_cache_subset',
  'anthropic-messages': 'exclusive_cache_components',
  unknown: 'unknown',
};

const RAW_TOKEN_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'] as const;
const RAW_KEYS = [...RAW_TOKEN_KEYS, 'reportedCost'] as const;
const NORMALIZED_KEYS = ['logicalInput', 'uncachedInput', 'cacheReadInput', 'cacheWriteInput', 'totalOutput', 'reasoningSubset'] as const;

const tokenCount = (value: number | null): number | null =>
  value !== null && Number.isSafeInteger(value) && value >= 0 ? value : null;

const validAmount = (value: number | null): number | null =>
  value !== null && Number.isFinite(value) && value >= 0 ? value : null;

const subset = (value: number | null, total: number | null): number | null =>
  value !== null && total !== null && value <= total ? value : null;

const hasAttemptSource = ({ source }: AttemptUsageInputV1): boolean => source === 'provider_response' || source === 'sdk_per_request';

const isMeasuredAttempt = (input: AttemptUsageInputV1): boolean =>
  input.attemptScope === 'physical_attempt' && input.dispatch === 'dispatched' && hasAttemptSource(input);

function normalizedTokens(input: AttemptUsageInputV1, convention: AttemptUsageEvidenceV1['convention']): AttemptUsageEvidenceV1['normalized'] {
  const usable = isMeasuredAttempt(input) && convention !== 'unknown';
  const totalInput = usable ? tokenCount(input.raw.input) : null;
  const totalOutput = usable ? tokenCount(input.raw.output) : null;
  const cacheRead = usable ? tokenCount(input.raw.cacheRead) : null;
  const cacheWrite = usable ? tokenCount(input.raw.cacheWrite) : null;
  const reasoningSubset = usable ? subset(tokenCount(input.raw.reasoning), totalOutput) : null;

  if (convention === 'exclusive_cache_components') {
    const logicalInput = totalInput !== null && cacheRead !== null && cacheWrite !== null
      ? tokenCount(totalInput + cacheRead + cacheWrite) : null;
    return { logicalInput, uncachedInput: totalInput, cacheReadInput: cacheRead, cacheWriteInput: cacheWrite, totalOutput, reasoningSubset };
  }

  const cacheReadInput = subset(cacheRead, totalInput);
  return {
    logicalInput: totalInput,
    uncachedInput: totalInput !== null && cacheReadInput !== null ? totalInput - cacheReadInput : null,
    cacheReadInput,
    cacheWriteInput: subset(cacheWrite, totalInput),
    totalOutput,
    reasoningSubset,
  };
}

export function normalizeAttemptUsage(input: AttemptUsageInputV1): AttemptUsageEvidenceV1 {
  const receipt = attemptUsageInputV1Schema.parse(input);
  const convention = CONVENTIONS[receipt.format];
  const normalized = normalizedTokens(receipt, convention);
  const reported = isMeasuredAttempt(receipt) && receipt.reportedCurrency !== null ? validAmount(receipt.raw.reportedCost) : null;
  const pricing = normalized.logicalInput !== null && normalized.totalOutput !== null ? receipt.pricing : null;
  return {
    ...receipt,
    convention,
    normalized,
    cost: {
      reported,
      reportedCurrency: reported === null ? null : receipt.reportedCurrency,
      derived: pricing?.amount ?? null,
      derivedCurrency: pricing?.currency ?? null,
      pricingVersion: pricing?.version ?? null,
    },
    usageComplete: NORMALIZED_KEYS.every(key => normalized[key] !== null),
  };
}

export type AttemptUsageLedger = ReadonlyMap<string, AttemptUsageEvidenceV1>;

type UpsertResult = {
  ledger: AttemptUsageLedger;
} & ({ status: 'inserted' | 'updated' | 'unchanged' } | { status: 'rejected'; reason: 'authority' | 'lifecycle' | 'source' | 'regression' });

function insert(ledger: AttemptUsageLedger, receipt: AttemptUsageEvidenceV1, status: 'inserted' | 'updated'): UpsertResult {
  return { ledger: new Map(ledger).set(receipt.attemptId, receipt), status };
}

/** The host supplies a stable attempt ID. Update immutable snapshots without
 * allowing a late or stale receipt to change the owner or erase known facts. */
export function upsertAttemptUsage(ledger: AttemptUsageLedger, input: AttemptUsageInputV1): UpsertResult {
  const incoming = attemptUsageInputV1Schema.parse(input);
  const prior = ledger.get(incoming.attemptId);
  if (!prior) return insert(ledger, normalizeAttemptUsage(incoming), 'inserted');

  if (prior.taskKey !== incoming.taskKey || prior.requestId !== incoming.requestId || prior.parentAttemptId !== incoming.parentAttemptId
    || prior.phase !== incoming.phase || prior.attemptScope !== incoming.attemptScope
    || !isDeepStrictEqual(prior.owner, incoming.owner) || !isDeepStrictEqual(prior.binding, incoming.binding)) {
    return { ledger, status: 'rejected', reason: 'authority' };
  }
  if ((prior.dispatch === 'dispatched' && incoming.dispatch !== 'dispatched')
    || (prior.dispatch === 'dispatch_uncertain' && incoming.dispatch === 'not_dispatched')
    || (prior.dispatch === 'not_dispatched' && prior.outcome !== 'unknown' && incoming.dispatch !== 'not_dispatched')
    || (prior.outcome !== 'unknown' && incoming.outcome !== 'unknown' && prior.outcome !== incoming.outcome)) {
    return { ledger, status: 'rejected', reason: 'lifecycle' };
  }
  if ((prior.source !== incoming.source && (hasAttemptSource(prior) || !hasAttemptSource(incoming)))
    || (prior.format !== incoming.format && prior.format !== 'unknown' && prior.source === incoming.source)) {
    return { ledger, status: 'rejected', reason: 'source' };
  }

  // A different source or format cannot fill gaps in a later receipt.
  const sameSource = prior.source === incoming.source && prior.format === incoming.format;
  const raw = { ...incoming.raw };
  if (sameSource) {
    for (const key of RAW_KEYS) {
      const validate = key === 'reportedCost' ? validAmount : tokenCount;
      const before = validate(prior.raw[key]);
      const after = validate(raw[key]);
      if (raw[key] === null) raw[key] = prior.raw[key];
      else if (before !== null && (after === null || after < before)) return { ledger, status: 'rejected', reason: 'regression' };
    }
    if (prior.reportedCurrency !== null && incoming.reportedCurrency !== null && prior.reportedCurrency !== incoming.reportedCurrency) {
      return { ledger, status: 'rejected', reason: 'source' };
    }
  }
  const sameQuantities = sameSource && RAW_TOKEN_KEYS.every(key => raw[key] === prior.raw[key]);
  const updated = normalizeAttemptUsage({
    ...incoming,
    raw,
    outcome: incoming.outcome === 'unknown' ? prior.outcome : incoming.outcome,
    estimate: incoming.estimate ?? prior.estimate,
    measurementRef: incoming.measurementRef ?? (sameSource ? prior.measurementRef : null),
    reportedCurrency: incoming.reportedCurrency ?? (sameSource ? prior.reportedCurrency : null),
    pricing: incoming.pricing ?? (sameQuantities ? prior.pricing : null),
  });
  if (NORMALIZED_KEYS.some(key => prior.normalized[key] !== null && updated.normalized[key] === null)) {
    return { ledger, status: 'rejected', reason: 'regression' };
  }
  return isDeepStrictEqual(prior, updated) ? { ledger, status: 'unchanged' } : insert(ledger, updated, 'updated');
}

export type AttemptUsageTotal = {
  knownSubtotal: number | null;
  unknownCount: number;
  completeTotal: number | null;
};

function emptyTotal(): AttemptUsageTotal {
  return { knownSubtotal: 0, unknownCount: 0, completeTotal: 0 };
}

function accumulate(total: AttemptUsageTotal, values: readonly (number | null)[], validate: typeof tokenCount = tokenCount): void {
  if (values.some(value => value === null)) total.unknownCount++;
  for (const value of values) {
    if (value !== null && total.knownSubtotal !== null) total.knownSubtotal = validate(total.knownSubtotal + value);
  }
  total.completeTotal = total.unknownCount === 0 ? total.knownSubtotal : null;
}

/** The caller supplies the task's attempt ledger. Empty or cancelled-before-
 * dispatch tasks have zero observed spend; uncertainty prevents a full total. */
export function aggregateAttemptUsage(ledger: AttemptUsageLedger, currency: string | null = null, pricingVersion: string | null = null) {
  const totals = {
    dispatched: 0,
    dispatchUncertain: 0,
    notDispatched: 0,
    unknownAttemptCoverage: 0,
    usageIncomplete: 0,
    logicalInput: emptyTotal(),
    uncachedInput: emptyTotal(),
    cacheReadInput: emptyTotal(),
    cacheWriteInput: emptyTotal(),
    totalOutput: emptyTotal(),
    reasoningSubset: emptyTotal(),
    logicalTokens: emptyTotal(),
    reportedCost: emptyTotal(),
    derivedCost: emptyTotal(),
  };
  for (const receipt of ledger.values()) {
    if (receipt.dispatch === 'not_dispatched') {
      if (receipt.attemptScope === 'physical_attempt') totals.notDispatched++;
      continue;
    }
    if (receipt.attemptScope === 'unresolved') totals.unknownAttemptCoverage++;
    else if (receipt.dispatch === 'dispatch_uncertain') totals.dispatchUncertain++;
    else totals.dispatched++;
    if (!receipt.usageComplete) totals.usageIncomplete++;
    for (const key of NORMALIZED_KEYS) accumulate(totals[key], [receipt.normalized[key]]);
    accumulate(totals.logicalTokens, [receipt.normalized.logicalInput, receipt.normalized.totalOutput]);
    accumulate(totals.reportedCost, [receipt.cost.reportedCurrency === currency ? receipt.cost.reported : null], validAmount);
    const priceMatches = receipt.cost.derivedCurrency === currency && receipt.cost.pricingVersion === pricingVersion;
    accumulate(totals.derivedCost, [priceMatches ? receipt.cost.derived : null], validAmount);
  }
  return totals;
}
