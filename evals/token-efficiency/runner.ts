import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { cases, categories, suiteVersion, verifierVersion } from './cases.ts';
import { codingVectors } from './fixtures/workloads.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const suiteFiles = [
  'evals/token-efficiency/README.md', 'evals/token-efficiency/cases.ts', 'evals/token-efficiency/fixtures/workloads.ts',
  'evals/token-efficiency/answer-artifact.ts', 'evals/token-efficiency/cache-protocol.ts', 'evals/token-efficiency/driver-argv.ts', 'evals/token-efficiency/live-driver.ts', 'evals/token-efficiency/pi-control-driver.ts', 'evals/token-efficiency/pi-read-provenance.ts', 'evals/token-efficiency/report.ts', 'evals/token-efficiency/runner.ts', 'evals/token-efficiency/verifiers.ts',
];
const pinnedOriginals = [
  'evals/cases.ts', 'evals/runner.ts', 'evals/review.ts', 'evals/project-memory-study.ts',
  'evals/fixtures/project-memory-v3.json', 'scripts/create-fixtures.ts',
  'tests/baseline-workloads-v3.test.ts', 'tests/baseline-oversized-output-v3.test.ts',
  'tests/baseline-memory-conflict-v3.test.ts', 'tests/baseline-cancellation-v3.test.ts',
  'tests/baseline-concurrent-edits-v3.test.ts', 'packages/contracts/token-efficiency.ts',
];
const lockedSources = [...suiteFiles, ...pinnedOriginals, 'package.json', 'pnpm-lock.yaml'];
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const safeLabel = z.string().min(1).max(120).regex(/^[\w./:@-]+$/);
const armSchema = z.strictObject({
  harness: safeLabel,
  version: safeLabel,
  commit,
  flags: z.record(z.string().regex(/^[\w.-]+$/), z.boolean()),
  driver: z.strictObject({ protocolVersion: z.literal(1), commandId: safeLabel, argvDigest: digest }),
});
const configSchema = z.strictObject({
  provider: safeLabel,
  model: safeLabel,
  effort: safeLabel,
  accountScopeDigest: digest,
  authorizationReceiptDigest: digest,
  authorizationExpiresAt: z.iso.datetime(),
  pricingVersion: safeLabel,
  currency: z.string().regex(/^[A-Z]{3}$/),
  hardwareDigest: digest,
  cacheProtocol: z.strictObject({ coldReceipt: safeLabel, warmupReceipt: safeLabel, maxAgeMs: z.number().int().positive() }),
  budget: z.strictObject({
    attempts: z.number().int().positive(),
    inputTokens: z.number().int().positive(),
    outputTokens: z.number().int().positive(),
    costOrAllowance: z.number().nonnegative(),
    taskTimeoutMs: z.number().int().positive(),
    taskRetries: z.number().int().nonnegative(),
  }),
  arms: z.strictObject({ baseline: armSchema, candidate: armSchema }),
});
const optionsSchema = z.strictObject({
  split: z.enum(['all', 'development', 'screening']).default('all'),
  seed: z.number().int().nonnegative().default(2865),
  repetitions: z.number().int().min(3).max(1_000).default(3),
  config: configSchema.nullable().default(null),
});
export type ManifestOptions = z.input<typeof optionsSchema>;

type Slot = {
  id: string;
  pairId: string;
  caseId: string;
  repetition: number;
  arm: 'baseline' | 'candidate';
  cache: 'cold' | 'warm';
  fixtureDigest: string;
  status: 'NOT_RUN';
};

const git = (args: string[], cwd = root) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 }).trim();

export function trackedSuiteMatchesCommit(repository = root): boolean {
  return git(['status', '--porcelain', '--untracked-files=all', '--', ...lockedSources], repository) === '';
}
export const sha256 = (content: string | Uint8Array) => createHash('sha256').update(content).digest('hex');
const hashJson = (content: unknown) => sha256(JSON.stringify(content));
async function hashes(paths: string[]) {
  return Object.fromEntries(await Promise.all(paths.map(async path => [path, sha256(await readFile(join(root, path)))])));
}

function buildPlan(options: z.output<typeof optionsSchema>) {
  const tasks = cases.filter(task => options.split === 'all' || task.split === options.split);
  const selectedIds = new Set(tasks.map(task => task.id));
  const catalog = tasks.map(({ fixtures, checks, ...task }) => ({ ...task, checks }));
  const fixtures = tasks.map(task => ({
    id: task.id,
    files: task.fixtures,
    fileDigests: Object.fromEntries(Object.entries(task.fixtures).map(([name, contents]) => [name, sha256(contents)])),
  }));
  const fixtureDigests = new Map(fixtures.map(fixture => [fixture.id, hashJson(fixture)]));
  const graderInputs = Object.fromEntries(Object.entries(codingVectors).filter(([id]) => selectedIds.has(id)));
  const slots: Slot[] = categories.flatMap(category => {
    const group = tasks.filter(task => task.category === category);
    const shuffled = group.map(task => ({ task, score: sha256(options.seed + ':order:' + task.id) }))
      .sort((a, b) => a.score < b.score ? -1 : a.score > b.score ? 1 : 0);
    const candidateFirst = parseInt(sha256(options.seed + ':arm:' + category).slice(0, 1), 16) % 2;
    return shuffled.flatMap(({ task }, index) => Array.from({ length: options.repetitions }, (_, pass) => {
      const repetition = pass + 1;
      const pairId = task.id + '-r' + repetition;
      const baselineFirst = (index + pass + candidateFirst) % 2 === 0;
      // Keep both AB and BA in a cache condition when it is repeated. Alternating
      // cache on every pass would confound order with the cache state.
      const cache = (index + Math.floor(pass / 2)) % 2 === 0 ? 'cold' : 'warm';
      const arms = baselineFirst ? ['baseline', 'candidate'] as const : ['candidate', 'baseline'] as const;
      return arms.map(arm => ({
        id: pairId + '-' + arm, pairId, caseId: task.id, repetition, arm, cache,
        fixtureDigest: fixtureDigests.get(task.id)!, status: 'NOT_RUN',
      } as const));
    }).flat());
  });
  return { catalog, fixtures, graderInputs, slots };
}

export function verifyManifest(manifest: Manifest): void {
  const { digest: expected, ...body } = manifest;
  if (hashJson(body) !== expected || body.schemaVersion !== 1 || body.suiteVersion !== suiteVersion ||
    body.verifierVersion !== verifierVersion || body.status !== 'MANIFEST_ONLY') throw new Error('Manifest integrity or version mismatch');
  const options = optionsSchema.parse(body.options);
  const { catalog, fixtures, graderInputs, slots } = buildPlan(options);
  if (hashJson(slots) !== hashJson(body.slots) || body.casesDigest !== hashJson(catalog) ||
    body.fixturesDigest !== hashJson(fixtures) || body.codingInputsDigest !== hashJson(graderInputs))
    throw new Error('Manifest case, fixture, validator, or schedule mismatch');
}

export type Manifest = Awaited<ReturnType<typeof createManifest>>;

async function captureSource() {
  const [suiteFileSha256, originalSourceSha256, lockfile, packageJson] = await Promise.all([
    hashes(suiteFiles), hashes(pinnedOriginals), readFile(join(root, 'pnpm-lock.yaml')), readFile(join(root, 'package.json')),
  ]);
  return { suiteFileSha256, originalSourceSha256, lockfileSha256: sha256(lockfile), packageJsonSha256: sha256(packageJson) };
}

export async function createManifest(destination: string, rawOptions: ManifestOptions = {}) {
  if (!destination.trim()) throw new Error('An explicit new output directory is required');
  const options = optionsSchema.parse(rawOptions);
  const { catalog, fixtures, graderInputs, slots } = buildPlan(options);
  const source = {
    commit: commit.parse(git(['rev-parse', 'HEAD'])),
    tree: commit.parse(git(['rev-parse', 'HEAD^{tree}'])),
    trackedSuiteMatchesCommit: trackedSuiteMatchesCommit(),
    ...await captureSource(),
  };
  const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
    packageManager: string;
    dependencies: Record<string, string>;
  };
  const sdks = Object.fromEntries(['@anthropic-ai/claude-agent-sdk', '@cursor/sdk', '@earendil-works/pi-coding-agent', '@google/gemini-cli']
    .map(name => [name, packageJson.dependencies[name] ?? null]));
  const payload = {
    schemaVersion: 1 as const,
    suiteVersion, verifierVersion,
    status: 'MANIFEST_ONLY' as const,
    options,
    source: { ...source, sdks },
    platform: { os: process.platform, architecture: process.arch, node: process.version, packageManager: packageJson.packageManager },
    casesDigest: hashJson(catalog),
    fixturesDigest: hashJson(fixtures),
    codingInputsDigest: hashJson(graderInputs),
    holdout: { status: 'AWAIT_INDEPENDENT_PREREGISTRATION', caseCount: null, digest: null },
    slots,
  };
  const manifest = { ...payload, digest: hashJson(payload) };
  const output = resolve(destination);
  await mkdir(output);
  await Promise.all([
    writeFile(join(output, 'cases.json'), JSON.stringify({ cases: catalog, codingVerifierInputs: graderInputs }) + '\n', { flag: 'wx' }),
    writeFile(join(output, 'fixtures.json'), JSON.stringify(fixtures) + '\n', { flag: 'wx' }),
  ]);
  await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return manifest;
}

async function runReplay(destination: string, manifestPath: string, receiptsPath: string) {
  const directory = dirname(manifestPath);
  const [manifestRaw, receipts, catalog, fixtures] = await Promise.all([
    manifestPath, receiptsPath, join(directory, 'cases.json'), join(directory, 'fixtures.json'),
  ].map(async path => JSON.parse(await readFile(path, 'utf8')) as unknown));
  const manifest = manifestRaw as Manifest;
  verifyManifest(manifest);
  const { cases: catalogCases, codingVerifierInputs } = catalog as { cases: unknown; codingVerifierInputs: unknown };
  if (hashJson(catalogCases) !== manifest.casesDigest || hashJson(codingVerifierInputs) !== manifest.codingInputsDigest ||
    hashJson(fixtures) !== manifest.fixturesDigest) throw new Error('The frozen manifest sidecars have changed');
  const locked = manifest.source;
  const actual = await captureSource();
  if (hashJson(locked.suiteFileSha256) !== hashJson(actual.suiteFileSha256) ||
    hashJson(locked.originalSourceSha256) !== hashJson(actual.originalSourceSha256) ||
    locked.lockfileSha256 !== actual.lockfileSha256 || locked.packageJsonSha256 !== actual.packageJsonSha256)
    throw new Error('The evaluated suite source or dependency lock has changed');
  const { replay } = await import('./report.ts');
  const report = replay(manifest, receipts);
  const output = resolve(destination);
  await mkdir(output);
  const partial = join(output, 'report.partial');
  await writeFile(partial, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  await rename(partial, join(output, 'report.json'));
}

async function main(args: string[]) {
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const option = args[i];
    const value = args[i + 1];
    if (!option?.startsWith('--') || !value || value.startsWith('--') || values.has(option)) throw new Error('Expected unique option/value pairs');
    values.set(option, value);
  }
  const allowed = (keys: string[]) => [...values.keys()].every(key => ['--mode', '--out', ...keys].includes(key));
  const destination = values.get('--out');
  if (!destination) throw new Error('Provide --out NEW_DIR');
  if (values.get('--mode') === 'manifest' && allowed(['--split', '--seed', '--repetitions', '--config'])) {
    const configFile = values.get('--config');
    const number = (flag: string) => values.has(flag) ? Number(values.get(flag)) : undefined;
    await createManifest(destination, optionsSchema.parse({
      split: values.get('--split'), seed: number('--seed'), repetitions: number('--repetitions'),
      config: configFile ? JSON.parse(await readFile(configFile, 'utf8')) as unknown : undefined,
    }));
    return;
  }
  const manifestPath = values.get('--manifest');
  const receiptsPath = values.get('--receipts');
  if (values.get('--mode') === 'replay' && allowed(['--manifest', '--receipts']) && manifestPath && receiptsPath) {
    await runReplay(destination, manifestPath, receiptsPath);
    return;
  }
  throw new Error('Use --mode manifest or --mode replay, with only the documented options. Live dispatch is unavailable.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.message : 'Token efficiency runner failed');
    process.exitCode = 1;
  });
}
