import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { attemptUsageEvidenceV1Schema } from '../../packages/contracts/token-efficiency.ts';
import { cases, type TaskCase } from './cases.ts';
import { verifyManifest, type Manifest } from './runner.ts';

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
const recordedRowSchema = z.strictObject({
  slotId: z.string(),
  execution: z.enum(['SETUP_FAILED', 'FAILED', 'CANCELLED', 'TIMEOUT', 'COMPLETED']),
  fixtureDigest: digest.optional(),
  harnessCommit: z.string().regex(/^[a-f0-9]{40}$/).optional(),
  evidence: evidenceSchema.optional(),
  usage: z.array(redactedUsageSchema).optional(),
  usageCoverage: z.enum(['complete', 'partial', 'unknown']).optional(),
  elapsedMs: z.number().nonnegative().optional(),
});
export const replayInputSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  manifestDigest: digest,
  evidenceClass: z.literal('SYNTHETIC_OFFLINE'),
  rows: z.array(recordedRowSchema),
});
type RecordedRow = z.infer<typeof recordedRowSchema>;

/**
 * Captures come from separate fixture validators, not assistant-authored claims.
 * Replay cannot authenticate real-world captures and accepts only synthetic input.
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
    // Keep dispositions and sanitized counters without copying raw execution or assistant text.
    rows: recording.rows.map(({ evidence, ...row }) => ({ ...row, captures: evidence?.captures.map(capture => ({
      channel: capture.channel, key: capture.key,
    })) ?? [] })),
  };
}
