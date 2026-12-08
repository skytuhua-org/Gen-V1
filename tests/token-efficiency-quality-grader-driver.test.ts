import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runQualityGraderDriver, type QualityGraderDriverOptions } from '../evals/token-efficiency/quality-grader-driver.ts';
import type { GraderInvoker } from '../evals/token-efficiency/quality-grader.ts';

function blindPackage(caseOrdinal: number, label: 'A' | 'B') {
  return {
    version: 'gen-v1-blind-quality-evidence-v1',
    caseId: `case-${caseOrdinal}`,
    pairId: `case-${caseOrdinal}-r1`,
    repetition: 1,
    blindLabel: label,
    task: { category: 'coding', split: 'screening', turns: ['Fix the file.'], exactTests: [{ key: 'answer' }] },
    artifactDigest: 'a'.repeat(64),
    artifact: { assistantText: 'completed' },
  };
}

function inputDir(count = 3) {
  const dir = mkdtempSync(join(tmpdir(), 'grader-driver-input-'));
  const packages = Object.fromEntries(Array.from({ length: count }, (_, index) => [
    `case-${index}/case-${index}-r1/1/${index % 2 ? 'B' : 'A'}`,
    blindPackage(index, index % 2 ? 'B' : 'A'),
  ]));
  writeFileSync(join(dir, 'blind-packages.json'), JSON.stringify(packages));
  return dir;
}

function outDir() {
  return join(mkdtempSync(join(tmpdir(), 'grader-driver-out-parent-')), 'out');
}

function options(overrides: Partial<QualityGraderDriverOptions> = {}): QualityGraderDriverOptions {
  return { inputDir: inputDir(), outDir: outDir(), dryRun: true, chunkSize: 2, concurrency: 2, costCap: 1, ...overrides };
}

describe('offline blind quality grader driver', () => {
  it('grades selected packages in resumable deterministic chunks with explicit dry-run identity', async () => {
    const opts = options();
    const summary = await runQualityGraderDriver(opts);
    expect(summary).toMatchObject({
      packages: 3, chunks: 2, completedChunks: 2, incompleteChunks: [], scores: 6, failures: 0,
      stoppedForCostCap: false, stoppedForUnknownUsage: false, dryRun: true,
    });
    expect(summary.usage).toMatchObject({ attempts: 6, inputTokens: 6, outputTokens: 6, unknown: false });
    const scores = JSON.parse(readFileSync(join(opts.outDir, 'scores.json'), 'utf8'));
    expect(scores).toHaveLength(6);
    expect(scores.map((row: { role: string }) => row.role)).toEqual(['independent', 'independent', 'independent', 'independent', 'independent', 'independent']);
    const receipts = JSON.parse(readFileSync(join(opts.outDir, 'receipts.json'), 'utf8'));
    expect(receipts.every((row: { provider: string; ok: boolean }) => row.provider === 'synthetic' && row.ok)).toBe(true);
  });

  it('resumes completed chunks without invoking the grader again', async () => {
    let calls = 0;
    const invoker: GraderInvoker = async () => {
      calls += 1;
      return {
        text: JSON.stringify({
          dimensions: { correctness: 40, completeness: 25, provenance: 20, clarity: 15 },
          criticalControls: { security: true, ownership: true, approval: true, provenance: true, recovery: true, artifactIntegrity: true, requiredUserConstraints: true },
          rationale: 'test',
        }),
        usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.000001 },
        provider: 'test', model: 'test',
      };
    };
    const opts = options({ dryRun: false, invoker, invokerIdentity: 'test-v1' });
    await runQualityGraderDriver(opts);
    expect(calls).toBe(6);
    const second = await runQualityGraderDriver(opts);
    expect(calls).toBe(6);
    expect(second.completedChunks).toBe(2);
  });

  it('stops before later chunks when the documented cost cap is exhausted', async () => {
    const opts = options({ costCap: 0.000001 });
    const summary = await runQualityGraderDriver(opts);
    expect(summary.completedChunks).toBe(1);
    expect(summary.incompleteChunks).toEqual([1]);
    expect(summary.stoppedForCostCap).toBe(true);
    expect(summary.scores).toBe(4);
  });

  it('rejects reused chunks when evidence or grading mode changes', async () => {
    const opts = options();
    await runQualityGraderDriver(opts);
    const liveInvoker: GraderInvoker = async () => { throw new Error('must not be invoked'); };
    await expect(runQualityGraderDriver({ ...opts, dryRun: false, invoker: liveInvoker, invokerIdentity: 'live-v1' })).rejects.toThrow('grader identity');

    const evidencePath = join(opts.inputDir, 'blind-packages.json');
    const evidence = JSON.parse(readFileSync(evidencePath, 'utf8'));
    (Object.values(evidence)[0] as { artifact: { assistantText: string } }).artifact.assistantText = 'changed evidence';
    writeFileSync(evidencePath, JSON.stringify(evidence));
    await expect(runQualityGraderDriver(opts)).rejects.toThrow('evidence digest');
  });

  it('rejects nonpositive package limits before paid grading', async () => {
    await expect(runQualityGraderDriver(options({ maxPackages: -1 }))).rejects.toThrow('maxPackages');
    await expect(runQualityGraderDriver(options({ maxPackages: 0 }))).rejects.toThrow('maxPackages');
  });

  it('stops rather than enforcing an unknown cost cap with missing usage', async () => {
    const invoker: GraderInvoker = async () => ({ text: 'not json', usage: { inputTokens: null, outputTokens: null, costUsd: null }, provider: 'test', model: 'test' });
    const opts = options({ dryRun: false, invoker, invokerIdentity: 'test-v1' });
    const summary = await runQualityGraderDriver(opts);
    expect(summary.completedChunks).toBe(1);
    expect(summary.incompleteChunks).toEqual([1]);
    expect(summary.stoppedForUnknownUsage).toBe(true);
    expect(summary.usage.unknown).toBe(true);
    expect(summary.usage.costUsd).toBeNull();
  });
});
