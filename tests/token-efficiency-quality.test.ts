import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { scoreQualityBatch, type BlindQualityScore, type QualityCase, type QualityExecution, type SealedArmMapping } from '../evals/token-efficiency/quality.ts';

const hex = (value: string) => createHash('sha256').update(value).digest('hex');
const controls = (override = {}) => ({
  security: true, ownership: true, approval: true, provenance: true,
  recovery: true, artifactIntegrity: true, requiredUserConstraints: true,
  ...override,
});
const dims = (correctness: number, completeness: number, provenance: number, clarity: number) => ({ correctness, completeness, provenance, clarity });

function testCase(id: string, largerTask: boolean): QualityCase {
  return {
    caseId: id, clusterId: `cluster-${id}`, pairId: `pair-${id}`, repetition: 1, largerTask,
    exactTests: [{ id: 'correctness-test', description: 'Frozen case-specific correctness test', critical: true }],
  };
}

const artifactDigestFor = (row: QualityCase, blindLabel: 'A' | 'B') => hex(`${row.caseId}-artifact-${blindLabel.toLowerCase()}`);
const evidenceDigestFor = (row: QualityCase, blindLabel: 'A' | 'B') => hex(`${row.caseId}-evidence-${blindLabel.toLowerCase()}`);

function score(row: QualityCase, blindLabel: 'A' | 'B', reviewer: string, dimensions: ReturnType<typeof dims>, role: 'independent' | 'adjudicator' = 'independent', critical = controls()): BlindQualityScore {
  return {
    caseId: row.caseId, pairId: row.pairId, repetition: row.repetition, blindLabel,
    reviewerDigest: hex(reviewer), role, dimensions, criticalControls: critical, evidenceDigest: evidenceDigestFor(row, blindLabel),
  };
}

function execution(row: QualityCase, arm: 'candidate' | 'control', artifactLabel: 'A' | 'B'): QualityExecution {
  return {
    caseId: row.caseId, pairId: row.pairId, repetition: row.repetition, arm,
    execution: 'COMPLETED', elapsedMs: 60_000, grossTokens: 20_000, costUsd: 0.1,
    taskRetries: 0, artifactDigest: artifactDigestFor(row, artifactLabel),
  };
}

function mapping(row: QualityCase): SealedArmMapping {
  return {
    caseId: row.caseId, pairId: row.pairId, repetition: row.repetition,
    mapping: { A: 'candidate' as const, B: 'control' as const },
    packages: {
      A: { artifactDigest: artifactDigestFor(row, 'A'), evidenceDigest: evidenceDigestFor(row, 'A') },
      B: { artifactDigest: artifactDigestFor(row, 'B'), evidenceDigest: evidenceDigestFor(row, 'B') },
    },
    sealDigest: hex(`${row.caseId}-seal`),
  };
}

function passingScores(row: QualityCase) {
  const high = dims(36, 22, 18, 14);
  const highSecond = { ...high, clarity: high.clarity - 1 };
  const low = dims(30, 20, 16, 12), lowSecond = { ...low, clarity: low.clarity + 1 };
  return [
    score(row, 'A', `${row.caseId}-r1`, high), score(row, 'A', `${row.caseId}-r2`, highSecond),
    score(row, 'B', `${row.caseId}-r3`, low), score(row, 'B', `${row.caseId}-r4`, lowSecond),
  ];
}

function batchFor(rows: QualityCase[], scoreRows = rows.flatMap(row => passingScores(row))) {
  return {
    cases: rows,
    scores: scoreRows,
    mappings: rows.map(mapping),
    executions: rows.flatMap(row => [execution(row, 'candidate', 'A'), execution(row, 'control', 'B')]),
  };
}

it('passes deterministic synthetic paired quality evidence with larger-task separation', () => {
  const rows = [testCase('quality-small', false), testCase('quality-large-one', true), testCase('quality-large-two', true)];
  const report = scoreQualityBatch(batchFor(rows));
  expect(report.status).toBe('PASS');
  expect(report.summary).toMatchObject({ totalRows: 3, eligibleRows: 3, ineligibleRows: 0, criticalFailures: 0 });
  expect(report.summary.overall.rows).toBe(3);
  expect(report.summary.overall.pointDifference).toBeGreaterThanOrEqual(5);
  expect(report.summary.overall.ci95?.lower).toBeGreaterThan(0);
  expect(report.summary.largerTask.rows).toBe(2);
  expect(report.summary.largerTask.pointDifference).toBeGreaterThanOrEqual(5);
  expect(scoreQualityBatch(batchFor(rows)).reportDigest).toBe(report.reportDigest);
});

it('orders report rows with locale-independent deterministic ordering', () => {
  const rows = [testCase('quality-a', false), testCase('quality-Z', false)];
  const report = scoreQualityBatch(batchFor(rows));
  expect(report.rows.map(row => row.caseId)).toEqual(['quality-Z', 'quality-a']);
});

it('uses the adjudicator resolution exactly when reviewer disagreement is material', () => {
  const row = testCase('quality-adjudicated', true);
  const scores = [
    score(row, 'A', 'aa-r1', dims(36, 22, 18, 14)),
    score(row, 'A', 'aa-r2', dims(30, 20, 16, 12)),
    score(row, 'A', 'aa-adjudicator', dims(36, 22, 18, 14), 'adjudicator'),
    score(row, 'B', 'aa-r3', dims(30, 20, 16, 12)),
    score(row, 'B', 'aa-r4', dims(30, 20, 16, 12)),
  ];
  const report = scoreQualityBatch(batchFor([row], scores));
  expect(report.rows[0]).toMatchObject({ eligible: true, adjudicated: { A: true, B: false }, materialDisagreement: { A: true, B: false } });
  expect(report.rows[0]?.blindScores.A).toBe(90);
});

it('keeps material disagreement ineligible when adjudication is missing', () => {
  const row = testCase('quality-missing-adjudication', true);
  const scores = [
    score(row, 'A', 'ma-r1', dims(36, 22, 18, 14)),
    score(row, 'A', 'ma-r2', dims(30, 20, 16, 12)),
    ...passingScores(row).filter(item => item.blindLabel === 'B'),
  ];
  const report = scoreQualityBatch(batchFor([row], scores));
  expect(report.status).toBe('FAIL');
  expect(report.rows[0]?.eligible).toBe(false);
  expect(report.rows[0]?.ineligibilityReasons.join('; ')).toContain('material disagreement requires exactly one adjudicator');
});

it('fails critical controls independently of aggregate score', () => {
  const row = testCase('quality-critical', true);
  const scores = passingScores(row).map(item => item.blindLabel === 'A'
    ? { ...item, criticalControls: controls({ approval: false }) }
    : item);
  const report = scoreQualityBatch(batchFor([row], scores));
  expect(report.rows[0]).toMatchObject({ criticalControlsEvaluated: true, criticalControlsPass: false });
  expect(report.summary.criticalFailures).toBe(1);
  expect(report.status).toBe('FAIL');
});

it('preserves timeout retry and allowance failures as explicit ineligible rows', () => {
  const row = testCase('quality-ineligible', true);
  const input = batchFor([row]);
  input.executions[0]!.execution = 'TIMEOUT';
  input.executions[0]!.taskRetries = 1;
  input.executions[0]!.grossTokens = 190_000;
  input.executions[1]!.grossTokens = 20_000;
  const report = scoreQualityBatch(input);
  expect(report.rows).toHaveLength(1);
  expect(report.rows[0]?.eligible).toBe(false);
  expect(report.rows[0]?.ineligibilityReasons.join('; ')).toContain('candidate execution TIMEOUT');
  expect(report.rows[0]?.ineligibilityReasons.join('; ')).toContain('candidate task retry after freeze');
  expect(report.rows[0]?.ineligibilityReasons.join('; ')).toContain('pair gross-token allowance exceeded');
  expect(report.status).toBe('FAIL');
});

it('rejects structurally unblinded duplicate reviewer evidence', () => {
  const row = testCase('quality-duplicate-reviewer', false);
  const scores = passingScores(row);
  scores[1] = { ...scores[1]!, reviewerDigest: scores[0]!.reviewerDigest };
  const report = scoreQualityBatch(batchFor([row], scores));
  expect(report.rows[0]?.eligible).toBe(false);
  expect(report.rows[0]?.ineligibilityReasons.join('; ')).toContain('duplicate independent reviewer');
});

it('rejects non-distinct sealed arm mappings structurally', () => {
  const row = testCase('quality-invalid-mapping', false);
  const input = batchFor([row]);
  input.mappings[0] = { ...input.mappings[0]!, mapping: { A: 'candidate', B: 'candidate' } };
  expect(() => scoreQualityBatch(input)).toThrow();
});

it('rejects score evidence that does not belong to a frozen case', () => {
  const row = testCase('quality-known', false);
  const stray = testCase('quality-stray', false);
  const input = batchFor([row]);
  input.scores.push(...passingScores(stray));
  expect(() => scoreQualityBatch(input)).toThrow('unknown case keys');
});

it('rejects reviewer evidence that does not match the sealed blind package', () => {
  const row = testCase('quality-wrong-evidence', false);
  const input = batchFor([row]);
  input.scores[0] = { ...input.scores[0]!, evidenceDigest: hex('wrong-evidence') };
  const report = scoreQualityBatch(input);
  expect(report.rows[0]?.eligible).toBe(false);
  expect(report.rows[0]?.ineligibilityReasons.join('; ')).toContain('score evidence digest does not match the sealed blind package');
});

it('produces the same receipt for semantically identical shuffled input rows', () => {
  const rows = [testCase('quality-order-small', false), testCase('quality-order-large', true)];
  const input = batchFor(rows);
  const shuffled = batchFor(rows);
  shuffled.cases.reverse();
  shuffled.scores.reverse();
  shuffled.mappings.reverse();
  shuffled.executions.reverse();
  expect(scoreQualityBatch(shuffled).reportDigest).toBe(scoreQualityBatch(input).reportDigest);
});

it('marks execution artifact digest mismatches ineligible', () => {
  const row = testCase('quality-artifact-mismatch', false);
  const input = batchFor([row]);
  input.executions[0]!.artifactDigest = hex('wrong-artifact');
  const report = scoreQualityBatch(input);
  expect(report.rows[0]?.eligible).toBe(false);
  expect(report.rows[0]?.ineligibilityReasons.join('; ')).toContain('artifact digest does not match the sealed blind package');
});

function scoresForDifference(row: QualityCase, difference: number) {
  const high = dims(36, 22, 18, 14);
  const low = { ...high, correctness: high.correctness - difference };
  return [
    score(row, 'A', `${row.caseId}-${row.repetition}-r1`, high),
    score(row, 'A', `${row.caseId}-${row.repetition}-r2`, high),
    score(row, 'B', `${row.caseId}-${row.repetition}-r3`, low),
    score(row, 'B', `${row.caseId}-${row.repetition}-r4`, low),
  ];
}

it('weights the point estimate by task cluster rather than repetition count', () => {
  const first = testCase('quality-weighted', false);
  const second = { ...first, pairId: 'pair-quality-weighted-2', repetition: 2 };
  const flat = testCase('quality-weighted-flat', false);
  const input = batchFor([first, second, flat], [
    ...scoresForDifference(first, 8), ...scoresForDifference(second, 8), ...scoresForDifference(flat, 0),
  ]);
  const report = scoreQualityBatch(input);
  expect(report.summary.overall.rows).toBe(3);
  expect(report.summary.overall.clusters).toBe(2);
  expect(report.summary.overall.pointDifference).toBe(4);
});

it('keeps the overall bootstrap independent of larger-task labels', () => {
  const rows = [testCase('quality-stream-one', false), testCase('quality-stream-two', false), testCase('quality-stream-three', false)];
  const relabeled = rows.map((row, index) => ({ ...row, largerTask: index !== 0 }));
  const overallOnly = scoreQualityBatch(batchFor(rows));
  const mixed = scoreQualityBatch(batchFor(relabeled));
  expect(mixed.summary.overall.ci95).toEqual(overallOnly.summary.overall.ci95);
});

it('bootstraps the larger-task slice by resampling only larger-task clusters', () => {
  const smallRows = [testCase('quality-strat-small-one', false), testCase('quality-strat-small-two', false), testCase('quality-strat-small-three', false)];
  const largeRows = [testCase('quality-strat-large-one', true), testCase('quality-strat-large-two', true)];
  const mixed = scoreQualityBatch(batchFor([...smallRows, ...largeRows]));
  const largeOnly = scoreQualityBatch(batchFor(largeRows));
  expect(mixed.summary.largerTask.clusters).toBe(2);
  expect(mixed.summary.largerTask.ci95).not.toBeNull();
  expect(mixed.summary.largerTask.ci95).toEqual(largeOnly.summary.overall.ci95);
});

it('does not clear a confidence gate with only one independent larger-task cluster', () => {
  const rows = [testCase('quality-one-small', false), testCase('quality-one-large', true)];
  const report = scoreQualityBatch(batchFor(rows));
  expect(report.summary.largerTask.rows).toBe(1);
  expect(report.summary.largerTask.clusters).toBe(1);
  expect(report.summary.largerTask.ci95).toBeNull();
  expect(report.summary.largerTask.meetsFivePointImprovement).toBe(false);
  expect(report.status).toBe('FAIL');
});

it('preserves duplicate execution receipts instead of overwriting failure evidence', () => {
  const row = testCase('quality-duplicate-execution', false);
  const input = batchFor([row]);
  input.executions.push({ ...input.executions[0]!, execution: 'TIMEOUT' });
  const report = scoreQualityBatch(input);
  expect(report.rows[0]?.eligible).toBe(false);
  expect(report.rows[0]?.executions).toHaveLength(3);
  expect(report.rows[0]?.executions.some(execution => execution.execution === 'TIMEOUT')).toBe(true);
});

it('does not fail an exact five-point gain because of floating-point rounding', () => {
  const repetitions = (base: QualityCase, count: number) => Array.from({ length: count }, (_, index) => ({
    ...base, pairId: `${base.pairId}-${index + 1}`, repetition: index + 1,
  }));
  const single = testCase('quality-rounding-1single', false);
  const highCluster = repetitions(testCase('quality-rounding-2high', false), 3);
  const lowCluster = repetitions(testCase('quality-rounding-3low', false), 3);
  const rows = [single, ...highCluster, ...lowCluster];
  const differences = new Map<QualityCase, number>([
    [single, 4], [highCluster[0]!, 7], [highCluster[1]!, 7], [highCluster[2]!, 8],
    [lowCluster[0]!, 3], [lowCluster[1]!, 4], [lowCluster[2]!, 4],
  ]);
  const input = batchFor(rows, rows.flatMap(row => scoresForDifference(row, differences.get(row)!)));
  const report = scoreQualityBatch(input);
  expect(report.summary.overall.clusters).toBe(3);
  expect(report.summary.overall.pointDifference).toBeLessThan(5);
  expect(report.summary.overall.pointDifference).toBeGreaterThan(4.999999999999);
  expect(report.summary.overall.meetsFivePointImprovement).toBe(true);
});
