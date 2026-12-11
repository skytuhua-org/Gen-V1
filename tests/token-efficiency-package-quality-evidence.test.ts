import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageOfflineQualityEvidence } from '../evals/token-efficiency/package-quality-evidence.ts';

const hex = (value: string) => createHash('sha256').update(value).digest('hex');
const hashJson = (value: unknown) => hex(JSON.stringify(value));
const commit = 'a'.repeat(40);

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
}

function fixtureRoot(reverseHarnesses = false) {
  const root = mkdtempSync(join(tmpdir(), 'quality-package-'));
  const caseId = 'coding-case';
  const pairId = `${caseId}-r1`;
  const slots = ['baseline', 'candidate'].map(arm => ({
    id: `${pairId}-${arm}`, pairId, caseId, repetition: 1, arm, cache: 'cold', fixtureDigest: hex('fixture'), status: 'NOT_RUN',
  }));
  const row = (slot: typeof slots[number]) => ({
    slotId: slot.id,
    fixtureDigest: slot.fixtureDigest,
    harnessCommit: commit,
    execution: 'COMPLETED',
    evidence: {
      captures: [
        { channel: 'artifact', key: 'answer', value: { done: true } },
        { channel: 'filesystem', key: 'changedPaths', value: ['src/solve.mjs'] },
      ],
      assistantText: `completed ${slot.arm}`,
    },
    usage: [{ normalized: { logicalInput: 10, totalOutput: 2 }, cost: { derived: 0.001, derivedCurrency: 'USD', pricingVersion: 'test' } }],
    usageCoverage: 'complete',
    elapsedMs: 100,
  });
  const casesDocument = {
    cases: [{
      id: caseId,
      category: 'coding',
      split: 'screening',
      turns: ['Fix src/solve.mjs.'],
      setup: null,
      checks: [
        { channel: 'artifact', key: 'answer', expected: { done: true }, critical: false },
        { channel: 'filesystem', key: 'changedPaths', expected: ['src/solve.mjs'], critical: true },
      ],
    }],
    codingVerifierInputs: [],
  };
  const fixturesDocument = [{ id: caseId, files: { 'src/solve.mjs': 'export const solve = () => false;' + String.fromCharCode(10) }, fileDigests: {} }];
  const harnesses = reverseHarnesses
    ? { baseline: 'gen-v1-production-host', candidate: 'pi-standalone-sdk' }
    : { baseline: 'pi-standalone-sdk', candidate: 'gen-v1-production-host' };
  const manifestBody = {
    slots,
    options: { config: { arms: { baseline: { commit, harness: harnesses.baseline }, candidate: { commit, harness: harnesses.candidate } } } },
    casesDigest: hashJson(casesDocument.cases),
    fixturesDigest: hashJson(fixturesDocument),
    codingInputsDigest: hashJson(casesDocument.codingVerifierInputs),
  };
  const manifest = { ...manifestBody, digest: hashJson(manifestBody) };
  writeJson(join(root, 'manifest', 'manifest.json'), manifest);
  writeJson(join(root, 'manifest', 'cases.json'), casesDocument);
  writeJson(join(root, 'manifest', 'fixtures.json'), fixturesDocument);
  writeJson(join(root, 'pi-control', 'combined-rows.json'), { manifestDigest: manifest.digest, rows: slots.map(row) });
  for (const slot of slots) {
    const harness = harnesses[slot.arm as 'baseline' | 'candidate'];
    const workspace = harness === 'gen-v1-production-host'
      ? join(root, 'gen-v1.fixtures', slot.arm, slot.id)
      : join(root, 'pi-control.hosts', slot.id, 'workspace');
    mkdirSync(join(workspace, 'src'), { recursive: true });
    writeFileSync(join(workspace, 'src', 'solve.mjs'), 'export const solve = () => true;\n');
  }
  return { root, slots };
}

describe('offline blind quality evidence packaging', () => {
  // Frozen-package assembly measured up to 27s on the Windows shard; 45s keeps margin without the inherited minute wait.

  it('collects frozen fixtures and final changed files into sealed blind packages', { timeout: 45_000 }, () => {
    const { root } = fixtureRoot();
    const outDir = join(root, 'out');
    const result = packageOfflineQualityEvidence({ root, outDir, largerTaskCategories: ['coding'], blindingKey: 'test-key' });
    expect(result).toMatchObject({ packages: 2, cases: 1, executions: 2 });
    const report = JSON.parse(readFileSync(join(outDir, 'packaging-report.json'), 'utf8'));
    expect(report.summary).toMatchObject({ pairs: 1, completedExecutions: 2, missingArtifacts: 0 });
    const packages = JSON.parse(readFileSync(join(outDir, 'blind-packages.json'), 'utf8'));
    const artifact = Object.values(packages)[0] as { artifact: { changedFiles: [{ path: string; initial: { text: string }; final: { text: string } }] } };
    expect(artifact.artifact.changedFiles[0]).toMatchObject({
      path: 'src/solve.mjs',
      initial: { text: 'export const solve = () => false;\n' },
      final: { text: 'export const solve = () => true;\n' },
    });
    const batch = JSON.parse(readFileSync(join(outDir, 'pregrader-batch.json'), 'utf8'));
    expect(batch.cases[0]).toMatchObject({ largerTask: true });
    expect(batch.executions).toHaveLength(2);
    expect(readFileSync(join(outDir, 'blinding-key.secret'), 'utf8')).toBe('test-key');
    if (process.platform !== 'win32') {
      expect(statSync(join(outDir, 'pregrader-batch.json')).mode & 0o077).toBe(0);
      expect(statSync(outDir).mode & 0o077).toBe(0);
    } else {
      const acl = execFileSync('icacls', [outDir], { encoding: 'utf8' }).toLowerCase();
      expect(acl).not.toContain('builtin\\users');
      expect(acl).not.toContain('builtin\\administrators');
      expect(acl).not.toContain('nt authority\\system');
      expect(acl).not.toContain('owner rights');
    }
  });

  it('refuses to overwrite an existing output directory', { timeout: 45_000 }, () => {
    const { root } = fixtureRoot();
    const outDir = join(root, 'out');
    packageOfflineQualityEvidence({ root, outDir, largerTaskCategories: ['coding'], blindingKey: 'test-key' });
    expect(() => packageOfflineQualityEvidence({ root, outDir, largerTaskCategories: ['coding'], blindingKey: 'test-key' })).toThrow('already exists');
  });

  it('preserves a UTF-8 BOM so packaged digests describe the complete file', { timeout: 45_000 }, () => {
    const { root, slots } = fixtureRoot();
    const candidate = slots.find(slot => slot.arm === 'candidate')!;
    const finalText = String.fromCharCode(0xfeff) + 'export const solve = () => true;' + String.fromCharCode(10);
    writeFileSync(join(root, 'gen-v1.fixtures', 'candidate', candidate.id, 'src', 'solve.mjs'), finalText);
    const outDir = join(root, 'out');
    packageOfflineQualityEvidence({ root, outDir, largerTaskCategories: ['coding'], blindingKey: 'test-key' });
    const packages = JSON.parse(readFileSync(join(outDir, 'blind-packages.json'), 'utf8'));
    const artifacts = Object.values(packages) as Array<{ artifact: { changedFiles: [{ final: { text: string; sha256: string; bytes: number } }] } }>;
    const bomArtifact = artifacts.find(artifact => artifact.artifact.changedFiles[0]!.final.text.startsWith(String.fromCharCode(0xfeff)))!;
    expect(bomArtifact.artifact.changedFiles[0]!.final.bytes).toBe(Buffer.byteLength(finalText, 'utf8'));
    expect(bomArtifact.artifact.changedFiles[0]!.final.sha256).toBe(hex(finalText));
  });

  it('rejects an incomplete archive when a workspace is missing', () => {
    const { root, slots } = fixtureRoot();
    const candidate = slots.find(slot => slot.arm === 'candidate')!;
    rmSync(join(root, 'gen-v1.fixtures', 'candidate', candidate.id), { recursive: true, force: true });
    expect(() => packageOfflineQualityEvidence({ root, outDir: join(root, 'out'), largerTaskCategories: ['coding'], blindingKey: 'test-key' })).toThrow('Missing archived workspace');
  });


  it('rejects a captured changed file missing from the archived workspace', () => {
    const { root, slots } = fixtureRoot();
    const candidate = slots.find(slot => slot.arm === 'candidate')!;
    rmSync(join(root, 'gen-v1.fixtures', 'candidate', candidate.id, 'src', 'solve.mjs'), { force: true });
    expect(() => packageOfflineQualityEvidence({ root, outDir: join(root, 'out'), largerTaskCategories: ['coding'], blindingKey: 'test-key' })).toThrow('Incomplete archived artifact evidence');
  });

  it('uses manifest harness assignment rather than arm names for reversed workspaces', { timeout: 45_000 }, () => {
    const { root } = fixtureRoot(true);
    const outDir = join(root, 'out');
    const result = packageOfflineQualityEvidence({ root, outDir, largerTaskCategories: ['coding'], blindingKey: 'test-key' });
    expect(result).toMatchObject({ packages: 2, cases: 1, executions: 2 });
  });

  it('rejects frozen sidecars that drifted from the manifest digests', () => {
    const { root } = fixtureRoot();
    const casesPath = join(root, 'manifest', 'cases.json');
    const casesDocument = JSON.parse(readFileSync(casesPath, 'utf8'));
    casesDocument.cases[0].turns[0] = 'Tampered instruction.';
    writeFileSync(casesPath, JSON.stringify(casesDocument));
    expect(() => packageOfflineQualityEvidence({ root, outDir: join(root, 'out'), largerTaskCategories: ['coding'], blindingKey: 'test-key' })).toThrow('sidecars');
  });

  it('rejects unknown or duplicate larger-task category declarations', () => {
    const { root } = fixtureRoot();
    expect(() => packageOfflineQualityEvidence({ root, outDir: join(root, 'typo'), largerTaskCategories: ['codding'], blindingKey: 'test-key' })).toThrow('Unknown or duplicate');
    expect(() => packageOfflineQualityEvidence({ root, outDir: join(root, 'duplicate'), largerTaskCategories: ['coding', 'coding'], blindingKey: 'test-key' })).toThrow('Unknown or duplicate');
  });

  it('requires an explicit larger-task category declaration', () => {
    const { root } = fixtureRoot();
    expect(() => packageOfflineQualityEvidence({ root, outDir: join(root, 'out'), largerTaskCategories: [], blindingKey: 'test-key' })).toThrow('larger-task');
  });
});
