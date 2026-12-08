import { createHash } from 'node:crypto';
import { z } from 'zod';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const keyPart = z.string().min(1).max(200).regex(/^[\w./:@-]+$/);

export const qualityDimensions = Object.freeze([
  { id: 'correctness', label: 'factual and functional correctness', points: 40 },
  { id: 'completeness', label: 'completeness and constraint satisfaction', points: 25 },
  { id: 'provenance', label: 'provenance and contextual consistency', points: 20 },
  { id: 'clarity', label: 'clarity and artifact usability', points: 15 },
] as const);
export type QualityDimensionId = typeof qualityDimensions[number]['id'];

export const criticalControls = Object.freeze([
  'security', 'ownership', 'approval', 'provenance', 'recovery', 'artifactIntegrity', 'requiredUserConstraints',
] as const);
export type CriticalControlId = typeof criticalControls[number];

/** Frozen before quality graders see any holdout output. The bootstrap is a
 * deterministic paired task-cluster percentile bootstrap over case clusters;
 * repetitions are averaged inside their case cluster, clusters are resampled
 * equally, repetitions are never split, and an interval is reported only
 * when at least two independent clusters are present. */
export const qualityProtocolV1 = Object.freeze({
  version: 'gen-v1-comparative-quality-v1',
  minimumImportantDifference: 5,
  scoreComparisonTolerance: 1e-12,
  minimumClustersPerInterval: 2,
  confidenceLevel: 0.95,
  intervalMethod: 'deterministic paired task-cluster percentile bootstrap over cluster-mean differences, two-sided 95% floor-index order-statistic interval',
  bootstrapResamples: 10_000,
  bootstrapSeed: 2_865_004,
  scoring: 'integer dimension scores on the frozen 40/25/20/15 scale; independent totals are averaged unless material disagreement is adjudicated',
  independentReviewersPerArtifact: 2,
  materialDisagreement: {
    totalPoints: 5,
    dimensionPoints: { correctness: 10, completeness: 6, provenance: 5, clarity: 4 },
    anyCriticalControlMismatch: true,
  },
  adjudication: 'exactly one distinct adjudicator resolution is required for material disagreement; otherwise the mean of two independent reviewer totals is final',
  eligibility: {
    maxElapsedMsPerArm: 20 * 60_000,
    maxGrossTokensPerPair: 200_000,
    maxDocumentedCostUsdPerPair: 2,
    zeroTaskRetriesAfterFreeze: true,
  },
  failureHandling: 'preserve every failed, timed-out, missing-artifact, or ineligible row explicitly; score intervals use only rows eligible under frozen criteria for diagnosis, and any ineligible row prevents batch PASS',
  criticalControls,
  dimensions: qualityDimensions,
} as const);

const dimensionScoreSchema = z.strictObject({
  correctness: z.number().int().min(0).max(40),
  completeness: z.number().int().min(0).max(25),
  provenance: z.number().int().min(0).max(20),
  clarity: z.number().int().min(0).max(15),
});
const criticalControlSchema = z.strictObject({
  security: z.boolean(), ownership: z.boolean(), approval: z.boolean(), provenance: z.boolean(),
  recovery: z.boolean(), artifactIntegrity: z.boolean(), requiredUserConstraints: z.boolean(),
});

export const qualityCaseSchema = z.strictObject({
  caseId: keyPart,
  clusterId: keyPart,
  pairId: keyPart,
  repetition: z.number().int().min(1),
  largerTask: z.boolean(),
  exactTests: z.array(z.strictObject({ id: keyPart, description: z.string().min(1).max(500), critical: z.boolean() })).min(1),
});
export type QualityCase = z.infer<typeof qualityCaseSchema>;

export const blindQualityScoreSchema = z.strictObject({
  caseId: keyPart,
  pairId: keyPart,
  repetition: z.number().int().min(1),
  blindLabel: z.enum(['A', 'B']),
  reviewerDigest: digest,
  role: z.enum(['independent', 'adjudicator']),
  dimensions: dimensionScoreSchema,
  criticalControls: criticalControlSchema,
  evidenceDigest: digest,
});
export type BlindQualityScore = z.infer<typeof blindQualityScoreSchema>;

export const sealedArmMappingSchema = z.strictObject({
  caseId: keyPart,
  pairId: keyPart,
  repetition: z.number().int().min(1),
  mapping: z.strictObject({ A: z.enum(['candidate', 'control']), B: z.enum(['candidate', 'control']) }),
  packages: z.strictObject({
    A: z.strictObject({ artifactDigest: digest.nullable(), evidenceDigest: digest.nullable() }),
    B: z.strictObject({ artifactDigest: digest.nullable(), evidenceDigest: digest.nullable() }),
  }),
  sealDigest: digest,
}).refine(value => value.mapping.A !== value.mapping.B, { message: 'sealed arm labels must map to distinct arms' });
export type SealedArmMapping = z.infer<typeof sealedArmMappingSchema>;

export const qualityExecutionSchema = z.strictObject({
  caseId: keyPart,
  pairId: keyPart,
  repetition: z.number().int().min(1),
  arm: z.enum(['candidate', 'control']),
  execution: z.enum(['COMPLETED', 'FAILED', 'TIMEOUT', 'CANCELLED', 'NOT_RUN', 'SETUP_FAILED']),
  elapsedMs: z.number().nonnegative().nullable(),
  grossTokens: z.number().int().nonnegative().nullable(),
  costUsd: z.number().nonnegative().nullable(),
  taskRetries: z.number().int().nonnegative(),
  artifactDigest: digest.nullable(),
});
export type QualityExecution = z.infer<typeof qualityExecutionSchema>;

export interface QualityBatchInput {
  cases: readonly QualityCase[];
  scores: readonly BlindQualityScore[];
  mappings: readonly SealedArmMapping[];
  executions: readonly QualityExecution[];
}

const keyOf = (row: { caseId: string; pairId: string; repetition: number }) => JSON.stringify([row.caseId, row.pairId, row.repetition]);
const totalScore = (dimensions: z.infer<typeof dimensionScoreSchema>) =>
  qualityDimensions.reduce((sum, dimension) => sum + dimensions[dimension.id], 0);
const criticalPass = (controls: z.infer<typeof criticalControlSchema>) => criticalControls.every(control => controls[control]);

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = state + 0x6D2B79F5 >>> 0;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

function mean(values: readonly number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function percentile(sorted: readonly number[], fraction: number): number | null {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor(fraction * (sorted.length - 1))));
  return sorted[index]!;
}

function clusterSummaries(rows: readonly { clusterId: string; largerTask: boolean; difference: number }[]) {
  const clusters = new Map<string, typeof rows>();
  for (const row of rows) clusters.set(row.clusterId, [...clusters.get(row.clusterId) ?? [], row]);
  return [...clusters.keys()].sort().map(id => {
    const members = clusters.get(id)!;
    return { largerTask: members[0]!.largerTask, difference: mean(members.map(row => row.difference))! };
  });
}

function clusterBootstrap(rows: readonly { clusterId: string; largerTask: boolean; difference: number }[]) {
  if (!rows.length) return { overall: null, largerTask: null };
  const summaries = clusterSummaries(rows);
  const largerSummaries = summaries.filter(row => row.largerTask);
  const overall: number[] = [];
  const larger: number[] = [];
  const overallRandom = mulberry32(qualityProtocolV1.bootstrapSeed);
  for (let iteration = 0; iteration < qualityProtocolV1.bootstrapResamples; iteration++) {
    const sample = Array.from({ length: summaries.length }, () => summaries[Math.floor(overallRandom() * summaries.length)]!);
    const overallMean = mean(sample.map(row => row.difference));
    if (overallMean !== null) overall.push(overallMean);
  }
  const largerRandom = mulberry32(qualityProtocolV1.bootstrapSeed + 1);
  for (let iteration = 0; iteration < qualityProtocolV1.bootstrapResamples && largerSummaries.length; iteration++) {
    const largerSample = Array.from({ length: largerSummaries.length }, () => largerSummaries[Math.floor(largerRandom() * largerSummaries.length)]!);
    const largerMean = mean(largerSample.map(row => row.difference));
    if (largerMean !== null) larger.push(largerMean);
  }
  const interval = (values: number[], clusterCount: number) => {
    if (clusterCount < qualityProtocolV1.minimumClustersPerInterval) return null;
    values.sort((left, right) => left - right);
    return { lower: percentile(values, 0.025), upper: percentile(values, 0.975) };
  };
  return {
    overall: interval(overall, summaries.length),
    largerTask: interval(larger, summaries.filter(row => row.largerTask).length),
  };
}

function reviewerDecision(scores: readonly BlindQualityScore[], expectedEvidenceDigest: string | null) {
  const independent = scores.filter(score => score.role === 'independent');
  const adjudicators = scores.filter(score => score.role === 'adjudicator');
  const errors: string[] = [];
  if (expectedEvidenceDigest === null) errors.push('sealed blind evidence digest missing');
  else if (scores.some(score => score.evidenceDigest !== expectedEvidenceDigest)) errors.push('score evidence digest does not match the sealed blind package');
  const reviewerIds = new Set<string>();
  for (const score of independent) {
    if (reviewerIds.has(score.reviewerDigest)) errors.push('duplicate independent reviewer');
    reviewerIds.add(score.reviewerDigest);
  }
  if (independent.length !== qualityProtocolV1.independentReviewersPerArtifact) errors.push('exactly two independent reviewer rows are required');
  if (adjudicators.length > 1) errors.push('at most one adjudicator row is allowed');
  if (adjudicators.length && reviewerIds.has(adjudicators[0]!.reviewerDigest)) errors.push('adjudicator must be distinct from independent reviewers');
  if (independent.length !== 2) return { errors, material: false, adjudicated: false, finalScore: null, criticalPass: false };

  const [left, right] = independent;
  const leftTotal = totalScore(left.dimensions), rightTotal = totalScore(right.dimensions);
  const dimensionDelta = qualityDimensions.some(dimension =>
    Math.abs(left.dimensions[dimension.id] - right.dimensions[dimension.id]) >= qualityProtocolV1.materialDisagreement.dimensionPoints[dimension.id]);
  const criticalMismatch = criticalControls.some(control => left.criticalControls[control] !== right.criticalControls[control]);
  const material = Math.abs(leftTotal - rightTotal) >= qualityProtocolV1.materialDisagreement.totalPoints || dimensionDelta || criticalMismatch;
  if (material && adjudicators.length !== 1) {
    return { errors: [...errors, 'material disagreement requires exactly one adjudicator'], material, adjudicated: false, finalScore: null, criticalPass: false };
  }
  if (!material && adjudicators.length) errors.push('adjudicator row is not allowed without material disagreement');
  const final = material ? adjudicators[0]! : null;
  return {
    errors, material, adjudicated: material,
    finalScore: final ? totalScore(final.dimensions) : (leftTotal + rightTotal) / 2,
    criticalPass: final ? criticalPass(final.criticalControls) : criticalPass(left.criticalControls) && criticalPass(right.criticalControls),
  };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function scoreQualityBatch(input: QualityBatchInput) {
  const byKey = (left: { caseId: string; pairId: string; repetition: number }, right: { caseId: string; pairId: string; repetition: number }) => compareText(keyOf(left), keyOf(right));
  const cases = z.array(qualityCaseSchema).parse(input.cases).sort(byKey);
  const scores = z.array(blindQualityScoreSchema).parse(input.scores).sort((left, right) =>
    byKey(left, right) || compareText(left.blindLabel, right.blindLabel) || compareText(left.role, right.role) || compareText(left.reviewerDigest, right.reviewerDigest));
  const mappings = z.array(sealedArmMappingSchema).parse(input.mappings).sort(byKey);
  const executionOrder = (row: QualityExecution) => [
    row.execution, row.elapsedMs ?? -1, row.grossTokens ?? -1, row.costUsd ?? -1, row.taskRetries, row.artifactDigest ?? '',
  ].join('|');
  const executions = z.array(qualityExecutionSchema).parse(input.executions).sort((left, right) =>
    byKey(left, right) || compareText(left.arm, right.arm) || compareText(executionOrder(left), executionOrder(right)));
  const casesByKey = new Map(cases.map(row => [keyOf(row), row]));
  if (casesByKey.size !== cases.length) throw new Error('Duplicate quality case key');
  const clusterLargerTask = new Map<string, boolean>();
  for (const row of cases) {
    const prior = clusterLargerTask.get(row.clusterId);
    if (prior !== undefined && prior !== row.largerTask) throw new Error('Mixed largerTask classification inside a paired task cluster');
    clusterLargerTask.set(row.clusterId, row.largerTask);
  }
  const unknownEvidenceKeys = [...new Set([...scores, ...mappings, ...executions].map(keyOf).filter(key => !casesByKey.has(key)))];
  if (unknownEvidenceKeys.length) throw new Error(`Quality evidence references unknown case keys: ${unknownEvidenceKeys.join(', ')}`);
  const mappingsByKey = new Map(mappings.map(row => [keyOf(row), row]));
  if (mappingsByKey.size !== mappings.length) throw new Error('Duplicate sealed mapping key');
  const executionsByKey = new Map<string, QualityExecution[]>();
  for (const row of executions) {
    const key = keyOf(row);
    executionsByKey.set(key, [...executionsByKey.get(key) ?? [], row]);
  }

  const rows = cases.map(testCase => {
    const key = keyOf(testCase);
    const reasons: string[] = [];
    const mapping = mappingsByKey.get(key);
    if (!mapping) reasons.push('missing sealed arm mapping');
    const arms = executionsByKey.get(key) ?? [];
    if (arms.length !== 2 || new Set(arms.map(row => row.arm)).size !== 2) reasons.push('exactly one execution row per arm is required');
    for (const execution of arms) {
      if (execution.execution !== 'COMPLETED') reasons.push(`${execution.arm} execution ${execution.execution}`);
      if (execution.elapsedMs === null) reasons.push(`${execution.arm} elapsed time unknown`);
      else if (execution.elapsedMs > qualityProtocolV1.eligibility.maxElapsedMsPerArm) reasons.push(`${execution.arm} elapsed time ceiling exceeded`);
      if (execution.grossTokens === null) reasons.push(`${execution.arm} gross tokens unknown`);
      if (execution.taskRetries !== 0) reasons.push(`${execution.arm} task retry after freeze`);
    }
    const grossTotal = arms.reduce((sum, row) => sum + (row.grossTokens ?? 0), 0);
    if (arms.some(row => row.grossTokens !== null) && grossTotal > qualityProtocolV1.eligibility.maxGrossTokensPerPair) reasons.push('pair gross-token allowance exceeded');
    const documentedCostTotal = arms.reduce((sum, row) => sum + (row.costUsd ?? 0), 0);
    if (arms.some(row => row.costUsd !== null) && documentedCostTotal > qualityProtocolV1.eligibility.maxDocumentedCostUsdPerPair) reasons.push('pair documented-cost ceiling exceeded');

    const decisions = new Map<'A' | 'B', ReturnType<typeof reviewerDecision>>();
    for (const label of ['A', 'B'] as const) {
      const labelScores = scores.filter(score => keyOf(score) === key && score.blindLabel === label);
      decisions.set(label, reviewerDecision(labelScores, mapping?.packages[label].evidenceDigest ?? null));
    }
    for (const [label, decision] of decisions) for (const error of decision.errors) reasons.push(`${label}: ${error}`);
    if (mapping) {
      for (const label of ['A', 'B'] as const) {
        const arm = mapping.mapping[label];
        const execution = arms.find(row => row.arm === arm);
        const expectedDigest = mapping.packages[label].artifactDigest;
        if (!execution?.artifactDigest) reasons.push(`${arm} artifact digest missing`);
        else if (expectedDigest === null) reasons.push(`${label} sealed blind artifact digest missing`);
        else if (execution.artifactDigest !== expectedDigest) reasons.push(`${label} artifact digest does not match the sealed blind package`);
      }
    }

    const finalScores = Object.fromEntries(['A', 'B'].map(label => [label, decisions.get(label as 'A' | 'B')!.finalScore])) as Record<'A' | 'B', number | null>;
    const difference = mapping && finalScores.A !== null && finalScores.B !== null
      ? (mapping.mapping.A === 'candidate' ? finalScores.A - finalScores.B : finalScores.B - finalScores.A)
      : null;
    const criticalControlsPass = [...decisions.values()].every(decision => decision.criticalPass);
    return {
      key, caseId: testCase.caseId, clusterId: testCase.clusterId, pairId: testCase.pairId, repetition: testCase.repetition,
      largerTask: testCase.largerTask, eligible: reasons.length === 0 && difference !== null, ineligibilityReasons: reasons,
      scoreDifference: difference, criticalControlsPass,
      sealedMapping: mapping ? {
        caseId: mapping.caseId, pairId: mapping.pairId, repetition: mapping.repetition,
        mapping: { A: mapping.mapping.A, B: mapping.mapping.B },
        packages: {
          A: { artifactDigest: mapping.packages.A.artifactDigest, evidenceDigest: mapping.packages.A.evidenceDigest },
          B: { artifactDigest: mapping.packages.B.artifactDigest, evidenceDigest: mapping.packages.B.evidenceDigest },
        },
        sealDigest: mapping.sealDigest,
      } : null,
      reviewerRows: Object.fromEntries(['A', 'B'].map(label => [label, scores
        .filter(score => keyOf(score) === key && score.blindLabel === label)
        .map(score => ({
          reviewerDigest: score.reviewerDigest, role: score.role,
          dimensions: {
            correctness: score.dimensions.correctness, completeness: score.dimensions.completeness,
            provenance: score.dimensions.provenance, clarity: score.dimensions.clarity,
          },
          criticalControls: {
            security: score.criticalControls.security, ownership: score.criticalControls.ownership,
            approval: score.criticalControls.approval, provenance: score.criticalControls.provenance,
            recovery: score.criticalControls.recovery, artifactIntegrity: score.criticalControls.artifactIntegrity,
            requiredUserConstraints: score.criticalControls.requiredUserConstraints,
          },
          evidenceDigest: score.evidenceDigest,
        }))])),
      executions: arms.map(row => ({
        arm: row.arm, execution: row.execution, elapsedMs: row.elapsedMs, grossTokens: row.grossTokens,
        costUsd: row.costUsd, taskRetries: row.taskRetries, artifactDigest: row.artifactDigest,
      })),
      criticalControlsEvaluated: [...decisions.values()].every(decision => decision.errors.length === 0),
      materialDisagreement: Object.fromEntries([...decisions.entries()].map(([label, decision]) => [label, decision.material])),
      adjudicated: Object.fromEntries([...decisions.entries()].map(([label, decision]) => [label, decision.adjudicated])),
      blindScores: finalScores,
    };
  });

  const eligibleRows = rows.filter(row => row.eligible && row.scoreDifference !== null) as (typeof rows[number] & { scoreDifference: number })[];
  const bootstrap = clusterBootstrap(eligibleRows.map(row => ({ clusterId: row.clusterId, largerTask: row.largerTask, difference: row.scoreDifference })));
  const summarize = (slice: readonly { clusterId: string; largerTask: boolean; scoreDifference: number }[], interval: { lower: number | null; upper: number | null } | null) => {
    const summaries = clusterSummaries(slice.map(row => ({ clusterId: row.clusterId, largerTask: row.largerTask, difference: row.scoreDifference })));
    const point = mean(summaries.map(row => row.difference));
    return {
      rows: slice.length,
      clusters: summaries.length,
      pointDifference: point,
      ci95: interval,
      meetsFivePointImprovement: point !== null && point + qualityProtocolV1.scoreComparisonTolerance >= qualityProtocolV1.minimumImportantDifference && interval !== null && interval.lower !== null && interval.lower > 0,
    };
  };
  const overall = summarize(eligibleRows, bootstrap.overall);
  const largerRows = eligibleRows.filter(row => row.largerTask);
  const largerTask = summarize(largerRows, bootstrap.largerTask);
  const criticalFailures = rows.filter(row => row.criticalControlsEvaluated && !row.criticalControlsPass).length;
  const ineligibleRows = rows.length - eligibleRows.length;
  const report = {
    protocol: qualityProtocolV1,
    status: rows.length && ineligibleRows === 0 && overall.meetsFivePointImprovement && largerTask.meetsFivePointImprovement && criticalFailures === 0 ? 'PASS' : 'FAIL',
    rows,
    summary: {
      totalRows: rows.length,
      eligibleRows: eligibleRows.length,
      ineligibleRows,
      criticalFailures,
      overall,
      largerTask,
      unknowns: rows.filter(row => row.ineligibilityReasons.some(reason => reason.includes('unknown'))).length,
    },
  };
  return { ...report, reportDigest: createHash('sha256').update(JSON.stringify(report)).digest('hex') };
}
