import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spliceSegments } from '../evals/token-efficiency/splice-controlled-segments.js';
import { combinedDocument } from '../evals/token-efficiency/pi-control-driver.js';

const COMMIT = 'f13822b4087fad6577a8a07e0d15cc12862e2a0f';

function manifestFor(slots: string[], digest = 'm'.repeat(64)) {
  return {
    schemaVersion: 1,
    digest,
    slots: slots.map((id) => ({
      id,
      pairId: id.replace(/-candidate$/, ''),
      caseId: id.replace(/-r\d-candidate$/, ''),
      repetition: 1,
      arm: 'candidate',
      cache: 'cold',
      fixtureDigest: `digest-${id}`,
      status: 'NOT_RUN',
    })),
    options: {
      split: 'all',
      seed: 2865,
      repetitions: 3,
      config: {
        provider: 'openai',
        authorizationExpiresAt: '2026-12-08T00:00:00.000Z',
        arms: { candidate: {} },
      },
    },
  };
}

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
    evidenceClass: 'LIVE',
    manifestDigest: 'm'.repeat(64),
    driver: 'gen-v1-openai-live-smoke-v1',
    modelId: 'openai/gpt-6.1-terra',
    thinkingLevel: 'low',
    arms: {},
    rows,
    cacheReceipts: rows.map((r) => ({ slotId: (r as { slotId?: string }).slotId, condition: 'cold', receipt: 'controlled-cold-fresh-session-v1' })),
    stopped: null,
    cost: { currency: 'USD', derivedTotal: 0, cap: 10 },
    usageTotals: { attempts: 0, inputTokens: 0, outputTokens: 0, unresolvedCoverage: 0, unknown: false },
    limitations: 'native limitations text',
  };
}

async function writeSegment(root: string, rows: unknown[], manifest: unknown, fileName = 'live-rows.json') {
  const dir = path.join(root, 'gen-v1');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, fileName), JSON.stringify(segmentRows(rows)));
  const mdir = path.join(root, 'manifest');
  await mkdir(mdir, { recursive: true });
  await writeFile(path.join(mdir, 'manifest.json'), JSON.stringify(manifest));
}

async function setup(slots: string[]) {
  const root = await mkdtemp(path.join(tmpdir(), 'splice-'));
  const manifest = manifestFor(slots);
  const manifestPath = path.join(root, 'canonical-manifest.json');
  await writeFile(manifestPath, JSON.stringify(manifest));
  return { root, manifest, manifestPath };
}

describe('splice-controlled-segments', () => {
  it('splices first exact execution per slot across interrupted segments', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate', 'slot-b-candidate']);
    const s1 = path.join(root, 's1');
    const s2 = path.join(root, 's2');
    const out = path.join(root, 'out');
    await writeSegment(s1, [
      row('slot-a-candidate'),
      row('slot-b-candidate', { coverage: 'unknown', entries: [exactEntry({ usageComplete: false, attemptScope: 'unresolved' })] }),
    ], manifest);
    await writeSegment(s2, [row('slot-a-candidate'), row('slot-b-candidate')], manifest);

    const summary = await spliceSegments({ segments: [s1, s2], manifest: manifestPath, out, expectHarnessCommit: COMMIT });
    expect(summary).toMatchObject({ slots: 2, exactSlots: 2, unresolvedAttempts: 1, complete: true });

    const spliced = JSON.parse(await readFile(path.join(out, 'live-rows.json'), 'utf8'));
    expect(spliced.stopped).toBeNull();
    expect(spliced.evidenceClass).toBe('LIVE');
    expect(spliced.manifestDigest).toBe('m'.repeat(64));
    expect(spliced.cost.cap).toBe(10);
    expect(typeof spliced.limitations).toBe('string');
    expect(spliced.limitations).toContain('SPLICED COHORT');
    expect(spliced.rows.map((r: { slotId: string }) => r.slotId).sort()).toEqual(['slot-a-candidate', 'slot-b-candidate']);

    const provenance = JSON.parse(await readFile(path.join(out, 'splice-provenance.json'), 'utf8'));
    expect(provenance.slotSources['slot-a-candidate']).toBe(0);
    expect(provenance.slotSources['slot-b-candidate']).toBe(1);

    const spend = JSON.parse(await readFile(path.join(out, 'failure-spend.json'), 'utf8'));
    const dispositions = spend.entries.map((e: { disposition: string }) => e.disposition).sort();
    expect(dispositions).toEqual(['interrupted_or_inexact', 'superseded_exact_duplicate']);
    expect(spend.failureSpendUsd).toBeCloseTo(0.001, 6);
  });

  it('reads partial segment files when final output is absent', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate']);
    const s1 = path.join(root, 's1');
    const out = path.join(root, 'out');
    await writeSegment(s1, [row('slot-a-candidate')], manifest, 'live-rows.partial.json');
    const summary = await spliceSegments({ segments: [s1], manifest: manifestPath, out });
    expect(summary.exactSlots).toBe(1);
    expect(summary.complete).toBe(true);
  });

  it('labels incomplete cohorts instead of manufacturing coverage', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate', 'slot-b-candidate']);
    const s1 = path.join(root, 's1');
    const out = path.join(root, 'out');
    await writeSegment(s1, [row('slot-a-candidate')], manifest);
    const summary = await spliceSegments({ segments: [s1], manifest: manifestPath, out });
    expect(summary.complete).toBe(false);
    const spliced = JSON.parse(await readFile(path.join(out, 'live-rows.json'), 'utf8'));
    expect(spliced.stopped).toBe('INCOMPLETE_COHORT');
    expect(spliced.rows).toHaveLength(1);
  });

  it('refuses rows whose fixture digest does not match the canonical manifest', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate']);
    const s1 = path.join(root, 's1');
    await writeSegment(s1, [row('slot-a-candidate', { digest: 'wrong-digest' })], manifest);
    await expect(spliceSegments({ segments: [s1], manifest: manifestPath, out: path.join(root, 'out') }))
      .rejects.toThrow(/fixture digest/);
  });

  it('refuses rows for slots absent from the canonical manifest', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate']);
    const s1 = path.join(root, 's1');
    await writeSegment(s1, [row('slot-z-candidate')], manifest);
    await expect(spliceSegments({ segments: [s1], manifest: manifestPath, out: path.join(root, 'out') }))
      .rejects.toThrow(/not a slot of the canonical manifest/);
  });

  it('refuses mixed measurement configurations across segments', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate', 'slot-b-candidate']);
    const s1 = path.join(root, 's1');
    const s2 = path.join(root, 's2');
    await writeSegment(s1, [row('slot-a-candidate')], manifest);
    const altered = JSON.parse(JSON.stringify(manifest));
    altered.options.config.arms = { candidate: { deferredTools: true } };
    await writeSegment(s2, [row('slot-b-candidate')], altered);
    await expect(spliceSegments({ segments: [s1, s2], manifest: manifestPath, out: path.join(root, 'out') }))
      .rejects.toThrow(/configuration differs/);
  });

  it('accepts segments whose only manifest difference is the authorization expiry', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate']);
    const s1 = path.join(root, 's1');
    const renewed = JSON.parse(JSON.stringify(manifest));
    renewed.digest = 'n'.repeat(64);
    renewed.options.config.authorizationExpiresAt = '2026-12-08T05:00:00.000Z';
    await writeSegment(s1, [row('slot-a-candidate')], renewed);
    const summary = await spliceSegments({ segments: [s1], manifest: manifestPath, out: path.join(root, 'out') });
    expect(summary.complete).toBe(true);
  });

  it('accepts segments differing only in driver argvDigest (execution selection is not measurement configuration)', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate', 'slot-b-candidate']);
    const configA = manifest.options.config as Record<string, unknown>;
    configA.arms = { candidate: { driver: { argvDigest: 'a'.repeat(64) } } };
    configA.budget = { costOrAllowance: 10, taskTimeoutMs: 120000 };
    configA.model = 'openai/gpt-6.1-terra';
    await writeFile(manifestPath, JSON.stringify(manifest));
    const s1 = path.join(root, 's1');
    const s2 = path.join(root, 's2');
    await writeSegment(s1, [row('slot-a-candidate')], manifest);
    const chunked = JSON.parse(JSON.stringify(manifest));
    chunked.digest = 'n'.repeat(64);
    chunked.options.config.authorizationExpiresAt = '2026-12-08T05:00:00.000Z';
    chunked.options.config.arms.candidate.driver.argvDigest = 'f'.repeat(64);
    await writeSegment(s2, [row('slot-b-candidate')], chunked);
    const summary = await spliceSegments({ segments: [s1, s2], manifest: manifestPath, out: path.join(root, 'out') });
    expect(summary.complete).toBe(true);
    expect(summary.exactSlots).toBe(2);
  });

  it('still refuses segments differing in a semantic budget field', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate', 'slot-b-candidate']);
    (manifest.options.config as Record<string, unknown>).budget = { costOrAllowance: 10, taskTimeoutMs: 120000 };
    await writeFile(manifestPath, JSON.stringify(manifest));
    const s1 = path.join(root, 's1');
    const s2 = path.join(root, 's2');
    await writeSegment(s1, [row('slot-a-candidate')], manifest);
    const altered = JSON.parse(JSON.stringify(manifest));
    altered.options.config.budget.costOrAllowance = 5;
    await writeSegment(s2, [row('slot-b-candidate')], altered);
    await expect(spliceSegments({ segments: [s1, s2], manifest: manifestPath, out: path.join(root, 'out') }))
      .rejects.toThrow(/configuration differs/);
  });

  it('refuses segments whose arm driver argvDigest is missing or malformed', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate']);
    (manifest.options.config as Record<string, unknown>).arms = { candidate: { driver: { argvDigest: 'a'.repeat(64) } } };
    await writeFile(manifestPath, JSON.stringify(manifest));
    const s1 = path.join(root, 's1');
    const missing = JSON.parse(JSON.stringify(manifest));
    delete missing.options.config.arms.candidate.driver.argvDigest;
    await writeSegment(s1, [row('slot-a-candidate')], missing);
    await expect(spliceSegments({ segments: [s1], manifest: manifestPath, out: path.join(root, 'out') }))
      .rejects.toThrow(/argvDigest missing or malformed/);
    const s2 = path.join(root, 's2');
    const malformed = JSON.parse(JSON.stringify(manifest));
    malformed.options.config.arms.candidate.driver.argvDigest = 'not-a-digest';
    await writeSegment(s2, [row('slot-a-candidate')], malformed);
    await expect(spliceSegments({ segments: [s2], manifest: manifestPath, out: path.join(root, 'out') }))
      .rejects.toThrow(/argvDigest missing or malformed/);
  });

  it('refuses mixed harness commits (composition mixing is a hard error)', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate', 'slot-b-candidate']);
    const s1 = path.join(root, 's1');
    const s2 = path.join(root, 's2');
    await writeSegment(s1, [row('slot-a-candidate')], manifest);
    await writeSegment(s2, [row('slot-b-candidate', { commit: 'deadbeef' })], manifest);
    await expect(spliceSegments({ segments: [s1, s2], manifest: manifestPath, out: path.join(root, 'out') }))
      .rejects.toThrow(/harness commit/);
  });

  it('treats dispatch_uncertain entries as inexact even when marked complete', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate']);
    const s1 = path.join(root, 's1');
    const out = path.join(root, 'out');
    await writeSegment(s1, [row('slot-a-candidate', { entries: [exactEntry({ dispatch: 'dispatch_uncertain' })] })], manifest);
    const summary = await spliceSegments({ segments: [s1], manifest: manifestPath, out });
    expect(summary.exactSlots).toBe(0);
  });

  it('refuses segments missing their frozen manifest', async () => {
    const { root, manifestPath } = await setup(['slot-a-candidate']);
    const s1 = path.join(root, 's1');
    await mkdir(path.join(s1, 'gen-v1'), { recursive: true });
    await writeFile(path.join(s1, 'gen-v1', 'live-rows.json'), JSON.stringify(segmentRows([row('slot-a-candidate')])));
    await expect(spliceSegments({ segments: [s1], manifest: manifestPath, out: path.join(root, 'out') }))
      .rejects.toThrow(/manifest missing/);
  });

  it('splices baseline-arm measurements when Gen-V1 is assigned the baseline arm', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate']);
    const baseline = JSON.parse(JSON.stringify(manifest));
    baseline.slots = manifest.slots.map((slot: { id: string }) => ({
      ...slot,
      id: slot.id.replace(/-candidate$/, '-baseline'),
      arm: 'baseline',
      fixtureDigest: `digest-${slot.id.replace(/-candidate$/, '-baseline')}`,
    }));
    await writeFile(manifestPath, JSON.stringify(baseline));
    const s1 = path.join(root, 's1');
    await writeSegment(s1, [row('slot-a-baseline')], baseline);
    const summary = await spliceSegments({ segments: [s1], manifest: manifestPath, out: path.join(root, 'out') });
    expect(summary.complete).toBe(true);
    expect(summary.exactSlots).toBe(1);
  });

  it('refuses rows spanning multiple arms', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate']);
    manifest.slots.push({ ...manifest.slots[0], id: 'slot-a-baseline', arm: 'baseline', fixtureDigest: 'digest-slot-a-baseline' });
    await writeFile(manifestPath, JSON.stringify(manifest));
    const s1 = path.join(root, 's1');
    await writeSegment(s1, [row('slot-a-candidate'), row('slot-a-baseline')], manifest);
    await expect(spliceSegments({ segments: [s1], manifest: manifestPath, out: path.join(root, 'out') }))
      .rejects.toThrow(/multiple arms/);
  });

  it('emits a machine-readable splice custody marker', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate']);
    const s1 = path.join(root, 's1');
    const out = path.join(root, 'out');
    await writeSegment(s1, [row('slot-a-candidate')], manifest);
    await spliceSegments({ segments: [s1], manifest: manifestPath, out });
    const spliced = JSON.parse(await readFile(path.join(out, 'live-rows.json'), 'utf8'));
    expect(spliced.splice).toMatchObject({ segments: 1, failureSpendUsd: 0, unresolvedAttempts: 0 });
    expect(spliced.splice.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses non-LIVE input segments', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate']);
    const s1 = path.join(root, 's1');
    await mkdir(path.join(s1, 'gen-v1'), { recursive: true });
    const ledger = segmentRows([row('slot-a-candidate')]);
    ledger.evidenceClass = 'SYNTHETIC_OFFLINE';
    await writeFile(path.join(s1, 'gen-v1', 'live-rows.json'), JSON.stringify(ledger));
    await mkdir(path.join(s1, 'manifest'), { recursive: true });
    await writeFile(path.join(s1, 'manifest', 'manifest.json'), JSON.stringify(manifest));
    await expect(spliceSegments({ segments: [s1], manifest: manifestPath, out: path.join(root, 'out') }))
      .rejects.toThrow(/not LIVE/);
  });

  it('refuses rows missing harnessCommit provenance', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate']);
    const s1 = path.join(root, 's1');
    const bad = row('slot-a-candidate') as Record<string, unknown>;
    delete bad.harnessCommit;
    await writeSegment(s1, [bad], manifest);
    await expect(spliceSegments({ segments: [s1], manifest: manifestPath, out: path.join(root, 'out') }))
      .rejects.toThrow(/harnessCommit/);
  });

  it('refuses chosen slots lacking cache receipts', async () => {
    const { root, manifest, manifestPath } = await setup(['slot-a-candidate']);
    const s1 = path.join(root, 's1');
    await mkdir(path.join(s1, 'gen-v1'), { recursive: true });
    const ledger = segmentRows([row('slot-a-candidate')]) as Record<string, unknown>;
    ledger.cacheReceipts = [];
    await writeFile(path.join(s1, 'gen-v1', 'live-rows.json'), JSON.stringify(ledger));
    await mkdir(path.join(s1, 'manifest'), { recursive: true });
    await writeFile(path.join(s1, 'manifest', 'manifest.json'), JSON.stringify(manifest));
    await expect(spliceSegments({ segments: [s1], manifest: manifestPath, out: path.join(root, 'out') }))
      .rejects.toThrow(/cache receipt/);
  });

  it('pairing propagates splice custody and rejects malformed markers', async () => {
    const splice = { digest: 'b'.repeat(64), segments: 2, failureSpendUsd: 0.5, unresolvedAttempts: 1 };
    const manifest = { digest: 'm'.repeat(64), slots: [] } as never;
    const pi = { rows: [], cacheReceipts: [], stopped: null, cost: { derivedTotal: 0.1, cap: 1 }, driver: 'pi-standalone-openai-live-smoke-v1' } as never;
    const genV1 = {
      evidenceClass: 'LIVE', manifestDigest: 'm'.repeat(64), driver: 'gen-v1-openai-live-smoke-v1',
      rows: [], cost: { derivedTotal: 0.2 }, splice,
    };
    const combined = combinedDocument(manifest, genV1, pi);
    expect(combined.splice).toEqual(splice);
    expect(combined.limitations).toContain('SPLICED GEN-V1 COHORT');
    expect(combined.limitations).toContain(splice.digest);
    const unspliced = combinedDocument(manifest, { ...genV1, splice: undefined }, pi);
    expect('splice' in unspliced).toBe(false);
    expect(unspliced.limitations).not.toContain('SPLICED');
    expect(() => combinedDocument(manifest, { ...genV1, splice: { digest: 'not-a-digest' } }, pi)).toThrow(/custody/);
  });
});
