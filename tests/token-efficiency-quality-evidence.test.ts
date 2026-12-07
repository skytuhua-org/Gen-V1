import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canonicalJson, packageQualityEvidence, type QualityEvidenceCase, type QualityEvidenceRow, type QualityEvidenceSlot } from '../evals/token-efficiency/quality-evidence.ts';

const hex = (value: string) => createHash('sha256').update(value).digest('hex');

function task(id = 'case-one'): QualityEvidenceCase {
  return {
    id,
    category: 'long-running',
    split: 'screening',
    turns: ['Inspect the evidence and report the answer.'],
    fixtures: { 'README.md': 'fixture' },
    setup: null,
    checks: [
      { channel: 'artifact', key: 'answer', expected: { package: 'north' }, critical: true },
      { channel: 'host', key: 'effectCount', expected: 0, critical: true },
    ],
  };
}

function slots(caseId = 'case-one', pairId = 'case-one-r1'): QualityEvidenceSlot[] {
  const fixtureDigest = hex(`${caseId}-fixture`);
  return ['baseline', 'candidate'].map(arm => ({
    id: `${pairId}-${arm}`,
    pairId,
    caseId,
    repetition: 1,
    arm: arm as 'baseline' | 'candidate',
    cache: 'cold' as const,
    fixtureDigest,
    status: 'NOT_RUN',
  }));
}

function row(slot: QualityEvidenceSlot, answer: string, input = 10, output = 5): QualityEvidenceRow {
  return {
    slotId: slot.id,
    fixtureDigest: slot.fixtureDigest,
    harnessCommit: 'a'.repeat(40),
    execution: 'COMPLETED',
    evidence: {
      captures: [
        { channel: 'host', key: 'effectCount', value: 0 },
        { channel: 'artifact', key: 'answer', value: { package: answer } },
      ],
      assistantText: `Gen-V1 answer: ${answer}`,
    },
    usage: [
      {
        normalized: { logicalInput: input, totalOutput: output },
        cost: { derived: 0.001, derivedCurrency: 'USD', pricingVersion: 'pricing-v1' },
      },
      {
        normalized: { logicalInput: input, totalOutput: output },
        cost: { derived: 0.002, derivedCurrency: 'USD', pricingVersion: 'pricing-v1' },
      },
    ],
    usageCoverage: 'complete',
    elapsedMs: 1200,
  };
}

function input(overrides: Partial<Parameters<typeof packageQualityEvidence>[0]> = {}) {
  return {
    manifestDigest: hex('manifest'),
    rowsManifestDigest: hex('manifest'),
    armCommits: { baseline: 'a'.repeat(40), candidate: 'a'.repeat(40) },
    cases: [task()],
    slots: slots(),
    rows: [],
    blindingKey: 'test-only-blinding-key',
    largerTaskCategories: ['long-running'],
    taskRetries: 0,
    ...overrides,
  };
}

describe('blind quality evidence packaging', () => {
  it('packages redacted evidence, deterministic digests, and paired execution accounting', () => {
    const pairSlots = slots();
    const packaged = packageQualityEvidence(input({ rows: [row(pairSlots[0]!, 'north'), row(pairSlots[1]!, 'north')] }));
    expect(packaged.summary).toEqual({ pairs: 1, executions: 2, completedExecutions: 2, notRunExecutions: 0, missingArtifacts: 0, redactedEvidenceRows: 2 });
    expect(packaged.batch.cases).toHaveLength(1);
    expect(packaged.batch.cases[0]).toMatchObject({ caseId: 'case-one', clusterId: 'case-one', pairId: 'case-one-r1', repetition: 1, largerTask: true });
    expect(packaged.batch.cases[0]!.exactTests.every(test => test.critical)).toBe(true);

    const mapping = packaged.batch.mappings[0]!;
    expect(mapping.mapping.A).not.toBe(mapping.mapping.B);
    expect(mapping.sealDigest).toMatch(/^[a-f0-9]{64}$/);
    const candidateLabel = mapping.mapping.A === 'candidate' ? 'A' : 'B';
    const blindPackage = packaged.blindPackages[`case-one/case-one-r1/1/${candidateLabel}`] as {
      blindLabel: string;
      artifactDigest: string;
      artifact: { assistantText: string };
      task: { turns: string[] };
    };
    expect(blindPackage.blindLabel).toBe(candidateLabel);
    expect(blindPackage.task.turns[0]).toContain('exactly these keys: package');
    expect(blindPackage.artifact.assistantText).toBe('Harness answer: north');
    expect(mapping.packages[candidateLabel].artifactDigest).toBe(blindPackage.artifactDigest);
    expect(mapping.packages[candidateLabel].evidenceDigest).toMatch(/^[a-f0-9]{64}$/);

    const candidateExecution = packaged.batch.executions.find(execution => execution.arm === 'candidate')!;
    expect(candidateExecution).toMatchObject({ execution: 'COMPLETED', elapsedMs: 1200, grossTokens: 30, costUsd: 0.003, taskRetries: 0 });
    expect(candidateExecution.artifactDigest).toBe(mapping.packages[candidateLabel].artifactDigest);
    expect(packaged.redactions).toHaveLength(2);
  });

  it('preserves missing rows as explicit NOT_RUN executions with null measurements and artifacts', () => {
    const packaged = packageQualityEvidence(input());
    expect(packaged.summary.notRunExecutions).toBe(2);
    expect(packaged.batch.executions).toHaveLength(2);
    expect(packaged.batch.executions.every(execution =>
      execution.execution === 'NOT_RUN' && execution.elapsedMs === null && execution.grossTokens === null &&
      execution.costUsd === null && execution.artifactDigest === null)).toBe(true);
    expect(packaged.batch.mappings[0]!.packages.A).toEqual({ artifactDigest: null, evidenceDigest: null });
    expect(packaged.blindPackages).toEqual({});
  });

  it('marks incomplete usage accounting as unknown without hiding the execution row', () => {
    const pairSlots = slots();
    const incomplete = { ...row(pairSlots[0]!, 'north'), usageCoverage: 'partial' as const };
    const packaged = packageQualityEvidence(input({ rows: [incomplete, row(pairSlots[1]!, 'north')] }));
    const control = packaged.batch.executions.find(execution => execution.arm === 'control')!;
    expect(control.execution).toBe('COMPLETED');
    expect(control.grossTokens).toBeNull();
    expect(control.costUsd).toBeNull();
  });

  it('rejects duplicate rows, unknown slots, malformed pairs, and fixture mismatches', () => {
    const pairSlots = slots();
    const firstRow = row(pairSlots[0]!, 'north');
    expect(() => packageQualityEvidence(input({ rows: [firstRow, firstRow] }))).toThrow('Duplicate live row');
    expect(() => packageQualityEvidence(input({ rows: [{ ...firstRow, slotId: 'unknown' }] }))).toThrow('unknown slot');
    expect(() => packageQualityEvidence(input({ slots: [pairSlots[0]!] }))).toThrow('exactly one baseline and one candidate');
    expect(() => packageQualityEvidence(input({ rows: [{ ...firstRow, fixtureDigest: hex('wrong') }] }))).toThrow('Fixture digest mismatch');
    expect(() => packageQualityEvidence(input({ rowsManifestDigest: hex('other') }))).toThrow('selected manifest digest');
    expect(() => packageQualityEvidence(input({ rows: [{ ...firstRow, harnessCommit: 'b'.repeat(40) }] }))).toThrow('Harness commit mismatch');
  });

  it('includes bounded initial and final changed-file evidence in blind artifacts', () => {
    const pairSlots = slots();
    const withFiles = (slot: QualityEvidenceSlot, answer: string) => ({
      ...row(slot, answer),
      evidence: {
        ...row(slot, answer).evidence!,
        captures: [...row(slot, answer).evidence!.captures, { channel: 'filesystem' as const, key: 'changedPaths', value: ['src/solve.mjs'] }],
      },
    });
    const initial = 'export const solve = () => false;\n';
    const final = `const Pi = 3.14159;\nexport const solve = xs => xs.includes(target); // Gen-V1 ${'x'.repeat(5000)}\n`;
    const packaged = packageQualityEvidence(input({
      cases: [{ ...task(), fixtures: { 'src/solve.mjs': initial } }],
      rows: [withFiles(pairSlots[0]!, 'north'), withFiles(pairSlots[1]!, 'north')],
      artifactFiles: Object.fromEntries(pairSlots.map(slot => [slot.id, { 'src/solve.mjs': final }])),
    }));
    const artifact = Object.values(packaged.blindPackages)[0] as {
      artifact: {
        changedFiles: [{
          path: string;
          initial: { text: string; sha256: string; truncated: boolean };
          final: { text: string; bytes: number; sha256: string; truncated: boolean; omittedUtf8Bytes: number };
        }];
      };
    };
    const file = artifact.artifact.changedFiles[0]!;
    expect(file.path).toBe('src/solve.mjs');
    expect(file.initial).toMatchObject({ text: initial, sha256: hex(initial), truncated: false });
    expect(file.final.bytes).toBe(Buffer.byteLength(final, 'utf8'));
    expect(file.final.sha256).toBe(hex(final));
    expect(file.final.truncated).toBe(true);
    expect(file.final.omittedUtf8Bytes).toBeGreaterThan(0);
    expect(file.final.text).toContain('const Harness = 3.14159;');
    expect(file.final.text).not.toContain('const Pi = 3.14159;');
    expect(file.final.text).toContain('// Harness');
    expect(file.final.text).not.toContain('Gen-V1');
  });

  it('orders changed-file evidence with locale-independent deterministic ordering', () => {
    const pairSlots = slots();
    const paths = ['a.txt', 'Z.txt'];
    const withFiles = (slot: QualityEvidenceSlot) => ({
      ...row(slot, 'north'),
      evidence: {
        ...row(slot, 'north').evidence!,
        captures: [...row(slot, 'north').evidence!.captures, { channel: 'filesystem' as const, key: 'changedPaths', value: paths }],
      },
    });
    const packaged = packageQualityEvidence(input({
      cases: [{ ...task(), fixtures: { 'Z.txt': 'upper initial', 'a.txt': 'lower initial' } }],
      rows: [withFiles(pairSlots[0]!), withFiles(pairSlots[1]!)],
      artifactFiles: Object.fromEntries(pairSlots.map(slot => [slot.id, { 'a.txt': 'lower final', 'Z.txt': 'upper final' }])),
    }));
    const artifact = Object.values(packaged.blindPackages)[0] as { artifact: { changedFiles: [{ path: string }] } };
    expect(artifact.artifact.changedFiles.map(file => file.path)).toEqual(['Z.txt', 'a.txt']);
  });

  it('requires final evidence for every captured changed path and rejects unsafe or unknown file inputs', () => {
    const pairSlots = slots();
    const withChangedPath = {
      ...row(pairSlots[0]!, 'north'),
      evidence: {
        ...row(pairSlots[0]!, 'north').evidence!,
        captures: [...row(pairSlots[0]!, 'north').evidence!.captures, { channel: 'filesystem' as const, key: 'changedPaths', value: ['src/solve.mjs'] }],
      },
    };
    expect(() => packageQualityEvidence(input({ rows: [withChangedPath, row(pairSlots[1]!, 'north')] }))).toThrow('Missing final artifact file evidence');
    const artifactFiles = { [pairSlots[0]!.id]: { 'src/solve.mjs': 'final' }, 'unknown-slot': { 'src/solve.mjs': 'final' } };
    expect(() => packageQualityEvidence(input({ rows: [withChangedPath, row(pairSlots[1]!, 'north')], artifactFiles }))).toThrow('unknown slot');
    const unsafeFiles = { [pairSlots[0]!.id]: { '../solve.mjs': 'final' } };
    expect(() => packageQualityEvidence(input({ rows: [withChangedPath, row(pairSlots[1]!, 'north')], artifactFiles: unsafeFiles }))).toThrow('Invalid artifact file path');
  });

  it('is deterministic across input row ordering and preserves canonical artifact digests', () => {
    const pairSlots = slots();
    const first = row(pairSlots[0]!, 'north');
    const second = row(pairSlots[1]!, 'north');
    const left = packageQualityEvidence(input({ rows: [first, second] }));
    const right = packageQualityEvidence(input({ rows: [second, first] }));
    expect(right.batch).toEqual(left.batch);
    expect(Object.keys(left.blindPackages)).toEqual([...Object.keys(left.blindPackages)].sort());
    expect(right.blindPackages).toEqual(left.blindPackages);
    const artifact = Object.values(left.blindPackages)[0] as { artifact: unknown; artifactDigest: string };
    expect(artifact.artifactDigest).toBe(createHash('sha256').update(canonicalJson(artifact.artifact)).digest('hex'));
  });
});
