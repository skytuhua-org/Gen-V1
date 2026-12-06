import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { validateQualificationInventory, type QualificationInventory } from '../scripts/m04-m06-qualification-inventory.ts';

const load = () => JSON.parse(readFileSync('docs/implementation/v3/M04-M06-qualification-inventory-20261203.json', 'utf8')) as QualificationInventory;
const mutate = (change: (inventory: QualificationInventory) => void) => {
  const inventory = load();
  change(inventory);
  return inventory;
};

it('validates the complete Q01-Q23 qualification inventory without hidden skips', () => {
  expect(validateQualificationInventory(load())).toEqual([]);
});

it.each([
  ['missing Q-row', (inventory: QualificationInventory) => { inventory.rows = inventory.rows.filter(row => row.id !== 'Q12'); }, /missing required row Q12/],
  ['missing named case', (inventory: QualificationInventory) => { inventory.rows[0]!.namedCases = []; }, /Q01: missing named case/],
  ['duplicate case', (inventory: QualificationInventory) => { inventory.rows[0]!.namedCases[1] = inventory.rows[0]!.namedCases[0]!; }, /Q01: duplicate named case/],
  ['wrong source hash', (inventory: QualificationInventory) => { inventory.evidenceArtifactDigests['docs/implementation/v3/M04-verification.json'] = '0'.repeat(64); }, /digest mismatch/],
  ['unexpected skip', (inventory: QualificationInventory) => { inventory.rows[0]!.observedResult = 'SKIPPED'; }, /unexpected or skipped result/],
] as const)('rejects a fixture with %s', (_name, change, pattern) => {
  expect(validateQualificationInventory(mutate(change)).join('\n')).toMatch(pattern);
});
