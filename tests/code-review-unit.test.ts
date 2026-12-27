import { describe, expect, it } from 'vitest';
import {
  normalizeChecks,
  reviewHash,
} from '../packages/workspace/code-review.ts';

describe('reviewHash', () => {
  it('is deterministic, hex-shaped and input-order sensitive', () => {
    expect(reviewHash(['a', 'b'])).toBe(reviewHash(['a', 'b']));
    expect(reviewHash(['a', 'b'])).toMatch(/^[0-9a-f]{64}$/);
    expect(reviewHash(['a', 'b'])).not.toBe(reviewHash(['b', 'a']));
  });
});

describe('normalizeChecks', () => {
  it('returns an empty list for null input and unknown for unparseable rows', () => {
    expect(normalizeChecks(null)).toEqual([]);
    expect(normalizeChecks([42, { name: 'x'.repeat(2000) }, {}])).toEqual([
      { name: 'Unknown check', status: 'unknown' },
      { name: 'Unknown check', status: 'unknown' },
      { name: 'Unknown check', status: 'unknown' },
    ]);
  });
  it('prefers conclusion over state over status and maps each outcome class', () => {
    expect(normalizeChecks([{ name: 'a', conclusion: 'SUCCESS', state: 'FAILURE', status: 'QUEUED' }])).toEqual([{ name: 'a', status: 'passed' }]);
    expect(normalizeChecks([{ context: 'ctx', state: 'FAILURE' }])).toEqual([{ name: 'ctx', status: 'failed' }]);
    expect(normalizeChecks([{ name: 'n', status: 'IN_PROGRESS' }])).toEqual([{ name: 'n', status: 'pending' }]);
    for (const [state, expected] of [['EXPECTED', 'pending'], ['ERROR', 'failed'], ['TIMED_OUT', 'failed'], ['ACTION_REQUIRED', 'failed'], ['STARTUP_FAILURE', 'failed'], ['STALE', 'failed'], ['PENDING', 'pending'], ['QUEUED', 'pending'], ['WAITING', 'pending'], ['REQUESTED', 'pending'], ['PENDING_DEPLOYMENT', 'pending'], ['NEUTRAL', 'neutral'], ['SKIPPED', 'neutral'], ['WHATEVER', 'unknown'], ['success', 'unknown']] as const) {
      expect(normalizeChecks([{ name: 'c', conclusion: state }])).toEqual([{ name: 'c', status: expected }]);
    }
  });
});
