import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { attemptUsageEvidenceV1Schema } from '../../packages/contracts/token-efficiency.ts';
import { cases, type TaskCase } from './cases.ts';
import { sha256, verifyManifest, type Manifest } from './runner.ts';

const jsonValue: z.ZodType<unknown> = z.json();
const captureSchema = z.strictObject({
  channel: z.enum(['artifact', 'filesystem', 'host', 'test', 'browser', 'review']),
  key: z.string().regex(/^[A-Za-z][A-Za-z0-9]*$/),
  value: jsonValue,
});
const evidenceSchema = z.strictObject({ captures: z.array(captureSchema), assistantText: z.string().optional() });
type Evidence = z.infer<typeof evidenceSchema>;

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const redactedUsageSchema = attemptUsageEvidenceV1Schema.pick({
  version: true, phase: true, attemptScope: true, dispatch: true, outcome: true, source: true,
  normalized: true, cost: true, usageComplete: true,
}).extend({ attemptDigest: digest });
const timestamp = z.iso.datetime();
const driverLabel = z.string().min(1).max(120).regex(/^[\w./:@-]+$/);
const recordedRowSchema = z.strictObject({
  slotId: z.string(),
  execution: z.enum(['SETUP_FAILED', 'FAILED', 'CANCELLED', 'TIMEOUT', 'ABANDONED', 'COMPLETED']),
  fixtureDigest: digest.optional(),
  harnessCommit: z.string().regex(/^[a-f0-9]{40}$/).optional(),
  evidence: evidenceSchema.optional(),
  usage: z.array(redactedUsageSchema).optional(),
  usageCoverage: z.enum(['complete', 'partial', 'unknown']).optional(),
  elapsedMs: z.number().nonnegative().optional(),
  startedAt: timestamp.optional(),
  firstPublicResponseAt: timestamp.nullable().optional(),
  settledAt: timestamp.nullable().optional(),
  stopAction: z.strictObject({
    requestedAt: timestamp,
    accepted: z.boolean(),
    settledWithinMs: z.number().nonnegative().nullable(),
  }).nullable().optional(),
  error: z.string().max(1000).optional(),
});
export const replayInputSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  manifestDigest: digest,
  evidenceClass: z.enum(['SYNTHETIC_OFFLINE', 'LIVE']),
  driver: driverLabel.optional(),
  modelId: driverLabel.optional(),
  thinkingLevel: driverLabel.optional(),
  arms: z.record(z.string(), z.strictObject({ hostStartRequestedAt: timestamp, hostReadyAt: timestamp })).optional(),
  components: z.record(z.string(), driverLabel).optional(),
  rows: z.array(recordedRowSchema),
  cacheReceipts: z.array(z.strictObject({ slotId: z.string().min(1).max(200), condition: z.enum(['cold', 'warm']), receipt: z.string().min(1).max(200) })).optional(),
  stopped: z.string().max(1000).nullable().optional(),
  cost: z.strictObject({ currency: z.string().regex(/^[A-Z]{3}$/), derivedTotal: z.number().nonnegative(), cap: z.number().nonnegative() }).optional(),
  usageTotals: z.strictObject({
    attempts: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    unresolvedCoverage: z.number().int().nonnegative(),
    unknown: z.boolean(),
  }).optional(),
  limitations: z.string().max(4000).optional(),
  splice: z.strictObject({
    digest,
    segments: z.number().int().positive(),
    failureSpendUsd: z.number().nonnegative(),
    unresolvedAttempts: z.number().int().nonnegative(),
  }).optional(),
});
type RecordedRow = z.infer<typeof recordedRowSchema>;

/**
 * Captures come from separate fixture validators, not assistant-authored claims.
 * LIVE rows are replayed as ledger evidence whose custody must be established by
 * the bounded driver and frozen manifest; replay validates shape and grading but
 * does not authenticate the operator, machine, account, or timestamp.
 */
export function verifyEvidence(task: TaskCase, evidence: Evidence): 'SUCCESS_VERIFIED' | 'UNVERIFIED' {
  const captures = evidenceSchema.parse(evidence).captures;
  return task.checks.every(check => {
    const matches = captures.filter(capture => capture.channel === check.channel && capture.key === check.key);
    return matches.length === 1 && isDeepStrictEqual(matches[0]!.value, check.expected);
  }) ? 'SUCCESS_VERIFIED' : 'UNVERIFIED';
}

function grade(task: TaskCase, row: RecordedRow | undefined) {
  if (!row) return 'NOT_RUN';
  if (row.execution !== 'COMPLETED') return row.execution;
  return row.evidence ? verifyEvidence(task, row.evidence) : 'UNVERIFIED';
}

function attemptCoverage(rows: readonly RecordedRow[], notRun: number) {
  let logicalSubtotal = 0;
  let logicalOverflow = false;
  let unresolved = notRun;
  let validStarts = 0;
  const observedAttempts = new Set<string>();
  for (const row of rows) {
    if (row.execution === 'SETUP_FAILED') {
      if (row.usage?.length) throw new Error('A setup failure cannot contain dispatched attempt usage');
      continue;
    }
    validStarts++;
    if (!row.usage?.length) {
      unresolved++;
      continue;
    }
    if (row.usageCoverage !== 'complete') unresolved++;
    for (const usage of row.usage) {
      if (observedAttempts.has(usage.attemptDigest)) throw new Error('Duplicate physical or unresolved usage receipt');
      observedAttempts.add(usage.attemptDigest);
      if (usage.dispatch === 'not_dispatched') continue;
      const { logicalInput, totalOutput } = usage.normalized;
      if (usage.dispatch !== 'dispatched' || usage.attemptScope !== 'physical_attempt' ||
        (usage.source !== 'provider_response' && usage.source !== 'sdk_per_request') ||
        logicalInput === null || totalOutput === null) {
        unresolved++;
      } else {
        const attemptTokens = logicalInput + totalOutput;
        const nextSubtotal = logicalSubtotal + attemptTokens;
        if (Number.isSafeInteger(attemptTokens) && Number.isSafeInteger(nextSubtotal)) logicalSubtotal = nextSubtotal;
        else {
          logicalOverflow = true;
          unresolved++;
        }
      }
    }
  }
  return { logicalSubtotal: logicalOverflow ? null : logicalSubtotal, logicalTokens: validStarts && !unresolved ? logicalSubtotal : null, unresolved };
}

export function replay(manifest: Manifest, input: unknown) {
  verifyManifest(manifest);
  if (typeof input !== 'object' || !input || !('manifestDigest' in input) || input.manifestDigest !== manifest.digest)
    throw new Error('The replay input does not match this manifest');
  const recording = replayInputSchema.parse(input);
  const scheduled = new Map(manifest.slots.map(slot => [slot.id, slot]));
  const rowBySlot = new Map<string, RecordedRow>();
  for (const row of recording.rows) {
    const slot = scheduled.get(row.slotId);
    if (!slot || rowBySlot.has(row.slotId)) throw new Error('Unexpected or duplicate replay slot');
    const expectedHead = manifest.options.config?.arms[slot.arm].commit ?? manifest.source.commit;
    if (row.execution !== 'SETUP_FAILED' && (row.fixtureDigest !== slot.fixtureDigest || row.harnessCommit !== expectedHead))
      throw new Error('Replay fixture or harness source does not match the scheduled arm');
    rowBySlot.set(row.slotId, row);
  }
  const taskById = new Map(cases.map(task => [task.id, task]));
  const slots = manifest.slots.map(slot => ({ ...slot, status: grade(taskById.get(slot.caseId)!, rowBySlot.get(slot.id)) }));
  const cacheBySlot = new Map<string, NonNullable<typeof recording.cacheReceipts>[number]>();
  for (const receipt of recording.cacheReceipts ?? []) {
    if (!scheduled.has(receipt.slotId) || cacheBySlot.has(receipt.slotId)) throw new Error('Unexpected or duplicate cache receipt');
    const row = rowBySlot.get(receipt.slotId);
    if (!row || row.execution === 'SETUP_FAILED') throw new Error('Cache receipt does not belong to a valid measured start');
    cacheBySlot.set(receipt.slotId, receipt);
  }
  const cacheProtocol = { verified: 0, unverified: 0, mismatched: 0 };
  if (recording.cacheReceipts) {
    for (const row of recording.rows) {
      if (row.execution === 'SETUP_FAILED') continue;
      const slot = scheduled.get(row.slotId)!;
      const receipt = cacheBySlot.get(row.slotId);
      const expected = slot.cache === 'cold' ? manifest.options.config?.cacheProtocol.coldReceipt : manifest.options.config?.cacheProtocol.warmupReceipt;
      if (!receipt || !expected || receipt.condition !== slot.cache) cacheProtocol.unverified++;
      else if (receipt.receipt === expected) cacheProtocol.verified++;
      else cacheProtocol.mismatched++;
    }
  }
  const setupFailures = recording.rows.filter(row => row.execution === 'SETUP_FAILED').length;
  const notRun = slots.length - recording.rows.length;
  const completePairs = slots.filter((slot, index) => index % 2 === 0 &&
    slot.status !== 'NOT_RUN' && slots[index + 1]!.status !== 'NOT_RUN').length;
  const validStarts = recording.rows.length - setupFailures;
  const status = !recording.rows.length ? 'MANIFEST_ONLY' : !validStarts ? 'SETUP_FAILED'
    : notRun || setupFailures ? 'PARTIAL' : 'EXECUTED';
  return {
    schemaVersion: 1,
    manifestDigest: manifest.digest,
    evidenceClass: recording.evidenceClass,
    status, completePairs, validStarts, setupFailures, notRun, slots,
    verifiedSuccesses: slots.filter(slot => slot.status === 'SUCCESS_VERIFIED').length,
    usage: attemptCoverage(recording.rows, notRun),
    cacheProtocol: recording.cacheReceipts ? cacheProtocol : null,
    splice: recording.splice ?? null,
    // Keep dispositions and sanitized counters without copying raw execution or assistant text.
    rows: recording.rows.map(({ evidence, ...row }) => ({ ...row, captures: evidence?.captures.map(capture => ({
      channel: capture.channel, key: capture.key,
    })) ?? [] })),
  };
}

const metricNames = ['logicalTokens', 'uncachedInput', 'cacheReadInput', 'cacheWriteInput', 'reportedCost', 'derivedCost', 'calls'] as const;
type Metric = typeof metricNames[number];
type Arm = 'baseline' | 'candidate';
type Sum = { known: number | null; unknown: number };
type Metrics = Record<Metric, Sum>;
type Slot = Manifest['slots'][number];
type SlotStatus = ReturnType<typeof replay>['slots'][number]['status'];
type UsageReceipt = NonNullable<RecordedRow['usage']>[number];
type UsageSlice = { usage?: UsageReceipt[]; usageCoverage?: RecordedRow['usageCoverage'] };
type PriceBasis = { currency: string; pricingVersion: string };

const allocationId = z.string().min(1).max(200);
const ablationRecordingSchema = replayInputSchema.extend({
  designDigest: digest,
  overheadCoverage: z.enum(['complete', 'partial', 'unknown']).default('unknown'),
  cacheReceipts: z.array(z.strictObject({ slotId: allocationId, condition: z.enum(['cold', 'warm']), receipt: allocationId })).default([]),
  overhead: z.array(z.strictObject({ id: allocationId, usage: z.array(redactedUsageSchema).optional(),
    usageCoverage: z.enum(['complete', 'partial', 'unknown']).optional() })).default([]),
});
const ablationDesignSchema = z.strictObject({
  manifestDigest: digest,
  flag: z.string().regex(/^[\w.-]+$/).nullable(),
  metric: z.enum(['logicalTokens', 'reportedCost', 'derivedCost']),
  approval: z.strictObject({ digest, minTaskClusters: z.number().int().min(2),
    maxQualityLoss: z.number().min(0).max(1), minImprovement: z.number().min(0).max(1) }).nullable(),
  overhead: z.array(z.strictObject({ id: allocationId, slotId: allocationId, phase: z.enum(['setup', 'warmup']) })).default([]),
});
type Design = z.infer<typeof ablationDesignSchema>;

/** Bind recorded synthetic rows to this exact declaration. A digest cannot
 * authenticate operator approval or establish when the declaration was made. */
export function ablationDesignDigest(design: unknown): string {
  return sha256(JSON.stringify(ablationDesignSchema.parse(design)));
}

const emptyMetrics = (): Metrics => Object.fromEntries(metricNames.map(metric => [metric, { known: 0, unknown: 0 }])) as Metrics;
const unavailableTotals = (metrics: Metrics) => {
  for (const metric of metricNames) metrics[metric].unknown++;
};
const validMetric = (metric: Metric, value: number) => metric === 'reportedCost' || metric === 'derivedCost'
  ? Number.isFinite(value) : Number.isSafeInteger(value);

function addMetric(metric: Metric, total: Sum, value: number | null, unknown = 0): void {
  total.unknown += unknown;
  if (value === null) { total.unknown++; return; }
  if (total.known === null) return;
  const sum = total.known + value;
  if (validMetric(metric, sum)) total.known = sum;
  else { total.known = null; total.unknown++; }
}

function accumulateUsage(metrics: Metrics, slice: UsageSlice, seen: Set<string>, price: PriceBasis | null): void {
  if (!slice.usage?.length || slice.usageCoverage !== 'complete') unavailableTotals(metrics);
  const ordered = [...(slice.usage ?? [])].sort((a, b) => a.attemptDigest < b.attemptDigest ? -1 : Number(a.attemptDigest > b.attemptDigest));
  for (const receipt of ordered) {
    if (seen.has(receipt.attemptDigest)) throw new Error('Duplicate attempt across task or overhead evidence');
    seen.add(receipt.attemptDigest);
    if (receipt.dispatch === 'not_dispatched') continue;
    const dispatched = receipt.attemptScope === 'physical_attempt' && receipt.dispatch === 'dispatched';
    const measured = dispatched && (receipt.source === 'provider_response' || receipt.source === 'sdk_per_request');
    const { logicalInput, totalOutput, uncachedInput, cacheReadInput, cacheWriteInput } = receipt.normalized;
    const logical = logicalInput === null || totalOutput === null ? null : logicalInput + totalOutput;
    const validCache = (value: number | null) => value !== null && logicalInput !== null && value <= logicalInput ? value : null;
    const { reported, reportedCurrency, derived, derivedCurrency, pricingVersion } = receipt.cost;
    const measures: Record<Metric, number | null> = {
      calls: dispatched ? 1 : null,
      logicalTokens: measured ? logical : null,
      uncachedInput: measured ? validCache(uncachedInput) : null,
      cacheReadInput: measured ? validCache(cacheReadInput) : null,
      cacheWriteInput: measured ? validCache(cacheWriteInput) : null,
      reportedCost: measured && price && reportedCurrency === price.currency ? reported : null,
      derivedCost: measured && price && derivedCurrency === price.currency && pricingVersion === price.pricingVersion ? derived : null,
    };
    for (const metric of metricNames) addMetric(metric, metrics[metric], measures[metric]);
  }
}

function criticalOutcome(task: TaskCase, evidence: Evidence | undefined): 'PASS' | 'FAILED' | 'UNKNOWN' {
  let missing = false;
  for (const check of task.checks.filter(item => item.critical)) {
    const captures = (evidence?.captures ?? []).filter(item => item.channel === check.channel && item.key === check.key);
    if (captures.length !== 1) { missing = true; continue; }
    if (!isDeepStrictEqual(captures[0]!.value, check.expected)) return 'FAILED';
  }
  return missing ? 'UNKNOWN' : 'PASS';
}

interface SlotEvidence {
  slot: Slot;
  status: SlotStatus;
  validStart: boolean;
  critical: ReturnType<typeof criticalOutcome> | null;
  cacheProtocol: 'verified' | 'unknown' | 'mismatch' | null;
  elapsedMs: number | undefined;
  hasOverhead: boolean;
  withoutOverhead: number | null;
  metrics: Metrics;
}

const percentile = (sorted: readonly number[], location: number): number | null =>
  sorted.length ? sorted[Math.floor((sorted.length - 1) * location)]! : null;

function armSummary(slots: readonly SlotEvidence[], metric: Design['metric']) {
  const totals = emptyMetrics();
  const before = { known: 0, unknown: 0 } as Sum;
  const starts = slots.filter(row => row.validStart);
  const elapsed = starts.flatMap(row => row.elapsedMs === undefined ? [] : [row.elapsedMs]).sort((a, b) => a - b);
  const successes = starts.filter(row => row.status === 'SUCCESS_VERIFIED').length;
  const captured = starts.length > 0 || slots.some(row => row.hasOverhead);
  for (const row of slots) {
    if (row.validStart) addMetric(metric, before, row.withoutOverhead);
    for (const key of metricNames) addMetric(key, totals[key], row.metrics[key].known, row.metrics[key].unknown);
  }
  const metrics = Object.fromEntries(metricNames.map(key => [key, { ...totals[key],
    total: captured && totals[key].unknown === 0 ? totals[key].known : null }])) as Record<Metric, Sum & { total: number | null }>;
  const primary = metrics[metric].total;
  return { validStarts: starts.length, verifiedSuccesses: successes, knownWithoutOverhead: before.known,
    criticalFailures: starts.filter(row => row.critical === 'FAILED').length,
    criticalUnknown: starts.filter(row => row.critical === 'UNKNOWN').length,
    latency: { knownSamples: elapsed.length, unavailableSamples: starts.length - elapsed.length,
      p50: percentile(elapsed, 0.5), p95: percentile(elapsed, 0.95) },
    perVerifiedSuccess: primary === null || !successes ? null : primary / successes, metrics };
}

type Pair = readonly [SlotEvidence, SlotEvidence];
type Cluster = { count: number; baselineSuccesses: number; candidateSuccesses: number; baselineResource: number | null; candidateResource: number | null };
const addResource = (metric: Design['metric'], a: number | null, b: number | null): number | null =>
  a === null || b === null || !validMetric(metric, a + b) ? null : a + b;

function summarizeClusters(clusters: readonly Cluster[], metric: Design['metric']) {
  const total: Cluster = { count: 0, baselineSuccesses: 0, candidateSuccesses: 0, baselineResource: 0, candidateResource: 0 };
  for (const item of clusters) {
    total.count += item.count;
    total.baselineSuccesses += item.baselineSuccesses;
    total.candidateSuccesses += item.candidateSuccesses;
    total.baselineResource = addResource(metric, total.baselineResource, item.baselineResource);
    total.candidateResource = addResource(metric, total.candidateResource, item.candidateResource);
  }
  const { count, baselineSuccesses, candidateSuccesses, baselineResource, candidateResource } = total;
  const ratio = baselineResource && baselineSuccesses && candidateSuccesses && candidateResource !== null
    ? (candidateResource / candidateSuccesses) / (baselineResource / baselineSuccesses) : null;
  return {
    successDifference: count ? (candidateSuccesses - baselineSuccesses) / count : null,
    ratio: Number.isFinite(ratio) ? ratio : null,
  };
}

function pairedStatistics(pairs: readonly Pair[], metric: Design['metric'], seed: number, resamples: number) {
  const byTask = new Map<string, Cluster>();
  for (const [baseline, candidate] of pairs) {
    const id = baseline.slot.caseId;
    const current = byTask.get(id) ?? { count: 0, baselineSuccesses: 0, candidateSuccesses: 0, baselineResource: 0, candidateResource: 0 };
    current.count++;
    current.baselineSuccesses += Number(baseline.status === 'SUCCESS_VERIFIED');
    current.candidateSuccesses += Number(candidate.status === 'SUCCESS_VERIFIED');
    const amount = (row: SlotEvidence) => row.metrics[metric].unknown === 0 ? row.metrics[metric].known : null;
    current.baselineResource = addResource(metric, current.baselineResource, amount(baseline));
    current.candidateResource = addResource(metric, current.candidateResource, amount(candidate));
    byTask.set(id, current);
  }
  const clusters = [...byTask.values()];
  const rounds = clusters.length >= 2 ? resamples : 0;
  let state = Number.parseInt(sha256(`${seed}:paired-task-clusters`).slice(0, 8), 16);
  const draw = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return clusters[Math.floor(state / 0x1_0000_0000 * clusters.length)]!;
  };
  const differences: number[] = [];
  const ratios: number[] = [];
  for (let index = 0; index < rounds; index++) {
    const sample = summarizeClusters(Array.from({ length: clusters.length }, draw), metric);
    if (sample.successDifference !== null) differences.push(sample.successDifference);
    if (sample.ratio !== null && Number.isFinite(sample.ratio)) ratios.push(sample.ratio);
  }
  const interval = (values: number[]): readonly [number, number] | null => {
    if (!rounds || values.length !== rounds) return null;
    values.sort((a, b) => a - b);
    return [percentile(values, 0.025)!, percentile(values, 0.975)!];
  };
  return { taskClusters: clusters.length, resamples: rounds, ...summarizeClusters(clusters, metric),
    interval95: { successDifference: interval(differences), ratio: interval(ratios) } };
}

function singleAblation(config: Manifest['options']['config'], flag: string | null): boolean {
  if (!config || !flag) return false;
  const { baseline, candidate } = config.arms;
  const keys = new Set([...Object.keys(baseline.flags), ...Object.keys(candidate.flags)]);
  const changes = [...keys].filter(key => baseline.flags[key] !== candidate.flags[key]);
  return baseline.harness === candidate.harness && baseline.version === candidate.version
    && baseline.commit === candidate.commit && isDeepStrictEqual(baseline.driver, candidate.driver)
    && Object.hasOwn(baseline.flags, flag) && Object.hasOwn(candidate.flags, flag)
    && changes.length === 1 && changes[0] === flag;
}

function syntheticDecision(isolated: boolean, design: Design, matched: boolean, arms: Record<Arm, ReturnType<typeof armSummary>>,
  paired: ReturnType<typeof pairedStatistics>) {
  if (!isolated) return 'HOLD_ABLATION_CONFIGURATION';
  if (!design.approval) return 'HOLD_PREREGISTRATION';
  if (arms.candidate.criticalFailures || (paired.successDifference !== null && paired.successDifference < 0)) return 'REJECT_QUALITY';
  const { maxQualityLoss, minTaskClusters, minImprovement } = design.approval;
  if (!matched || paired.taskClusters < minTaskClusters || paired.ratio === null || !paired.interval95.ratio || !paired.interval95.successDifference
      || Object.values(arms).some(summary => summary.criticalUnknown || summary.criticalFailures || summary.metrics[design.metric].total === null ||
        summary.metrics.cacheReadInput.total === null || summary.metrics.cacheWriteInput.total === null)) return 'HOLD_INCOMPLETE';
  if (paired.interval95.successDifference[0] <= -maxQualityLoss) return 'HOLD_INCOMPLETE';
  if (paired.ratio > 1 - minImprovement || paired.interval95.ratio[1] >= 1) return 'REJECT_BENEFIT';
  return 'QUALIFIES_SYNTHETIC_GATES';
}

/** Analyzes synthetic evidence under one frozen design. No report from this
 * path can approve live execution, release a candidate, or tune the holdout. */
export function analyzeAblation(manifest: Manifest, input: unknown, rawDesign: unknown) {
  const design = ablationDesignSchema.parse(rawDesign);
  const { overhead, overheadCoverage, cacheReceipts, designDigest, ...recording } = ablationRecordingSchema.parse(input);
  if (recording.evidenceClass !== 'SYNTHETIC_OFFLINE') throw new Error('Ablation decisions require synthetic offline evidence');
  if (design.manifestDigest !== manifest.digest || designDigest !== ablationDesignDigest(design))
    throw new Error('The recorded evidence does not match the ablation design and manifest');
  const replayed = replay(manifest, recording);
  const rowBySlot = new Map(recording.rows.map(row => [row.slotId, row]));
  const tasks = new Map(cases.map(task => [task.id, task]));
  const scheduled = new Set(manifest.slots.map(slot => slot.id));
  const cacheBySlot = new Map<typeof cacheReceipts[number]['slotId'], typeof cacheReceipts[number]>();
  for (const receipt of cacheReceipts) {
    if (!scheduled.has(receipt.slotId) || cacheBySlot.has(receipt.slotId)) throw new Error('Unexpected or duplicate cache protocol evidence');
    cacheBySlot.set(receipt.slotId, receipt);
  }
  const allocatedIds = new Set<string>();
  const overheadBySlot = new Map<string, UsageSlice[]>();
  const observed = new Map<string, UsageSlice>();
  for (const row of overhead) {
    if (observed.has(row.id)) throw new Error('Duplicate overhead evidence');
    observed.set(row.id, row);
  }
  for (const allocation of design.overhead) {
    if (!scheduled.has(allocation.slotId) || allocatedIds.has(allocation.id)) throw new Error('Invalid or duplicate overhead allocation');
    allocatedIds.add(allocation.id);
    const rows = overheadBySlot.get(allocation.slotId) ?? [];
    rows.push(observed.get(allocation.id) ?? {});
    overheadBySlot.set(allocation.slotId, rows);
  }
  if ([...observed.keys()].some(id => !allocatedIds.has(id))) throw new Error('Overhead evidence was not predeclared');

  const seen = new Set<string>();
  const config = manifest.options.config;
  const evidence: SlotEvidence[] = replayed.slots.map((slot, index) => {
    const row = rowBySlot.get(slot.id);
    const validStart = Boolean(row && row.execution !== 'SETUP_FAILED');
    const spent = emptyMetrics();
    if (validStart) accumulateUsage(spent, row!, seen, config);
    const withoutOverhead = spent[design.metric].known;
    const allocations = overheadBySlot.get(slot.id) ?? [];
    for (const allocation of allocations) accumulateUsage(spent, allocation, seen, config);
    if (overheadCoverage !== 'complete' && (validStart || allocations.length)) unavailableTotals(spent);
    const cache = cacheBySlot.get(slot.id);
    const expectedReceipt = slot.cache === 'cold' ? config?.cacheProtocol.coldReceipt : config?.cacheProtocol.warmupReceipt;
    const cacheProtocol = !validStart ? null : !cache || !expectedReceipt ? 'unknown'
      : cache.condition === slot.cache && cache.receipt === expectedReceipt ? 'verified' : 'mismatch';
    return { slot: manifest.slots[index]!, status: slot.status, validStart,
      elapsedMs: validStart ? row?.elapsedMs : undefined,
      critical: validStart ? criticalOutcome(tasks.get(slot.caseId)!, row?.evidence) : null,
      cacheProtocol, hasOverhead: allocations.length > 0, withoutOverhead, metrics: spent };
  });
  const pairs: Pair[] = [];
  for (let index = 0; index < evidence.length; index += 2) {
    const [first, second] = [evidence[index]!, evidence[index + 1]!];
    if (first.validStart && second.validStart) pairs.push(first.slot.arm === 'baseline' ? [first, second] : [second, first]);
  }
  const forArm = (rows: readonly SlotEvidence[], arm: Arm) => armSummary(rows.filter(row => row.slot.arm === arm), design.metric);
  const arms = { baseline: forArm(evidence, 'baseline'), candidate: forArm(evidence, 'candidate') };
  const paired = pairedStatistics(pairs, design.metric, manifest.options.seed, 10_000);
  const matches = pairs.length * 2 === evidence.length;
  const cacheProtocol = {
    verified: evidence.filter(row => row.cacheProtocol === 'verified').length,
    unverified: evidence.filter(row => row.cacheProtocol === 'unknown').length,
    mismatched: evidence.filter(row => row.cacheProtocol === 'mismatch').length,
  };
  const strata = [...new Set(cases.map(task => task.category))].flatMap(category => (['cold', 'warm'] as const).map(cache => {
    const matchesStratum = (slot: Slot) => slot.cache === cache && tasks.get(slot.caseId)!.category === category;
    const rows = evidence.filter(row => matchesStratum(row.slot));
    const groupPairs = pairs.filter(([baseline]) => matchesStratum(baseline.slot));
    return { category, cache, model: config?.model ?? null, scheduled: rows.length, matchedPairs: groupPairs.length,
      arms: { baseline: forArm(rows, 'baseline'), candidate: forArm(rows, 'candidate') },
      paired: pairedStatistics(groupPairs, design.metric, manifest.options.seed, 0) };
  }));

  return {
    schemaVersion: 1 as const, status: 'HOLD_LIVE_AUTHORIZATION' as const,
    evidenceClass: 'SYNTHETIC_OFFLINE' as const, manifestDigest: manifest.digest, metric: design.metric,
    designDigest, bootstrapSeed: manifest.options.seed,
    ablation: { flag: design.flag, model: config?.model ?? null, arms: config?.arms ?? null,
      preregistration: design.approval, rollback: design.flag && config ? config.arms.baseline.flags[design.flag] ?? null : null },
    syntheticDecision: syntheticDecision(singleAblation(config, design.flag), design,
      matches && cacheProtocol.verified === evidence.length && overheadCoverage === 'complete', arms, paired),
    availability: { scheduled: evidence.length, matchedPairs: pairs.length, validStarts: replayed.validStarts,
      notRun: replayed.notRun, setupFailures: replayed.setupFailures },
    cacheProtocol, arms, paired, strata, slots: replayed.slots,
    sensitivity: { overheadAllocations: design.overhead.length,
      overheadCoverage,
      withoutOverhead: { baseline: arms.baseline.knownWithoutOverhead, candidate: arms.candidate.knownWithoutOverhead } },
  };
}
