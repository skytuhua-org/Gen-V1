import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

export const REQUIRED_QUALIFICATION_ROWS = Array.from({ length: 23 }, (_, index) => `Q${String(index + 1).padStart(2, '0')}`);
const RESULTS = new Set(['PASS', 'PASS_WITH_EXPLICIT_HOLDS', 'PARTIAL_CASE_COVERAGE', 'PARTIAL_MEASUREMENT_SCOPE', 'BLOCKED', 'NOT_RUN']);

export interface QualificationInventoryRow {
  id: string;
  requirement: string;
  productionCaller: string;
  fixture: string;
  testSources: string[];
  namedCases: string[];
  evidenceArtifact: string;
  observedResult: string;
  platform: string;
  expectedOutcome: { positive: string; negative: string; cancellation: string; recovery: string };
  explicitHold: string | null;
  remainingOwner: string;
}
export interface QualificationInventory {
  rows: QualificationInventoryRow[];
  evidenceArtifactDigests: Record<string, string>;
}
export interface InventoryIO {
  exists(path: string): boolean;
  read(path: string): Uint8Array;
}
export const inventoryIo: InventoryIO = {
  exists: path => existsSync(path),
  read: path => readFileSync(path),
};
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const nonempty = (value: unknown) => typeof value === 'string' && value.trim().length > 0;

export function validateQualificationInventory(input: QualificationInventory, io: InventoryIO = inventoryIo): string[] {
  const errors: string[] = [];
  const rows = Array.isArray(input.rows) ? input.rows : [];
  const ids = rows.map(row => row?.id);
  for (const id of REQUIRED_QUALIFICATION_ROWS) if (!ids.includes(id)) errors.push(`missing required row ${id}`);
  for (const id of ids) if (!REQUIRED_QUALIFICATION_ROWS.includes(id)) errors.push(`unexpected row ${id}`);
  if (new Set(ids).size !== ids.length) errors.push('duplicate qualification row id');
  for (const row of rows) {
    const label = row?.id || 'unknown row';
    for (const field of ['requirement', 'productionCaller', 'fixture', 'evidenceArtifact', 'platform', 'remainingOwner'] as const)
      if (!nonempty(row?.[field])) errors.push(`${label}: missing ${field}`);
    for (const field of ['positive', 'negative', 'cancellation', 'recovery'] as const)
      if (!nonempty(row?.expectedOutcome?.[field])) errors.push(`${label}: missing expected ${field} outcome`);
    if (!RESULTS.has(row?.observedResult)) errors.push(`${label}: unexpected or skipped result ${row?.observedResult}`);
    if (!Array.isArray(row?.testSources) || row.testSources.length === 0) errors.push(`${label}: missing test source`);
    if (!Array.isArray(row?.namedCases) || row.namedCases.length === 0) errors.push(`${label}: missing named case`);
    const cases = Array.isArray(row?.namedCases) ? row.namedCases : [];
    if (new Set(cases).size !== cases.length) errors.push(`${label}: duplicate named case`);
    for (const path of row?.testSources || []) {
      if (!path.startsWith('tests/')) errors.push(`${label}: test source outside tests/: ${path}`);
      if (!io.exists(path)) errors.push(`${label}: missing test source ${path}`);
    }
    if (nonempty(row?.evidenceArtifact) && !io.exists(row.evidenceArtifact)) errors.push(`${label}: missing evidence artifact ${row.evidenceArtifact}`);
    if (row?.observedResult !== 'PASS' && !nonempty(row?.explicitHold)) errors.push(`${label}: non-pass result lacks an explicit hold`);
    if (row?.remainingOwner !== 'NONE' && !nonempty(row?.explicitHold)) errors.push(`${label}: remaining owner lacks an explicit hold`);
  }
  for (const [path, expected] of Object.entries(input.evidenceArtifactDigests || {})) {
    if (!/^[a-f0-9]{64}$/.test(expected)) { errors.push(`invalid evidence digest for ${path}`); continue; }
    if (!io.exists(path)) { errors.push(`missing digest artifact ${path}`); continue; }
    const actual = sha256(io.read(path));
    if (actual !== expected) errors.push(`evidence artifact digest mismatch for ${path}`);
  }
  return errors;
}
