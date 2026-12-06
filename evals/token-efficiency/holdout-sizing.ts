import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const keyPart = z.string().min(1).max(200).regex(/^[\w./:@-]+$/);
const nonnegative = z.number().finite().nonnegative();

/** Aggregate gross provider tokens and independently verified successes across
 * every repetition in one paired screening task cluster. Unknown rows must be
 * preserved elsewhere and excluded before this sealed input is constructed. */
export const tokenClusterSchema = z.strictObject({
  clusterId: keyPart,
  baselineTokens: nonnegative,
  baselineSuccesses: nonnegative,
  candidateTokens: nonnegative,
  candidateSuccesses: nonnegative,
});
export type TokenCluster = z.infer<typeof tokenClusterSchema>;

/** Candidate-minus-control cluster-mean quality difference on the frozen
 * 100-point scale; larger-slice membership is fixed before grader reveal. */
export const qualityClusterSchema = z.strictObject({
  clusterId: keyPart,
  difference: z.number().finite(),
  largerTask: z.boolean(),
});
export type QualityCluster = z.infer<typeof qualityClusterSchema>;

export const holdoutSizingInputSchema = z.strictObject({
  version: z.literal(1),
  screeningDigest: z.string().regex(/^[a-f0-9]{64}$/),
  tokenClusters: z.array(tokenClusterSchema).min(2),
  qualityClusters: z.array(qualityClusterSchema).default([]),
  assumptions: z.strictObject({
    confidence: z.number().gt(0.5).lt(1),
    power: z.number().gt(0.5).lt(1),
    varianceInflation: z.number().finite().min(1),
    token: z.strictObject({
      upperBoundRatio: z.number().finite().gt(0),
      assumedTrueRatio: z.number().finite().gt(0),
      boundaryRatio: z.number().finite().gt(0),
    }),
    quality: z.strictObject({ minimumImportantDifference: z.number().finite().positive() }),
    largerTaskShare: z.number().finite().gt(0).lte(1).nullable(),
  }),
});
export type HoldoutSizingInput = z.infer<typeof holdoutSizingInputSchema>;

/** Frozen conservative profile for the first #2865 sizing pass. Callers still
 * supply it explicitly in the sealed input; the object only prevents drift. */
export const standardHoldoutSizingAssumptions = Object.freeze({
  confidence: 0.95,
  power: 0.9,
  varianceInflation: 1.25,
  token: Object.freeze({ upperBoundRatio: 1, assumedTrueRatio: 0.85, boundaryRatio: 0.9 }),
  quality: Object.freeze({ minimumImportantDifference: 5 }),
});

// Acklam inverse-normal approximation plus one Halley refinement. This is a
// deterministic planning aid, not the final confirmatory interval method.
function inverseStandardNormal(probability: number): number {
  if (!(probability > 0 && probability < 1)) throw new Error('Probability must be inside (0,1)');
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lower = 0.02425, upper = 1 - lower;
  let x: number;
  if (probability < lower) {
    const q = Math.sqrt(-2 * Math.log(probability));
    x = (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  } else if (probability <= upper) {
    const q = probability - 0.5, r = q * q;
    x = (((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q /
      (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - probability));
    x = -(((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  const normalPdf = Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
  const normalCdf = 0.5 * (1 + erf(x / Math.SQRT2));
  return x - (normalCdf - probability) / normalPdf;
}

function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const value = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return sign * value;
}

function mean(values: readonly number[]): number {
  if (!values.length) throw new Error('Cannot average an empty cluster population');
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sampleVariance(values: readonly number[]): number | null {
  if (values.length < 2) return null;
  const center = mean(values);
  return values.reduce((sum, value) => sum + (value - center) ** 2, 0) / (values.length - 1);
}

function requiredClusters(effect: number, variance: number | null, confidence: number, power: number, inflation: number): number | null {
  if (variance === null || !(effect > 0)) return null;
  if (variance === 0) return 2;
  const zConfidence = inverseStandardNormal((1 + confidence) / 2);
  const zPower = inverseStandardNormal(power);
  return Math.max(2, Math.ceil(((zConfidence + zPower) ** 2 * variance * inflation) / (effect ** 2)));
}

function duplicateIds(rows: readonly { clusterId: string }[]): string[] {
  const seen = new Set<string>(), duplicates = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.clusterId)) duplicates.add(row.clusterId);
    seen.add(row.clusterId);
  }
  return [...duplicates].sort();
}

function tokenSizing(clusters: readonly TokenCluster[], assumptions: HoldoutSizingInput['assumptions']) {
  const duplicates = duplicateIds(clusters);
  if (duplicates.length) throw new Error(`Duplicate token cluster IDs: ${duplicates.join(', ')}`);
  const keys = ['candidateTokens', 'candidateSuccesses', 'baselineTokens', 'baselineSuccesses'] as const;
  const means = Object.fromEntries(keys.map(key => [key, mean(clusters.map(row => row[key]))])) as Record<typeof keys[number], number>;
  if (means.candidateTokens <= 0 || means.candidateSuccesses <= 0 || means.baselineTokens <= 0 || means.baselineSuccesses <= 0)
    return {
      clusterCount: clusters.length,
      observedRatio: null,
      logRatioInfluenceVariance: null,
      conservativeVarianceInflation: assumptions.varianceInflation,
      assumedTrueRatio: assumptions.token.assumedTrueRatio,
      requiredClustersAtAssumedTrueRatio: null,
      boundaryRatio: assumptions.token.boundaryRatio,
      requiredClustersAtBoundaryRatio: null,
      requiredClusters: null,
      unavailable: 'aggregate token and success means must be positive; exact ratio sizing is unavailable',
    };
  const influence = clusters.map(row =>
    (row.candidateTokens - means.candidateTokens) / means.candidateTokens
    - (row.candidateSuccesses - means.candidateSuccesses) / means.candidateSuccesses
    - (row.baselineTokens - means.baselineTokens) / means.baselineTokens
    + (row.baselineSuccesses - means.baselineSuccesses) / means.baselineSuccesses);
  const variance = sampleVariance(influence);
  const observedRatio = (means.candidateTokens / means.candidateSuccesses) / (means.baselineTokens / means.baselineSuccesses);
  const sizeFor = (trueRatio: number) => {
    const effect = Math.log(assumptions.token.upperBoundRatio / trueRatio);
    return effect <= 0 ? null : requiredClusters(effect, variance, assumptions.confidence, assumptions.power, assumptions.varianceInflation);
  };
  const assumed = sizeFor(assumptions.token.assumedTrueRatio);
  const boundary = sizeFor(assumptions.token.boundaryRatio);
  return {
    clusterCount: clusters.length,
    observedRatio,
    logRatioInfluenceVariance: variance,
    conservativeVarianceInflation: assumptions.varianceInflation,
    assumedTrueRatio: assumptions.token.assumedTrueRatio,
    requiredClustersAtAssumedTrueRatio: assumed,
    boundaryRatio: assumptions.token.boundaryRatio,
    requiredClustersAtBoundaryRatio: boundary,
    requiredClusters: assumed !== null && boundary !== null ? Math.max(assumed, boundary) : null,
    unavailable: null,
  };
}

function qualitySlice(rows: readonly QualityCluster[], effect: number, assumptions: HoldoutSizingInput['assumptions']) {
  if (!rows.length) return { clusterCount: 0, meanDifference: null, differenceVariance: null, requiredClusters: null, unavailable: 'no quality-difference screening variance supplied' };
  if (rows.length < 2) return { clusterCount: rows.length, meanDifference: mean(rows.map(row => row.difference)), differenceVariance: null, requiredClusters: null, unavailable: 'at least two clusters are required' };
  const variance = sampleVariance(rows.map(row => row.difference));
  return {
    clusterCount: rows.length,
    meanDifference: mean(rows.map(row => row.difference)),
    differenceVariance: variance,
    requiredClusters: requiredClusters(effect, variance, assumptions.confidence, assumptions.power, assumptions.varianceInflation),
    unavailable: null,
  };
}

function qualitySizing(clusters: readonly QualityCluster[], assumptions: HoldoutSizingInput['assumptions']) {
  const duplicates = duplicateIds(clusters);
  if (duplicates.length) throw new Error(`Duplicate quality cluster IDs: ${duplicates.join(', ')}`);
  const effect = assumptions.quality.minimumImportantDifference;
  const overall = qualitySlice(clusters, effect, assumptions);
  const larger = qualitySlice(clusters.filter(row => row.largerTask), effect, assumptions);
  const largerTotal = larger.requiredClusters !== null && assumptions.largerTaskShare !== null
    ? Math.ceil(larger.requiredClusters / assumptions.largerTaskShare)
    : null;
  const required = Math.max(overall.requiredClusters ?? 0, largerTotal ?? 0) || null;
  const shareMissing = larger.requiredClusters !== null && assumptions.largerTaskShare === null;
  return {
    minimumImportantDifference: effect,
    overall,
    largerTask: { ...larger, largerTaskShare: assumptions.largerTaskShare, projectedTotalClustersAtShare: largerTotal },
    requiredClusters: required,
    incomplete: overall.requiredClusters === null || larger.requiredClusters === null || shareMissing || (assumptions.largerTaskShare !== null && largerTotal === null),
  };
}

export function sizeFinalHoldout(rawInput: unknown) {
  const input = holdoutSizingInputSchema.parse(rawInput);
  const token = tokenSizing(input.tokenClusters, input.assumptions);
  const quality = qualitySizing(input.qualityClusters, input.assumptions);
  const provisionalPairedTaskClusters = Math.max(token.requiredClusters ?? 0, quality.requiredClusters ?? 0) || null;
  const incompleteReasons: string[] = [];
  if (token.requiredClusters === null) incompleteReasons.push('token variance or effect input does not support a finite size');
  if (quality.incomplete) incompleteReasons.push('quality screening variance or larger-task sizing is incomplete');
  const requiredPairedTaskClusters = incompleteReasons.length ? null : provisionalPairedTaskClusters;
  const body = {
    schemaVersion: 1 as const,
    method: 'influence-function normal approximation for the paired log gross-tokens-per-verified-success ratio; normal approximation for paired cluster-mean quality differences; repetitions are aggregated inside clusters before sizing; variance is multiplied by the explicit conservative inflation factor',
    screeningDigest: input.screeningDigest,
    assumptions: input.assumptions,
    token,
    quality,
    provisionalPairedTaskClusters,
    requiredPairedTaskClusters,
    status: incompleteReasons.length ? 'HOLD_INPUT_INCOMPLETE' as const : 'HOLDOUT_SIZE_READY' as const,
    incompleteReasons,
    limitations: [
      'planning estimate only; it neither reveals nor executes the final holdout',
      'unknown screening rows are preserved separately and cannot be imputed here',
      'quality sizing is valid only when independent blind screening differences are supplied',
      'normal approximations are conservative planning aids, not the final confirmatory interval method',
    ],
  };
  return { ...body, sizingDigest: sha256(JSON.stringify(body)) };
}

export function assertDistinctSizingPaths(inputPath: string, outPath: string): void {
  const normalize = (path: string) => {
    const normalized = resolve(path).replaceAll('\\', '/');
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  };
  if (normalize(inputPath) === normalize(outPath)) throw new Error('Sizing output must not overwrite the sealed input');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const inputPath = args[args.indexOf('--input') + 1];
  const outPath = args[args.indexOf('--out') + 1];
  if (!inputPath || !outPath) throw new Error('Usage: tsx evals/token-efficiency/holdout-sizing.ts --input FILE --out FILE');
  assertDistinctSizingPaths(inputPath, outPath);
  const result = sizeFinalHoldout(JSON.parse(await readFile(resolve(inputPath), 'utf8')));
  await mkdir(dirname(resolve(outPath)), { recursive: true });
  await writeFile(resolve(outPath), JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ status: result.status, requiredPairedTaskClusters: result.requiredPairedTaskClusters, sizingDigest: result.sizingDigest }));
}
