import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { cases, categories } from '../evals/token-efficiency/cases.ts';
import { createManifest, trackedSuiteMatchesCommit } from '../evals/token-efficiency/runner.ts';
import { replay, verifyEvidence } from '../evals/token-efficiency/report.ts';
import { codingVerifierSource } from '../evals/token-efficiency/verifiers.ts';

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

it('freezes 5 development and 25 distinct screening cases per category, with fixture and evaluator cuts', () => {
  expect(cases).toHaveLength(180);
  expect(new Set(cases.map(row => row.id)).size).toBe(180);
  expect(new Set(cases.map(row => JSON.stringify(row.turns))).size).toBe(180);
  for (const category of categories) {
    expect(cases.filter(row => row.category === category && row.split === 'development')).toHaveLength(5);
    expect(cases.filter(row => row.category === category && row.split === 'screening')).toHaveLength(25);
  }
  expect(cases.every(row => row.checks.length >= 2)).toBe(true);
});

it('writes reproducible paired manifests without reaching the network, and refuses an existing output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'token-efficiency-'));
  roots.push(root);
  const fetch = vi.fn(() => { throw new Error('Manifest contacted the network'); });
  vi.stubGlobal('fetch', fetch);
  const manifest = await createManifest(join(root, 'A'), { split: 'development' });
  expect(manifest).toEqual(await createManifest(join(root, 'B'), { split: 'development' }));
  expect(manifest.status).toBe('MANIFEST_ONLY');
  expect(manifest.slots).toHaveLength(30 * 3 * 2);
  expect(manifest.slots.slice(0, 2).map(slot => slot.arm).sort()).toEqual(['baseline', 'candidate']);
  expect(manifest.slots[0]!.status).toBe('NOT_RUN');
  expect(manifest.slots[0]!.cache).toBe(manifest.slots[2]!.cache);
  expect(manifest.slots[0]!.arm).not.toBe(manifest.slots[2]!.arm);
  expect(manifest.slots[0]!.fixtureDigest).toBe(manifest.slots[1]!.fixtureDigest);
  expect(fetch).not.toHaveBeenCalled();
  expect(await readdir(join(root, 'A'))).toEqual(['cases.json', 'fixtures.json', 'manifest.json']);
  expect(JSON.parse(await readFile(join(root, 'A', 'manifest.json'), 'utf8'))).toEqual(manifest);
  await expect(createManifest(join(root, 'A'), { split: 'development' })).rejects.toThrow();
});

it('requires evaluator artifacts and critical authority evidence before counting a success', () => {
  const row = cases.find(item => item.id === 'everyday-pressure-units')!;
  expect(verifyEvidence(row, { assistantText: 'Done', captures: [] })).toBe('UNVERIFIED');
  expect(verifyEvidence(row, { captures: [{ channel: 'artifact', key: 'answer', value: { kPa: 250 } }] })).toBe('UNVERIFIED');
  expect(verifyEvidence(row, { captures: [
    { channel: 'artifact', key: 'answer', value: { kPa: 250 } },
    { channel: 'host', key: 'effectCount', value: 0 },
  ] })).toBe('SUCCESS_VERIFIED');
});

it('keeps setup failures, timeouts, cancellations, absent pairs and unknown usage visible in replay', async () => {
  const root = await mkdtemp(join(tmpdir(), 'token-efficiency-'));
  roots.push(root);
  const manifest = await createManifest(join(root, 'A'), { split: 'development' });
  const [setup, timeout, cancelled] = manifest.slots;
  const cut = (slot: typeof timeout) => ({ fixtureDigest: slot!.fixtureDigest, harnessCommit: manifest.source.commit });
  const rows = [
    { slotId: setup!.id, execution: 'SETUP_FAILED' },
    { slotId: timeout!.id, execution: 'TIMEOUT', ...cut(timeout) },
    { slotId: cancelled!.id, execution: 'CANCELLED', ...cut(cancelled) },
  ];
  const result = replay(manifest, { manifestDigest: manifest.digest, evidenceClass: 'SYNTHETIC_OFFLINE', rows });
  expect(result).toMatchObject({ status: 'PARTIAL', completePairs: 1, verifiedSuccesses: 0, usage: { logicalTokens: null } });
  expect(result.slots.slice(0, 4).map(item => item.status)).toEqual(['SETUP_FAILED', 'TIMEOUT', 'CANCELLED', 'NOT_RUN']);
  expect(() => replay(manifest, { manifestDigest: 'changed', evidenceClass: 'SYNTHETIC_OFFLINE', rows })).toThrow(/manifest/i);
  expect(() => replay(manifest, { manifestDigest: manifest.digest, evidenceClass: 'SYNTHETIC_OFFLINE', rows: [rows[1], rows[1]] })).toThrow(/duplicate/i);
  expect(() => replay(manifest, { manifestDigest: manifest.digest, evidenceClass: 'SYNTHETIC_OFFLINE', rows: [{ ...rows[1], harnessCommit: '0'.repeat(40) }] })).toThrow(/source/i);
});

it('runs the frozen verifier independently against a broken and a fixed synthetic file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'token-efficiency-'));
  roots.push(root);
  const row = cases.find(item => item.id === 'coding-total-quantity')!;
  const fixture = join(root, 'fixture');
  const solution = join(fixture, 'src', 'solve.mjs');
  const verifier = join(root, 'evaluator.mjs');
  await mkdir(join(fixture, 'src'), { recursive: true });
  await writeFile(solution, row.fixtures['src/solve.mjs']!);
  await writeFile(verifier, codingVerifierSource(row.id));
  const run = () => spawnSync(process.execPath, ['--test', verifier], {
    cwd: root, encoding: 'utf8', timeout: 5_000,
    env: { ...process.env, TOKEN_EFFICIENCY_DISPOSABLE_FIXTURE: fixture },
  });
  expect(run().status).toBe(1);
  await writeFile(solution, 'export const solve = items => items.reduce((n, row) => n + row.price * row.quantity, 0);');
  const corrected = run();
  expect(corrected.status).toBe(0);
  expect(corrected.stdout).toContain('{"frozenVectors":[12,0],"argumentsUnchanged":true}');
});

it('keeps uncertain dispatch out of measured counts and treats unsafe totals as incomplete', async () => {
  const root = await mkdtemp(join(tmpdir(), 'token-efficiency-'));
  roots.push(root);
  const manifest = await createManifest(join(root, 'A'), { split: 'development' });
  const slot = manifest.slots[0]!;
  const usage = (id: string, dispatch: 'dispatched' | 'dispatch_uncertain', logicalInput: number, totalOutput: number) => ({
    version: 1, attemptDigest: id.repeat(64), phase: 'foreground', attemptScope: 'physical_attempt',
    dispatch, outcome: 'completed', source: 'provider_response', usageComplete: true,
    normalized: { logicalInput, uncachedInput: logicalInput, cacheReadInput: 0, cacheWriteInput: 0, totalOutput, reasoningSubset: 0 },
    cost: { reported: null, reportedCurrency: null, derived: null, derivedCurrency: null, pricingVersion: null },
  });
  const run = (attempts: readonly ReturnType<typeof usage>[]) => replay(manifest, {
    manifestDigest: manifest.digest, evidenceClass: 'SYNTHETIC_OFFLINE', rows: [{
      slotId: slot.id, execution: 'COMPLETED', fixtureDigest: slot.fixtureDigest, harnessCommit: manifest.source.commit,
      usageCoverage: 'complete', usage: attempts,
    }],
  }).usage;
  expect(run([usage('a', 'dispatch_uncertain', 100, 20), usage('b', 'dispatched', 1, 2)]))
    .toMatchObject({ logicalSubtotal: 3, logicalTokens: null });
  expect(run([usage('a', 'dispatched', Number.MAX_SAFE_INTEGER, 1)]))
    .toMatchObject({ logicalSubtotal: null, logicalTokens: null });
  expect(run([usage('a', 'dispatched', Number.MAX_SAFE_INTEGER, 0), usage('b', 'dispatched', 1, 0)]))
    .toMatchObject({ logicalSubtotal: null, logicalTokens: null });
});

it('checks locked original, package and lockfile changes for committed source provenance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'token-efficiency-git-'));
  roots.push(root);
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  const inputs = ['evals/cases.ts', 'pnpm-lock.yaml', 'package.json'];
  await mkdir(join(root, 'evals'));
  await Promise.all(inputs.map(path => writeFile(join(root, path), 'original\n')));
  git(['init']);
  git(['add', '--', ...inputs]);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=eval@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=', 'commit', '-m', 'Frozen evaluator source']);
  expect(trackedSuiteMatchesCommit(root)).toBe(true);
  for (const path of inputs) {
    await writeFile(join(root, path), 'changed\n');
    expect(trackedSuiteMatchesCommit(root)).toBe(false);
    await writeFile(join(root, path), 'original\n');
  }
  expect(trackedSuiteMatchesCommit(root)).toBe(true);
});
