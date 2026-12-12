import { expect, it } from 'vitest';
import { evaluateAutomaticCompactionTrigger } from '../packages/core/context-compaction.ts';

const threshold = 2400;

it('does not trigger without a measurement or below threshold', () => {
  expect(evaluateAutomaticCompactionTrigger({ contextTokens: null, thresholdTokens: threshold, lineage: null })).toEqual({ trigger: false, reason: 'NO_MEASUREMENT' });
  expect(evaluateAutomaticCompactionTrigger({ contextTokens: 2399, thresholdTokens: threshold, lineage: null })).toEqual({ trigger: false, reason: 'BELOW_THRESHOLD' });
});

it('triggers at or above threshold without lineage', () => {
  expect(evaluateAutomaticCompactionTrigger({ contextTokens: 2400, thresholdTokens: threshold, lineage: null })).toEqual({ trigger: true });
  expect(evaluateAutomaticCompactionTrigger({ contextTokens: 9000, thresholdTokens: threshold, lineage: null })).toEqual({ trigger: true });
});

it('blocks an immediate retry when the last attempt showed no progress', () => {
  const lineage = { measuredContextTokens: 3000 };
  expect(evaluateAutomaticCompactionTrigger({ contextTokens: 3000, thresholdTokens: threshold, lineage })).toEqual({ trigger: false, reason: 'NO_PROGRESS' });
  expect(evaluateAutomaticCompactionTrigger({ contextTokens: 3100, thresholdTokens: threshold, lineage })).toEqual({ trigger: false, reason: 'NO_PROGRESS' });
});

it('retriggers once growth amortizes beyond the failed basis', () => {
  const lineage = { measuredContextTokens: 3000 };
  expect(evaluateAutomaticCompactionTrigger({ contextTokens: 3750, thresholdTokens: threshold, lineage })).toEqual({ trigger: true });
});

it('treats measurements inside the uncertainty band as no-progress; the host clears lineage only below it', () => {
  const lineage = { measuredContextTokens: 3000 };
  expect(evaluateAutomaticCompactionTrigger({ contextTokens: 2400, thresholdTokens: threshold, lineage })).toEqual({ trigger: false, reason: 'NO_PROGRESS' });
  expect(evaluateAutomaticCompactionTrigger({ contextTokens: 1799, thresholdTokens: threshold, lineage })).toEqual({ trigger: false, reason: 'BELOW_THRESHOLD' });
  // Below basis*0.6 the host clears lineage before evaluating; a re-crossing of
  // the threshold then triggers cleanly because compaction demonstrably worked.
  expect(evaluateAutomaticCompactionTrigger({ contextTokens: 2400, thresholdTokens: threshold, lineage: null })).toEqual({ trigger: true });
});

it('rejects invalid inputs', () => {
  expect(evaluateAutomaticCompactionTrigger({ contextTokens: 5000, thresholdTokens: 0, lineage: null })).toEqual({ trigger: false, reason: 'INVALID_INPUT' });
  expect(evaluateAutomaticCompactionTrigger({ contextTokens: -5, thresholdTokens: threshold, lineage: null })).toEqual({ trigger: false, reason: 'NO_MEASUREMENT' });
});
