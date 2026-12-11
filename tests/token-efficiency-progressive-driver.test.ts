import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sideProcessConfig, validFrozenGenArmFlags, validFrozenGenArmPair } from '../evals/token-efficiency/live-driver.ts';

const frozen = {
  'context.compilerV1': true,
  'context.promptModulesV1': true,
  'context.progressiveSchemaCandidateV1': false,
  'tools.deferredV1': false,
  'models.requestMetricsV1': true,
  'models.retriesDisabled': false,
};

describe('progressive schema candidate eval wiring', () => {
  it('maps the frozen declaration into the isolated host launch config', () => {
    const config = sideProcessConfig('candidate', join('root', 'eval'), 'openai/model', 'auth.json', {
      ...frozen,
      'tools.deferredV1': true,
      'context.progressiveSchemaCandidateV1': true,
    });
    expect(config).toMatchObject({
      arm: 'candidate',
      compilerV1: true,
      promptModulesV1: true,
      deferredTools: true,
      progressiveSchemaCandidate: true,
    });
    expect(sideProcessConfig('baseline', join('root', 'eval'), 'openai/model', 'auth.json', frozen).progressiveSchemaCandidate).toBe(false);
  });

  it('requires the candidate schema split to remain inside the progressive capability pair', () => {
    expect(validFrozenGenArmFlags(frozen)).toBe(true);
    expect(validFrozenGenArmFlags({ ...frozen, 'context.progressiveSchemaCandidateV1': true })).toBe(false);
    expect(validFrozenGenArmFlags({ ...frozen, 'tools.deferredV1': true, 'context.progressiveSchemaCandidateV1': true })).toBe(true);
    expect(validFrozenGenArmFlags({ ...frozen, 'tools.deferredV1': true, 'context.progressiveSchemaCandidateV1': 'true' })).toBe(false);
  });

  it('accepts only an isolated progressive-schema ablation without weakening existing comparisons', () => {
    const standardBaseline = { ...frozen, 'context.compilerV1': false, 'context.promptModulesV1': false };
    expect(validFrozenGenArmPair(standardBaseline, frozen)).toBe(true);
    expect(validFrozenGenArmPair(standardBaseline, { ...frozen, 'tools.deferredV1': true, 'context.progressiveSchemaCandidateV1': true })).toBe(false);

    const deferredControl = { ...frozen, 'tools.deferredV1': true };
    const progressiveCandidate = { ...deferredControl, 'context.progressiveSchemaCandidateV1': true };
    expect(validFrozenGenArmPair(deferredControl, progressiveCandidate)).toBe(true);
    expect(validFrozenGenArmPair({ ...deferredControl, 'tools.deferredV1': false }, progressiveCandidate)).toBe(false);
    expect(validFrozenGenArmPair(deferredControl, { ...progressiveCandidate, 'context.promptModulesV1': false })).toBe(false);
  });
});
