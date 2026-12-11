import { codingVectors, repoScaleScenarios } from './fixtures/workloads.ts';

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

/**
 * Repo-scale holdout cases exercise a multi-file project through its public
 * solve(input) entrypoint. As with the single-file verifier, this source is
 * materialized outside the model-visible workspace; scenario inputs and
 * expectations are evaluator evidence, not task fixtures.
 */
export function repoScaleVerifierSource(caseId: string): string {
  const scenarios = Object.hasOwn(repoScaleScenarios, caseId) ? repoScaleScenarios[caseId] : undefined;
  if (!scenarios) throw new Error('Not a frozen repo-scale evaluation case');
  return [
    "import assert from 'node:assert/strict';",
    "import test from 'node:test';",
    "import { pathToFileURL } from 'node:url';",
    "const root = process.env.TOKEN_EFFICIENCY_DISPOSABLE_FIXTURE;",
    "assert.ok(root, 'Use the sandboxed disposable fixture directory');",
    "const { resolve } = await import('node:path');",
    "const { solve } = await import(pathToFileURL(resolve(root, 'src/index.mjs')).href);",
    "assert.equal(typeof solve, 'function');",
    'const scenarios = ' + JSON.stringify(scenarios) + ';',
    "const actual = [];",
    "let inputsUnchanged = true;",
    "for (const [name, input, expected] of scenarios) {",
    "  const before = JSON.stringify(input);",
    "  const result = await solve(input);",
    "  if (JSON.stringify(input) !== before) inputsUnchanged = false;",
    "  actual.push(result);",
    "  test('repo-scale scenario ' + name, () => assert.deepEqual(result, expected));",
    "}",
    "test('scenario inputs are preserved', () => assert.ok(inputsUnchanged));",
    "console.log(JSON.stringify({ repoScaleScenarios: actual, inputsUnchanged }));",
    '',
  ].join('\n');
}
