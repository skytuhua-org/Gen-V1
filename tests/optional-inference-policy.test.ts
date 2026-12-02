import { expect, it, vi } from 'vitest';
import { optionalInferenceSkip, type OptionalInferenceSource, type ReadOptionalInferencePolicy } from '../packages/core/optional-inference-policy.ts';

const source: OptionalInferenceSource = {
  phase: 'extraction', ownerDigest: 'a'.repeat(64), sourceDigest: 'b'.repeat(64), sourceRevision: 4, hasNewEvidence: true,
};
const allowed = {
  ...source, enabled: true, settled: true, foregroundPending: false, processedSourceDigest: null as string | null,
  budget: { remainingCalls: 2, remainingTokens: 80, reservedTokens: 50 },
};
type Policy = NonNullable<ReturnType<ReadOptionalInferencePolicy>>;

it('uses a frozen owner-bound source and admits new evidence within an approved reservation', () => {
  const read = vi.fn((request: OptionalInferenceSource) => {
    expect(request).toEqual(source);
    expect(Object.isFrozen(request)).toBe(true);
    return allowed;
  });
  expect(optionalInferenceSkip(source, read)).toBeUndefined();
  expect(read).toHaveBeenCalledOnce();
});

it.each<[Partial<Policy>, string]>([
  [{ enabled: false }, 'DISABLED'],
  [{ ownerDigest: 'c'.repeat(64) }, 'STALE_SOURCE'],
  [{ sourceDigest: 'c'.repeat(64) }, 'STALE_SOURCE'],
  [{ sourceRevision: 5 }, 'STALE_SOURCE'],
  [{ settled: false }, 'UNSETTLED_SOURCE'],
  [{ foregroundPending: true }, 'FOREGROUND_PENDING'],
  [{ processedSourceDigest: source.sourceDigest }, 'NO_NEW_EVIDENCE'],
  [{ budget: null }, 'BUDGET_UNKNOWN'],
  [{ budget: { ...allowed.budget, remainingTokens: null } }, 'BUDGET_UNKNOWN'],
  [{ budget: { ...allowed.budget, reservedTokens: null } }, 'BUDGET_UNKNOWN'],
  [{ budget: { ...allowed.budget, reservedTokens: 0 } }, 'BUDGET_UNKNOWN'],
  [{ budget: { ...allowed.budget, remainingCalls: Number.NaN } }, 'BUDGET_UNKNOWN'],
  [{ budget: { ...allowed.budget, remainingCalls: 0 } }, 'BUDGET_EXHAUSTED'],
  [{ budget: { ...allowed.budget, remainingTokens: 49 } }, 'BUDGET_EXHAUSTED'],
])('retains a receipt without granting dispatch or exposing private source data for %j', (patch, reason) => {
  expect(optionalInferenceSkip(source, () => ({ ...allowed, ...patch })))
    .toEqual({ phase: 'extraction', reason, dispatched: false });
});

it('declines an unchanged eligible cut, unavailable policy, and cancelled work', () => {
  const expected = (reason: string) => ({ phase: 'extraction', reason, dispatched: false });
  expect(optionalInferenceSkip({ ...source, hasNewEvidence: false }, () => allowed)).toEqual(expected('NO_NEW_EVIDENCE'));
  expect(optionalInferenceSkip(source, () => null)).toEqual(expected('POLICY_UNAVAILABLE'));
  expect(optionalInferenceSkip(source, () => { throw new Error('private source error'); })).toEqual(expected('POLICY_UNAVAILABLE'));
  const controller = new AbortController();
  expect(optionalInferenceSkip(source, () => {
    controller.abort();
    return allowed;
  }, controller.signal)).toEqual(expected('CANCELLED'));
  const read = vi.fn(() => allowed);
  expect(optionalInferenceSkip(source, read, controller.signal)).toEqual(expected('CANCELLED'));
  expect(read).not.toHaveBeenCalled();
});
