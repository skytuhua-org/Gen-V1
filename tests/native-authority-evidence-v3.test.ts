import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import type { NativeAuthorityEvidence } from '../scripts/native-authority-evidence.ts';

const artifactPath = 'docs/review-evidence/issue-3503/native-authority-residual-evidence.json';
const markdownPath = 'docs/review-evidence/issue-3503/native-authority-residual-evidence.md';
const reconciliationPath = 'docs/verification/m02s01-native-authority-evidence-reconciliation-r1.md';
const requiredLanes = [
  'T02-SIGNED-SINGLE-USE-APPROVAL-DURABLE-RECEIPT',
  'T02-STALE-FORGED-GRANT-ZERO-DISPATCH',
  'T02-HARD-KILL-RESTART-EFFECT-COUNTS',
  'T02-CANCEL-LATE-PUBLICATION-RETENTION',
  'T05-NATIVE-SETTLEMENT',
  'T05-CONCURRENT-ADVISORY-DENIAL',
  'T05-LIVE-REVOCATION',
  'T05-ACTUAL-LOADED-HOST-IDENTITY',
  'T05-SECRET-DELIVERY-COVERAGE',
];

async function artifact(): Promise<NativeAuthorityEvidence> {
  return JSON.parse(await readFile(artifactPath, 'utf8')) as NativeAuthorityEvidence;
}

it('publishes every required native authority and residual T05 lane exactly once', async () => {
  const evidence = await artifact();
  expect(evidence.schemaVersion).toBe(1);
  expect(evidence.kind).toBe('NATIVE_AUTHORITY_RESIDUAL_EVIDENCE_V1');
  expect(evidence.evidenceClass).toBe('COMMAND_BOUND_CURRENT_SOURCE_TEST_MATRIX');
  expect(evidence.platform).toBe('win32');
  expect(evidence.lanes.map(lane => lane.id).sort()).toEqual([...requiredLanes].sort());
  expect(new Set(evidence.lanes.map(lane => lane.id)).size).toBe(requiredLanes.length);
  for (const lane of evidence.lanes) {
    expect(lane.status).toBe('PASS');
    expect(lane.requirement.length).toBeGreaterThan(20);
    expect(lane.evidenceBoundary.length).toBeGreaterThan(20);
    expect(lane.limitations.length).toBeGreaterThan(0);
    expect(lane.commandIds.length).toBeGreaterThan(0);
  }
});

it('keeps every PASS lane bound to a zero-exit command and truthful limitations', async () => {
  const evidence = await artifact();
  const commands = new Map(evidence.commands.map(command => [command.id, command]));
  for (const lane of evidence.lanes) {
    for (const id of lane.commandIds) {
      const command = commands.get(id);
      expect(command, `${lane.id} missing ${id}`).toBeDefined();
      expect(command?.exitCode).toBe(0);
      expect(command?.passedTests).toBeGreaterThan(0);
      expect(command?.signal).toBeNull();
      expect(command?.durationMs).toBeGreaterThan(0);
      expect(command?.argv).toContain('run');
      expect(command?.testFiles.length).toBeGreaterThan(0);
    }
  }
  const limitations = [...evidence.limitations, ...evidence.lanes.flatMap(lane => lane.limitations)].join('\n');
  expect(limitations).toContain('not milestone acceptance');
  expect(limitations).toContain('No production provider credentials');
  expect(limitations).toContain('no organizational signer custody');
  expect(limitations).toContain('no live OSV/network advisory proof');
  expect(limitations).toContain('skipped native tests never count as PASS');
  expect(limitations).toContain('not a merge freeze');
});

it('pins the evidence harness while preserving production-source provenance', async () => {
  const evidence = await artifact();
  expect(evidence.sourceInputs.length).toBeGreaterThan(10);
  expect(new Set(evidence.sourceInputs.map(input => input.path)).size).toBe(evidence.sourceInputs.length);
  expect(evidence.sourceInputs.some(input => input.role === 'production-provenance')).toBe(true);
  for (const input of evidence.sourceInputs) {
    if (input.role !== 'evidence-harness') continue;
    const current = createHash('sha256').update(await readFile(input.path)).digest('hex');
    expect(current, input.path).toBe(input.sha256);
  }
  for (const path of [
    'tests/native-authority-proof-v3.test.mjs',
    'tests/tool-effect-hard-crash-v3.test.mjs',
    'tests/protected-effect-host-v3.test.mjs',
    'tests/runtime-worker-settlement.test.ts',
    'tests/plugin-advisory-composition-v3.test.ts',
    'tests/secret-resolution-races-v3.test.ts',
    'packages/core/host-effect-authenticator.ts',
    'packages/core/tool-effects.ts',
    'scripts/native-authority-evidence.ts',
  ]) expect(evidence.sourceInputs.map(input => input.path)).toContain(path);
});

it('publishes a human-readable markdown matrix with lane boundaries and command results', async () => {
  const [evidence, markdown] = await Promise.all([artifact(), readFile(markdownPath, 'utf8')]);
  expect(markdown).toContain('command-bound current-source test matrix');
  for (const lane of evidence.lanes) {
    expect(markdown).toContain(`\`${lane.id}\``);
    expect(markdown).toContain(lane.evidenceBoundary);
  }
  for (const command of evidence.commands) expect(markdown).toContain(`\`${command.id}\``);
  expect(markdown).toContain('not milestone acceptance');
});

it('publishes the append-only native-authority reconciliation without acceptance overclaim', async () => {
  const reconciliation = await readFile(reconciliationPath, 'utf8');
  expect(reconciliation).toContain('append-only reconciliation');
  expect(reconciliation).toContain('374b529406d90059fdbab1dce1bc5e54bd60916e');
  expect(reconciliation).toContain('post-cancel admission');
  expect(reconciliation).toContain('CANCELLED_RUN');
  expect(reconciliation).toContain('HOLD_NATIVE_AUTHORITY_PROOF');
  expect(reconciliation).toContain('No M03 acceptance, independent review, operator approval, production trust anchor, or activation is claimed');
});
