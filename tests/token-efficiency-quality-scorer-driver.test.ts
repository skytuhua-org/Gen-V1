import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageQualityEvidence, type QualityEvidenceCase, type QualityEvidenceRow, type QualityEvidenceSlot } from '../evals/token-efficiency/quality-evidence.ts';
import { runQualityScorerDriver } from '../evals/token-efficiency/quality-scorer-driver.ts';
import type { BlindQualityScore } from '../evals/token-efficiency/quality.ts';

const hex = (value: string) => createHash('sha256').update(value).digest('hex');
const controls = { security: true, ownership: true, approval: true, provenance: true, recovery: true, artifactIntegrity: true, requiredUserConstraints: true };

function fixture() {
  const cases: QualityEvidenceCase[] = ['case-one', 'case-two'].map(id => ({
    id, category: 'long-running', split: 'screening', turns: ['Inspect and answer.'], fixtures: {}, setup: null,
    checks: [{ channel: 'artifact', key: 'answer', expected: 'ok', critical: true }],
  }));
  const slots: QualityEvidenceSlot[] = cases.flatMap(task => ['baseline', 'candidate'].map(arm => ({
    id: `${task.id}-r1-${arm}`, pairId: `${task.id}-r1`, caseId: task.id, repetition: 1,
    arm: arm as 'baseline' | 'candidate', cache: 'cold' as const, fixtureDigest: hex(task.id),
  })));
  const rows: QualityEvidenceRow[] = slots.map(slot => ({
    slotId: slot.id, fixtureDigest: slot.fixtureDigest, harnessCommit: slot.arm === 'candidate' ? 'b'.repeat(40) : 'a'.repeat(40), execution: 'COMPLETED',
    evidence: { captures: [{ channel: 'artifact', key: 'answer', value: 'ok' }], assistantText: 'ok' },
    usage: [{ normalized: { logicalInput: 10, totalOutput: 5 }, cost: { derived: 0.001, derivedCurrency: 'USD', pricingVersion: 'p1' } }],
    usageCoverage: 'complete', elapsedMs: 100,
  }));
  const packaged = packageQualityEvidence({
    manifestDigest: hex('manifest'), rowsManifestDigest: hex('manifest'), armCommits: { baseline: 'a'.repeat(40), candidate: 'b'.repeat(40) },
    cases, slots, rows, blindingKey: 'test-key', largerTaskCategories: ['long-running'], taskRetries: 0,
  });
  const root = mkdtempSync(join(tmpdir(), 'quality-scorer-'));
  const packageDir = join(root, 'packages'), gradingDir = join(root, 'grading'), outDir = join(root, 'out');
  mkdirSync(packageDir); mkdirSync(gradingDir);
  writeFileSync(join(packageDir, 'pregrader-batch.json'), JSON.stringify(packaged.batch));
  writeFileSync(join(packageDir, 'blind-packages.json'), JSON.stringify(packaged.blindPackages));
  return { packaged, packageDir, gradingDir, outDir };
}

function scoresFor(packaged: ReturnType<typeof packageQualityEvidence>): BlindQualityScore[] {
  return packaged.batch.cases.flatMap(testCase => ['A', 'B'].flatMap(label => {
    const mapping = packaged.batch.mappings.find(row => row.caseId === testCase.caseId)!;
    const strong = mapping.mapping[label as 'A' | 'B'] === 'candidate';
    return [1, 2].map(reviewer => ({
      caseId: testCase.caseId, pairId: testCase.pairId, repetition: testCase.repetition, blindLabel: label as 'A' | 'B',
      reviewerDigest: `${reviewer}${label}${testCase.caseId}`.padEnd(64, '0').slice(0, 64).replace(/[^a-f0-9]/g, '0'),
      role: 'independent' as const,
      dimensions: strong
        ? { correctness: 40, completeness: 25, provenance: 20, clarity: 15 }
        : { correctness: 30, completeness: 20, provenance: 15, clarity: 10 },
      criticalControls: controls,
      evidenceDigest: mapping.packages[label as 'A' | 'B'].evidenceDigest!,
    }));
  }));
}

function writeGrading(fixtureResult: ReturnType<typeof fixture>, overrides: Record<string, unknown> = {}) {
  const evidenceBytes = readFileSync(join(fixtureResult.packageDir, 'blind-packages.json'));
  const scores = scoresFor(fixtureResult.packaged);
  writeFileSync(join(fixtureResult.gradingDir, 'scores.json'), JSON.stringify(scores));
  writeFileSync(join(fixtureResult.gradingDir, 'summary.json'), JSON.stringify({
    evidenceDigest: createHash('sha256').update(evidenceBytes).digest('hex'), incompleteChunks: [], failures: 0,
    scores: scores.length, graderIdentity: 'test-grader', dryRun: true, usage: { unknown: false }, ...overrides,
  }));
  return scores;
}

describe('offline blind quality scorer driver', () => {
  it('binds grader scores to sealed packages and writes a deterministic quality report', async () => {
    const fixtureResult = fixture();
    writeGrading(fixtureResult);
    const result = await runQualityScorerDriver(fixtureResult);
    expect(result.rows).toBe(2);
    expect(result.eligibleRows).toBe(2);
    expect(result.qualityStatus).toBe('PASS');
    expect(result.status).toBe('DRY_RUN');
    expect(result.overall.pointDifference).toBeGreaterThan(0);
    const written = JSON.parse(readFileSync(join(fixtureResult.outDir, 'quality-report.json'), 'utf8'));
    expect(written.evidenceDigest).toBe(result.evidenceDigest);
    expect(written.quality.rows).toHaveLength(2);
  });

  it('marks incomplete grading conservatively instead of claiming a pass', async () => {
    const fixtureResult = fixture();
    writeGrading(fixtureResult, { incompleteChunks: [3] });
    const result = await runQualityScorerDriver(fixtureResult);
    expect(result.status).toBe('DRY_RUN');
    expect(result.gradingIncomplete).toBe(true);
  });


  it('reuses no existing output directory, preventing report overwrite races', async () => {
    const fixtureResult = fixture();
    writeGrading(fixtureResult);
    await runQualityScorerDriver(fixtureResult);
    await expect(runQualityScorerDriver(fixtureResult)).rejects.toThrow('already exists');
  });

  it('rejects grading evidence bound to different package bytes', async () => {
    const fixtureResult = fixture();
    writeGrading(fixtureResult, { evidenceDigest: '0'.repeat(64) });
    await expect(runQualityScorerDriver(fixtureResult)).rejects.toThrow('evidence digest');
  });
});
