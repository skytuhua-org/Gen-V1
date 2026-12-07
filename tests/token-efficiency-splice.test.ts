import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spliceSegments } from '../evals/token-efficiency/splice-controlled-segments.js';

const COMMIT = 'f13822b4087fad6577a8a07e0d15cc12862e2a0f';

function exactEntry(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    attemptDigest: 'a'.repeat(64),
    phase: 'foreground',
    attemptScope: 'physical_attempt',
    dispatch: 'dispatched',
    outcome: 'completed',
    source: 'provider_response',
    normalized: { logicalInput: 100, uncachedInput: 100, cacheReadInput: 0, cacheWriteInput: 0, totalOutput: 10, reasoningSubset: 0 },
    cost: { reported: null, reportedCurrency: null, derived: 0.001, derivedCurrency: 'USD', pricingVersion: 'v' },
    usageComplete: true,
    ...overrides,
  };
}

function row(slot: string, opts: { coverage?: string; entries?: unknown[]; digest?: string; commit?: string } = {}) {
  return {
    slotId: slot,
    fixtureDigest: opts.digest ?? `digest-${slot}`,
    harnessCommit: opts.commit ?? COMMIT,
    execution: 'COMPLETED',
    evidence: { captures: [] },
    usage: opts.entries ?? [exactEntry()],
    usageCoverage: opts.coverage ?? 'complete',
    elapsedMs: 1,
    startedAt: 't',
    firstPublicResponseAt: 't',
    settledAt: 't',
    stopAction: null,
  };
}

function segmentRows(rows: unknown[]) {
  return {
    schemaVersion: 1,
    manifestDigest: 'm',
    driver: 'd',
    modelId: 'm',
    thinkingLevel: 'low',
    arms: {},
    rows,
    cacheReceipts: rows.map((r) => ({ slotId: (r as { slotId?: string }).slotId, condition: 'cold', receipt: 'controlled-cold-fresh-session-v1' })),
    stopped: null,
    cost: { currency: 'USD', derivedTotal: 0, cap: 1 },
    usageTotals: { attempts: 0, inputTokens: 0, outputTokens: 0, unresolvedCoverage: 0, unknown: false },
    limitations: [],
  };
}

async function writeSegment(root: string, rows: unknown[], fileName = 'live-rows.json') {
  const dir = path.join(root, 'gen-v1');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, fileName), JSON.stringify(segmentRows(rows)));
}

describe('splice-controlled-segments', () => {
  it('splices first exact execution per slot across interrupted segments', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'splice-'));
    const s1 = path.join(root, 's1');
    const s2 = path.join(root, 's2');
    const out = path.join(root, 'out');
    // s1: slot-a exact, slot-b interrupted (inexact)
    await writeSegment(s1, [
      row('slot-a'),
      row('slot-b', { coverage: 'unknown', entries: [exactEntry({ usageComplete: false, attemptScope: 'unresolved' })] }),
    ]);
    // s2: slot-a exact duplicate (superseded), slot-b exact (first exact execution)
    await writeSegment(s2, [row('slot-a'), row('slot-b')]);

    const summary = await spliceSegments({ segments: [s1, s2], out, expectHarnessCommit: COMMIT });
    expect(summary).toMatchObject({ slots: 2, exactSlots: 2, unresolvedAttempts: 1 });

    const spliced = JSON.parse(await readFile(path.join(out, 'live-rows.json'), 'utf8'));
    expect(spliced.stopped).toBeNull();
    expect(spliced.rows.map((r: { slotId: string }) => r.slotId).sort()).toEqual(['slot-a', 'slot-b']);
    // slot-a must come from s1 (first exact), slot-b from s2
    expect(spliced.spliceProvenance.slotSources['slot-a']).toBe(0);
    expect(spliced.spliceProvenance.slotSources['slot-b']).toBe(1);

    const spend = JSON.parse(await readFile(path.join(out, 'failure-spend.json'), 'utf8'));
    const dispositions = spend.entries.map((e: { disposition: string }) => e.disposition).sort();
    expect(dispositions).toEqual(['interrupted_or_inexact', 'superseded_exact_duplicate']);
    // superseded duplicate contributed its measured cost to failure spend
    expect(spend.failureSpendUsd).toBeCloseTo(0.001, 6);
  });

  it('reads partial segment files when final output is absent', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'splice-'));
    const s1 = path.join(root, 's1');
    const out = path.join(root, 'out');
    await writeSegment(s1, [row('slot-a')], 'live-rows.partial.json');
    const summary = await spliceSegments({ segments: [s1], out, expectHarnessCommit: null });
    expect(summary.exactSlots).toBe(1);
  });

  it('labels incomplete cohorts instead of manufacturing coverage', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'splice-'));
    const s1 = path.join(root, 's1');
    const out = path.join(root, 'out');
    await writeSegment(s1, [
      row('slot-a'),
      row('slot-b', { coverage: 'unknown', entries: [exactEntry({ usageComplete: false, attemptScope: 'unresolved' })] }),
    ]);
    await spliceSegments({ segments: [s1], out, expectHarnessCommit: null });
    const spliced = JSON.parse(await readFile(path.join(out, 'live-rows.json'), 'utf8'));
    expect(spliced.stopped).toBe('INCOMPLETE_COHORT');
    expect(spliced.rows).toHaveLength(1);
  });

  it('refuses mixed harness commits (composition mixing is a hard error)', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'splice-'));
    const s1 = path.join(root, 's1');
    const s2 = path.join(root, 's2');
    await writeSegment(s1, [row('slot-a')]);
    await writeSegment(s2, [row('slot-b', { commit: 'deadbeef' })]);
    await expect(spliceSegments({ segments: [s1, s2], out: path.join(root, 'out'), expectHarnessCommit: null }))
      .rejects.toThrow(/composition|harness/);
  });

  it('refuses fixture digest disagreement for the same slot', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'splice-'));
    const s1 = path.join(root, 's1');
    const s2 = path.join(root, 's2');
    await writeSegment(s1, [row('slot-a', { digest: 'x' })]);
    await writeSegment(s2, [row('slot-a', { digest: 'y' })]);
    await expect(spliceSegments({ segments: [s1, s2], out: path.join(root, 'out'), expectHarnessCommit: null }))
      .rejects.toThrow(/disagreement/);
  });

  it('treats dispatch_uncertain entries as inexact even when marked complete', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'splice-'));
    const s1 = path.join(root, 's1');
    const out = path.join(root, 'out');
    await writeSegment(s1, [
      row('slot-a', { entries: [exactEntry({ dispatch: 'dispatch_uncertain' })] }),
    ]);
    const spliced = await spliceSegments({ segments: [s1], out, expectHarnessCommit: null });
    expect(spliced.exactSlots).toBe(0);
  });

  it('stays incomplete when the frozen census exceeds observed slots', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'splice-'));
    const s1 = path.join(root, 's1');
    const out = path.join(root, 'out');
    await writeSegment(s1, [row('slot-a')]);
    const summary = await spliceSegments({ segments: [s1], out, expectHarnessCommit: null, expectSlotCount: 540 });
    expect(summary.complete).toBe(false);
    const spliced = JSON.parse(await readFile(path.join(out, 'live-rows.json'), 'utf8'));
    expect(spliced.stopped).toBe('INCOMPLETE_COHORT');
  });

  it('enforces expect-harness-commit when given', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'splice-'));
    const s1 = path.join(root, 's1');
    await writeSegment(s1, [row('slot-a')]);
    await expect(spliceSegments({ segments: [s1], out: path.join(root, 'out'), expectHarnessCommit: 'wrong' }))
      .rejects.toThrow(/does not match/);
  });
});
