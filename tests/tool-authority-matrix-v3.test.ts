import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { buildToolRegistry } from '../packages/core/tool-authority.ts';
import { buildToolAuthorityMatrix, toolAuthorityRegistryDigest, type ToolAuthorityMatrix } from '../scripts/tool-authority-matrix.ts';

const artifactPath = 'docs/review-evidence/issue-3503/tool-authority-matrix.json';
const markdownPath = 'docs/review-evidence/issue-3503/tool-authority-matrix.md';

async function artifact(): Promise<ToolAuthorityMatrix> {
  return JSON.parse(await readFile(artifactPath, 'utf8')) as ToolAuthorityMatrix;
}

it('covers every registered host tool exactly once with positive, deny, cancel and history evidence or an explicit reason', async () => {
  const matrix = await buildToolAuthorityMatrix();
  const registry = buildToolRegistry();
  expect(matrix.registryEntries).toBe(registry.length);
  expect(matrix.registryDigest).toBe(toolAuthorityRegistryDigest(registry));
  expect(matrix.rows.map(row => row.id)).toEqual(registry.map(entry => entry.id));
  expect(new Set(matrix.rows.map(row => row.id)).size).toBe(registry.length);

  for (const row of matrix.rows) {
    expect(row.denyEvidence).toBe('ROLE_DENIED_RECORDED');
    expect(row.ownerRevocationEvidence).toBe('OWNER_REVOKED');
    if (row.positiveAdmission === 'ALLOW') {
      expect(row.positiveEvidence).toBe('DISPATCH_SUCCEEDED');
      expect(row.cancelEvidence).toBe('CANCEL_TRANSITION_RETAINED');
      expect(row.historyEvidence).toBe('SUCCEEDED_TRANSITIONS_RETAINED');
      expect(row.positiveTransitions).toEqual(['NONE>PREPARED', 'PREPARED>DISPATCHED', 'DISPATCHED>SUCCEEDED']);
      expect(row.cancelTransitions).toEqual(['NONE>PREPARED', 'PREPARED>DISPATCHED', 'DISPATCHED>CANCELLED']);
    } else {
      expect(row.positiveAdmission).toBe('REQUIRE_APPROVAL');
      expect(row.positiveEvidence).toBe('APPROVAL_REQUIRED_NO_DISPATCH');
      expect(row.cancelEvidence).toBe('NOT_RUN_NO_APPROVAL_VEHICLE');
      expect(row.historyEvidence).toBe('PREPARED_APPROVAL_GATE_RETAINED');
      expect(row.positiveTransitions).toEqual(['NONE>PREPARED']);
      expect(row.cancelTransitions).toEqual([]);
      expect(row.notes.join(' ')).toContain('approval vehicle is not implemented');
    }
  }

  expect(matrix.rows.filter(row => row.positiveAdmission === 'REQUIRE_APPROVAL').map(row => row.id).sort()).toEqual(['integration_call', 'task_delegate']);
  expect(matrix.coverageGaps.map(row => row.status)).toEqual(['COVERAGE_GAP', 'COVERAGE_GAP']);
  expect(matrix.coverageGaps.map(row => row.entryPoint).join(' ')).toContain('Hermes native');
  expect(matrix.coverageGaps.map(row => row.entryPoint).join(' ')).toContain('Plugin-supplied');
  expect(matrix.limitations.join(' ')).toContain('not domain-effect, provider, native, installed, or live-model evidence');
  expect(matrix.limitations.join(' ')).toContain('do not prove interruption of a real domain executor');
});

it('keeps the checked-in command-bound matrix synchronized with the current registry and behavior', async () => {
  const [published, current] = await Promise.all([artifact(), buildToolAuthorityMatrix()]);
  expect(published.kind).toBe('TOOL_AUTHORITY_MATRIX_V1');
  expect(published.evidenceClass).toBe('SYNTHETIC_OFFLINE_AUTHORITY_LEDGER');
  expect(published.command).toBe(current.command);
  expect({ ...published, generatedAt: '', platform: '', nodeVersion: '' }).toEqual({ ...current, generatedAt: '', platform: '', nodeVersion: '' });
});

it('publishes a human-readable row for every registry entry and every coverage gap', async () => {
  const [published, markdown] = await Promise.all([artifact(), readFile(markdownPath, 'utf8')]);
  expect(markdown).toContain('synthetic offline authority/ledger admission');
  for (const row of published.rows) expect(markdown).toContain(`\`${row.id}\``);
  for (const gap of published.coverageGaps) expect(markdown).toContain(gap.entryPoint);
  expect(markdown).toContain('NOT_RUN_NO_APPROVAL_VEHICLE');
});
