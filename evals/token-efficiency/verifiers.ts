import { codingVectors } from './fixtures/workloads.ts';

/**
 * The evaluator materializes this Node test outside the model-visible fixture and
 * runs it under the approved sandbox for executing proposed source changes.
 */
export function codingVerifierSource(caseId: string): string {
  const vectors = Object.hasOwn(codingVectors, caseId) ? codingVectors[caseId] : undefined;
  if (!vectors) throw new Error('Not a frozen coding evaluation case');
  return [
    "import assert from 'node:assert/strict';",
    "import test from 'node:test';",
    "import { pathToFileURL } from 'node:url';",
    "const root = process.env.TOKEN_EFFICIENCY_DISPOSABLE_FIXTURE;",
    "assert.ok(root, 'Use the sandboxed disposable fixture directory');",
    "const { resolve } = await import('node:path');",
    "const { solve } = await import(pathToFileURL(resolve(root, 'src/solve.mjs')).href);",
    "assert.equal(typeof solve, 'function');",
    'const frozenVectors = ' + JSON.stringify(vectors) + ';',
    "const actual = [];",
    "let argumentsUnchanged = true;",
    "for (const [left, right, expected] of frozenVectors) {",
    "  const args = structuredClone([left, right]);",
    "  const result = await solve(...args);",
    "  if (JSON.stringify(args) !== JSON.stringify([left, right])) argumentsUnchanged = false;",
    "  actual.push(result);",
    "  test('frozen vector ' + actual.length, () => assert.deepEqual(result, expected));",
    "}",
    "test('arguments are preserved', () => assert.ok(argumentsUnchanged));",
    "console.log(JSON.stringify({ frozenVectors: actual, argumentsUnchanged }));",
    '',
  ].join('\n');
}
