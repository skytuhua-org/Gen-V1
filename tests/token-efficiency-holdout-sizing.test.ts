import { describe, expect, it } from 'vitest';
import { assertDistinctSizingPaths, sizeFinalHoldout, standardHoldoutSizingAssumptions } from '../evals/token-efficiency/holdout-sizing.ts';

const screeningDigest = 'a'.repeat(64);
const assumptions = { ...standardHoldoutSizingAssumptions, largerTaskShare: 1 / 3 };
const tokenClusters = [
  { clusterId: 'a', baselineTokens: 1000, baselineSuccesses: 3, candidateTokens: 700, candidateSuccesses: 3 },
  { clusterId: 'b', baselineTokens: 1200, baselineSuccesses: 3, candidateTokens: 900, candidateSuccesses: 3 },
  { clusterId: 'c', baselineTokens: 900, baselineSuccesses: 2, candidateTokens: 650, candidateSuccesses: 2 },
  { clusterId: 'd', baselineTokens: 1100, baselineSuccesses: 3, candidateTokens: 800, candidateSuccesses: 3 },
];
const qualityClusters = [
  { clusterId: 'a', difference: 8, largerTask: false },
  { clusterId: 'b', difference: 5, largerTask: true },
  { clusterId: 'c', difference: 7, largerTask: false },
  { clusterId: 'd', difference: 6, largerTask: true },
];

describe('final holdout sizing', () => {
  it('produces deterministic conservative token and quality sizes', () => {
    const input = { version: 1, screeningDigest, tokenClusters, qualityClusters, assumptions };
    const first = sizeFinalHoldout(input);
    const second = sizeFinalHoldout(input);
    expect(first).toEqual(second);
    expect(first.status).toBe('HOLDOUT_SIZE_READY');
    expect(first.token.clusterCount).toBe(4);
    expect(first.token.requiredClusters).toBeGreaterThanOrEqual(2);
    expect(first.quality.overall.requiredClusters).toBeGreaterThanOrEqual(2);
    expect(first.quality.largerTask.projectedTotalClustersAtShare).toBeGreaterThanOrEqual(first.quality.largerTask.requiredClusters!);
    expect(first.requiredPairedTaskClusters).toBe(Math.max(first.token.requiredClusters!, first.quality.requiredClusters!));
    expect(first.sizingDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it('does not treat larger-slice clusters as total holdout clusters without an explicit share', () => {
    const result = sizeFinalHoldout({
      version: 1, screeningDigest, tokenClusters, qualityClusters,
      assumptions: { ...assumptions, largerTaskShare: null },
    });
    expect(result.status).toBe('HOLD_INPUT_INCOMPLETE');
    expect(result.quality.largerTask.projectedTotalClustersAtShare).toBeNull();
    expect(result.requiredPairedTaskClusters).toBeNull();
  });

  it('holds rather than inventing quality size when blind variance is absent', () => {
    const result = sizeFinalHoldout({ version: 1, screeningDigest, tokenClusters, qualityClusters: [], assumptions });
    expect(result.status).toBe('HOLD_INPUT_INCOMPLETE');
    expect(result.quality.overall.unavailable).toContain('no quality');
    expect(result.requiredPairedTaskClusters).toBeNull();
    expect(result.provisionalPairedTaskClusters).toBe(result.token.requiredClusters);
    expect(result.incompleteReasons.join(' ')).toContain('quality');
  });

  it('reports token sizing unavailable rather than aborting when an arm has no verified successes', () => {
    const result = sizeFinalHoldout({
      version: 1, screeningDigest, assumptions, qualityClusters,
      tokenClusters: tokenClusters.map(row => ({ ...row, candidateSuccesses: 0 })),
    });
    expect(result.status).toBe('HOLD_INPUT_INCOMPLETE');
    expect(result.token.requiredClusters).toBeNull();
    expect(result.token.unavailable).toContain('aggregate token and success means');
    expect(result.quality.overall.requiredClusters).toBeGreaterThanOrEqual(2);
    expect(result.requiredPairedTaskClusters).toBeNull();
  });

  it('retains zero-success clusters because failed verified work still informs the ratio', () => {
    const result = sizeFinalHoldout({
      version: 1, screeningDigest, assumptions,
      tokenClusters: [...tokenClusters.slice(0, 3), { clusterId: 'zero', baselineTokens: 100, baselineSuccesses: 0, candidateTokens: 80, candidateSuccesses: 1 }],
      qualityClusters,
    });
    expect(result.token.clusterCount).toBe(4);
    expect(result.sizingDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it('requires distinct cluster identities', () => {
    expect(() => sizeFinalHoldout({
      version: 1, screeningDigest, assumptions,
      tokenClusters: [tokenClusters[0]!, tokenClusters[0]!, tokenClusters[1]!],
      qualityClusters,
    })).toThrow(/Duplicate token cluster/);
  });

  it('refuses to overwrite sealed sizing input', () => {
    expect(() => assertDistinctSizingPaths('input.json', 'input.json')).toThrow(/must not overwrite/);
    expect(() => assertDistinctSizingPaths('input.json', 'output.json')).not.toThrow();
  });
});
