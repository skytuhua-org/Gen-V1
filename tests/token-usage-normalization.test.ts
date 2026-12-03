import { describe, expect, it } from 'vitest';
import { attemptUsageEvidenceV1Schema, type AttemptUsageInputV1 } from '../packages/contracts/token-efficiency.ts';
import { aggregateAttemptUsage, normalizeAttemptUsage, upsertAttemptUsage } from '../packages/runtime/token-usage-normalization.ts';

const sample: AttemptUsageInputV1 = {
  version: 1,
  taskKey: 'fixture-task',
  requestId: 'request-one',
  attemptId: 'attempt-one',
  parentAttemptId: null,
  owner: { threadId: 'fixture-thread', runId: 'fixture-run', epoch: 2 },
  binding: { providerId: 'fixture-provider', modelId: 'fixture-model', accountId: 'fixture-account', configDigest: 'a'.repeat(64) },
  phase: 'foreground',
  attemptScope: 'physical_attempt',
  dispatch: 'dispatched',
  outcome: 'completed',
  source: 'provider_response',
  format: 'openai-responses',
  raw: { input: 1000, output: 200, cacheRead: 700, cacheWrite: 0, reasoning: 80, reportedCost: null },
  reportedCurrency: null,
  pricing: null,
  estimate: null,
  measurementRef: 'fixture-receipt',
};

describe('T02 attempt usage evidence', () => {
  it('counts OpenAI cache reads and reasoning as subsets exactly once', () => {
    const receipt = normalizeAttemptUsage(sample);
    expect(receipt.normalized).toEqual({
      logicalInput: 1000, uncachedInput: 300, cacheReadInput: 700, cacheWriteInput: 0, totalOutput: 200, reasoningSubset: 80,
    });
    expect(receipt.usageComplete).toBe(true);
    expect(attemptUsageEvidenceV1Schema.safeParse(receipt).success).toBe(true);
  });

  it('includes exclusive Anthropic cache components without interpreting a write as a read', () => {
    const receipt = normalizeAttemptUsage({ ...sample, format: 'anthropic-messages', raw: { ...sample.raw, input: 300, cacheWrite: 100 } });
    expect(receipt.normalized).toMatchObject({ logicalInput: 1100, uncachedInput: 300, cacheReadInput: 700, cacheWriteInput: 100 });
  });

  it('preserves missing cache counters and propagates unknowns only to affected metrics', () => {
    const missingCache = { ...sample, raw: { ...sample.raw, cacheRead: null } };
    expect(normalizeAttemptUsage(missingCache)).toMatchObject({
      normalized: { logicalInput: 1000, uncachedInput: null, cacheReadInput: null }, usageComplete: false,
    });
    expect(normalizeAttemptUsage({ ...missingCache, format: 'anthropic-messages' })).toMatchObject({
      normalized: { logicalInput: null, uncachedInput: 1000 }, usageComplete: false,
    });
  });

  it('preserves invalid raw facts without silently repairing an impossible breakdown', () => {
    const raw = { ...sample.raw, cacheRead: 1001, cacheWrite: -1, output: 200.5, reasoning: 201 };
    expect(normalizeAttemptUsage({ ...sample, raw })).toMatchObject({ raw, normalized: {
      logicalInput: 1000, uncachedInput: null, cacheReadInput: null, cacheWriteInput: null, totalOutput: null, reasoningSubset: null,
    }, usageComplete: false });
    expect(normalizeAttemptUsage({ ...sample, raw: { ...sample.raw, reasoning: 201 } }).normalized).toMatchObject({ totalOutput: 200, reasoningSubset: null });
  });

  it('keeps opaque conventions, unproved SDK aggregates and tokenizer estimates out of measured totals', () => {
    const estimate = { tokenizer: 'fixture-tokenizer', version: '1', input: 800, output: 160 };
    for (const input of [
      { ...sample, format: 'unknown' as const },
      { ...sample, source: 'sdk_session_aggregate' as const },
      { ...sample, source: 'tokenizer_estimate' as const, estimate },
    ]) {
      const receipt = normalizeAttemptUsage(input);
      expect(receipt).toMatchObject({ normalized: { logicalInput: null, totalOutput: null }, usageComplete: false });
      expect(receipt.estimate).toEqual(input.estimate);
    }
  });

  it('never infers billed currency or mixes reported and versioned derived cost', () => {
    const raw = { ...sample.raw, reportedCost: 2.25 };
    expect(normalizeAttemptUsage({ ...sample, raw }).cost).toEqual({ reported: null, reportedCurrency: null, derived: null, derivedCurrency: null, pricingVersion: null });
    const receipt = normalizeAttemptUsage({ ...sample, raw, reportedCurrency: 'USD', pricing: { amount: 1.5, currency: 'EUR', version: '2026-11-30-fixture' } });
    expect(receipt.cost).toEqual({ reported: 2.25, reportedCurrency: 'USD', derived: 1.5, derivedCurrency: 'EUR', pricingVersion: '2026-11-30-fixture' });
    expect(normalizeAttemptUsage({ ...sample, source: 'sdk_session_aggregate', raw, reportedCurrency: 'USD' }).cost.reported).toBeNull();
  });

  it('deduplicates receipts and fills late fields on an owned paid failure', () => {
    const initial = { ...sample, outcome: 'failed' as const, raw: { ...sample.raw, output: null, reasoning: null } };
    const first = upsertAttemptUsage(new Map(), initial);
    expect(first.status).toBe('inserted');
    const repeated = upsertAttemptUsage(first.ledger, initial);
    expect(repeated.status).toBe('unchanged');
    expect(repeated.ledger).toBe(first.ledger);
    const later = upsertAttemptUsage(first.ledger, {
      ...initial, raw: { ...initial.raw, input: null, output: 200, reasoning: 80 },
    });
    expect(later.status).toBe('updated');
    expect(later.ledger.size).toBe(1);
    expect(later.ledger.get('attempt-one')).toMatchObject({ outcome: 'failed', normalized: { logicalInput: 1000, totalOutput: 200 } });
  });

  it('rejects counter resets and late receipts from a stale owner, account, model or configuration', () => {
    const { ledger } = upsertAttemptUsage(new Map(), sample);
    for (const incoming of [
      { ...sample, raw: { ...sample.raw, cacheRead: 699 } },
      { ...sample, owner: { ...sample.owner, epoch: 3 } },
      { ...sample, owner: { ...sample.owner, threadId: 'different-thread' } },
      { ...sample, binding: { ...sample.binding, accountId: 'different-account' } },
      { ...sample, binding: { ...sample.binding, modelId: 'different-model' } },
      { ...sample, binding: { ...sample.binding, configDigest: 'b'.repeat(64) } },
    ]) {
      expect(upsertAttemptUsage(ledger, incoming)).toMatchObject({ status: 'rejected', ledger });
    }
  });

  it('rejects a late snapshot that would erase a valid cache or reasoning breakdown', () => {
    const { ledger } = upsertAttemptUsage(new Map(), sample);
    const impossibleCache = { ...sample, raw: { ...sample.raw, cacheRead: 1001 } };
    const impossibleReasoning = { ...sample, raw: { ...sample.raw, reasoning: 201 } };
    expect(upsertAttemptUsage(ledger, impossibleCache)).toMatchObject({ status: 'rejected', reason: 'regression', ledger });
    expect(upsertAttemptUsage(ledger, impossibleReasoning)).toMatchObject({ status: 'rejected', reason: 'regression', ledger });
  });

  it('never carries opaque raw totals into a newly proved wire format', () => {
    const { ledger } = upsertAttemptUsage(new Map(), { ...sample, format: 'unknown' });
    const revised = upsertAttemptUsage(ledger, { ...sample, raw: { ...sample.raw, input: null, cacheRead: null } });
    expect(revised.ledger.get(sample.attemptId)).toMatchObject({ normalized: { logicalInput: null, uncachedInput: null } });
  });

  it('preserves uncertain dispatch against a stale before-dispatch snapshot', () => {
    const { ledger } = upsertAttemptUsage(new Map(), { ...sample, dispatch: 'dispatch_uncertain', outcome: 'timeout' });
    const stale = { ...sample, dispatch: 'not_dispatched' as const, outcome: 'unknown' as const };
    expect(upsertAttemptUsage(ledger, stale)).toMatchObject({ status: 'rejected', reason: 'lifecycle', ledger });
    const confirmed = upsertAttemptUsage(ledger, { ...sample, outcome: 'unknown' });
    expect(confirmed.ledger.get(sample.attemptId)).toMatchObject({ dispatch: 'dispatched', outcome: 'timeout' });
  });

  it('discards prior derived pricing when the measured quantities change', () => {
    const { ledger } = upsertAttemptUsage(new Map(), { ...sample, pricing: { currency: 'USD', version: 'fixture', amount: 2 } });
    const changed = upsertAttemptUsage(ledger, { ...sample, raw: { ...sample.raw, output: 300 } });
    expect(changed.ledger.get(sample.attemptId)).toMatchObject({
      normalized: { totalOutput: 300 }, pricing: null, cost: { derived: null, pricingVersion: null },
    });
    const amended = upsertAttemptUsage(ledger, { ...sample, raw: { ...sample.raw, output: 300 }, pricing: { currency: 'USD', version: 'fixture', amount: 2.5 } });
    expect(amended.ledger.get(sample.attemptId)?.cost.derived).toBe(2.5);
  });

  it('includes paid cancellations and separates unknown dispatch, incomplete totals and unspent queue cancellations', () => {
    const { ledger: first } = upsertAttemptUsage(new Map(), sample);
    const { ledger: second } = upsertAttemptUsage(first, { ...sample, attemptId: 'attempt-two', outcome: 'cancelled' });
    const { ledger: third } = upsertAttemptUsage(second, { ...sample, attemptId: 'attempt-three', dispatch: 'dispatch_uncertain', outcome: 'timeout' });
    const { ledger } = upsertAttemptUsage(third, { ...sample, attemptId: 'attempt-four', dispatch: 'not_dispatched', outcome: 'cancelled' });
    expect(aggregateAttemptUsage(ledger)).toMatchObject({
      dispatched: 2, dispatchUncertain: 1, notDispatched: 1, usageIncomplete: 1,
      logicalTokens: { knownSubtotal: 2400, unknownCount: 1, completeTotal: null },
      reasoningSubset: { knownSubtotal: 160, unknownCount: 1, completeTotal: null },
    });
  });

  it('distinguishes an opaque aggregate from a proved dispatch lacking usage', () => {
    const { ledger: first } = upsertAttemptUsage(new Map(), { ...sample, attemptScope: 'unresolved', source: 'sdk_session_aggregate' });
    const { ledger } = upsertAttemptUsage(first, { ...sample, attemptId: 'attempt-two', source: 'unavailable' });
    expect(aggregateAttemptUsage(ledger)).toMatchObject({
      dispatched: 1, unknownAttemptCoverage: 1, usageIncomplete: 2,
      logicalTokens: { knownSubtotal: 0, unknownCount: 2, completeTotal: null },
    });
    expect(first.get(sample.attemptId)?.raw.input).toBe(1000);
  });

  it('aggregates currency-matched cost only and retains an actual zero', () => {
    const { ledger } = upsertAttemptUsage(new Map(), { ...sample, raw: { ...sample.raw, reportedCost: 0 }, reportedCurrency: 'USD' });
    expect(aggregateAttemptUsage(ledger, 'USD').reportedCost).toEqual({ knownSubtotal: 0, unknownCount: 0, completeTotal: 0 });
    expect(aggregateAttemptUsage(ledger, 'EUR').reportedCost).toEqual({ knownSubtotal: 0, unknownCount: 1, completeTotal: null });
  });

  it('requires the matching pricing version before combining derived cost', () => {
    const { ledger: first } = upsertAttemptUsage(new Map(), { ...sample, pricing: { currency: 'USD', version: 'v1', amount: 2 } });
    const { ledger } = upsertAttemptUsage(first, { ...sample, attemptId: 'new-attempt', pricing: { currency: 'USD', version: 'v2', amount: 3 } });
    expect(aggregateAttemptUsage(ledger, 'USD', 'v1').derivedCost).toEqual({ knownSubtotal: 2, unknownCount: 1, completeTotal: null });
    expect(aggregateAttemptUsage(ledger, 'USD').derivedCost).toEqual({ knownSubtotal: 0, unknownCount: 2, completeTotal: null });
  });

  it('rejects additional content in the versioned receipt or its ownership binding', () => {
    const receipt = normalizeAttemptUsage(sample);
    expect(attemptUsageEvidenceV1Schema.safeParse({ ...receipt, prompt: 'private' }).success).toBe(false);
    expect(attemptUsageEvidenceV1Schema.safeParse({ ...receipt, binding: { ...receipt.binding, credential: 'private' } }).success).toBe(false);
    expect(attemptUsageEvidenceV1Schema.safeParse({ ...receipt, version: 2 }).success).toBe(false);
  });
});
