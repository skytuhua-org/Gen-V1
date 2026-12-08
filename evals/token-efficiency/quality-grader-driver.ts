import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { chmod, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createOpenAiGraderInvoker, gradeBlindQualityPackages, refreshOpenAiOAuth, type GraderInvoker } from './quality-grader.ts';

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function positiveInteger(value: number, name: string, maximum: number): number {
  const integer = Math.floor(value);
  if (!Number.isFinite(integer) || integer < 1 || integer > maximum) throw new Error(`${name} must be an integer between 1 and ${maximum}`);
  return integer;
}

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, path);
  await chmod(path, 0o600);
}

export function createDryRunGraderInvoker(): GraderInvoker {
  return async () => ({
    text: JSON.stringify({
      dimensions: { correctness: 40, completeness: 25, provenance: 20, clarity: 15 },
      criticalControls: {
        security: true, ownership: true, approval: true, provenance: true,
        recovery: true, artifactIntegrity: true, requiredUserConstraints: true,
      },
      rationale: 'Synthetic dry-run grading evidence; not a quality verdict.',
    }),
    usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.000001 },
    provider: 'synthetic',
    model: 'dry-run',
  });
}

export interface QualityGraderDriverOptions {
  inputDir: string;
  outDir: string;
  authFile?: string;
  chunkSize?: number;
  concurrency?: number;
  costCap?: number;
  maxPackages?: number;
  dryRun?: boolean;
  invoker?: GraderInvoker;
  invokerIdentity?: string;
}

interface GraderChunk {
  packageKeys: string[];
  evidenceDigest: string;
  graderIdentity: string;
  scores: unknown[];
  receipts: Array<{ ok: boolean }>;
  usage: {
    attempts: number;
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: number | null;
    unknown: boolean;
  };
}

export async function runQualityGraderDriver(options: QualityGraderDriverOptions) {
  const inputDir = resolve(options.inputDir);
  const outDir = resolve(options.outDir);
  const chunkSize = positiveInteger(options.chunkSize ?? 20, 'chunkSize', 500);
  const concurrency = positiveInteger(options.concurrency ?? 4, 'concurrency', 16);
  const costCap = options.costCap ?? 8;
  if (!Number.isFinite(costCap) || costCap <= 0) throw new Error('costCap must be a positive number');
  const evidenceBytes = await readFile(join(inputDir, 'blind-packages.json'));
  const evidenceDigest = createHash('sha256').update(evidenceBytes).digest('hex');
  const all = JSON.parse(evidenceBytes.toString('utf8')) as Record<string, unknown>;
  const maxPackages = options.maxPackages === undefined ? undefined : positiveInteger(options.maxPackages, 'maxPackages', 1_000_000);
  const keys = Object.keys(all).sort(compareText).slice(0, maxPackages);
  if (!keys.length) throw new Error('No blind packages selected');
  const chunkKeys: string[][] = [];
  for (let index = 0; index < keys.length; index += chunkSize) chunkKeys.push(keys.slice(index, index + chunkSize));

  let invoker = options.invoker;
  let graderIdentity: string;
  if (invoker) {
    if (!options.invokerIdentity?.trim()) throw new Error('invokerIdentity is required when supplying a custom invoker');
    graderIdentity = `custom:${options.invokerIdentity}`;
  } else if (options.dryRun) {
    invoker = createDryRunGraderInvoker();
    graderIdentity = 'synthetic-dry-run-v1';
  } else {
    if (!options.authFile) throw new Error('authFile is required unless dryRun or an invoker is supplied');
    await refreshOpenAiOAuth(options.authFile);
    invoker = createOpenAiGraderInvoker({ authFile: options.authFile });
    graderIdentity = 'openai-oauth-responses-v1';
  }

  if (existsSync(outDir) && !statSync(outDir).isDirectory()) throw new Error(`Output path is not a directory: ${outDir}`);
  mkdirSync(join(outDir, 'chunks'), { recursive: true });
  chmodSync(outDir, 0o700);
  chmodSync(join(outDir, 'chunks'), 0o700);

  const totals = { attempts: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unknown: false };
  const allScores: unknown[] = [];
  const allReceipts: unknown[] = [];
  const incompleteChunks: number[] = [];
  let stoppedForUnknownUsage = false;
  for (const [chunkIndex, selectedKeys] of chunkKeys.entries()) {
    const chunkPath = join(outDir, 'chunks', `${String(chunkIndex).padStart(4, '0')}.json`);
    let chunk: GraderChunk;
    if (existsSync(chunkPath)) {
      chunk = JSON.parse(await readFile(chunkPath, 'utf8')) as GraderChunk;
      if (JSON.stringify(chunk.packageKeys) !== JSON.stringify(selectedKeys)) throw new Error(`Chunk ${chunkIndex} keys do not match the selected package order`);
      if (chunk.evidenceDigest !== evidenceDigest) throw new Error(`Chunk ${chunkIndex} evidence digest does not match the selected blind packages`);
      if (chunk.graderIdentity !== graderIdentity) throw new Error(`Chunk ${chunkIndex} grader identity does not match the selected grading mode`);
    } else {
      if (totals.costUsd >= costCap || stoppedForUnknownUsage) {
        incompleteChunks.push(chunkIndex);
        continue;
      }
      const selected = Object.fromEntries(selectedKeys.map(key => [key, all[key]]));
      const result = await gradeBlindQualityPackages({ blindPackages: selected, invoker, concurrency });
      chunk = { packageKeys: selectedKeys, evidenceDigest, graderIdentity, scores: result.scores, receipts: result.receipts, usage: result.usage };
      await writeJsonAtomic(chunkPath, chunk);
    }
    allScores.push(...chunk.scores);
    allReceipts.push(...chunk.receipts);
    totals.attempts += chunk.usage.attempts;
    if (chunk.usage.unknown || chunk.usage.inputTokens === null || chunk.usage.outputTokens === null || chunk.usage.costUsd === null) {
      totals.unknown = true;
      stoppedForUnknownUsage = true;
    } else {
      totals.inputTokens += chunk.usage.inputTokens;
      totals.outputTokens += chunk.usage.outputTokens;
      totals.costUsd += chunk.usage.costUsd;
    }
  }
  const usage = totals.unknown
    ? { attempts: totals.attempts, inputTokens: null, outputTokens: null, costUsd: null, unknown: true }
    : { attempts: totals.attempts, inputTokens: totals.inputTokens, outputTokens: totals.outputTokens, costUsd: totals.costUsd, unknown: false };
  const summary = {
    inputDir,
    packages: keys.length,
    chunks: chunkKeys.length,
    completedChunks: chunkKeys.length - incompleteChunks.length,
    incompleteChunks,
    scores: allScores.length,
    failures: allReceipts.filter(receipt => !(receipt as { ok: boolean }).ok).length,
    costCap,
    stoppedForCostCap: incompleteChunks.length > 0 && !stoppedForUnknownUsage,
    stoppedForUnknownUsage,
    dryRun: Boolean(options.dryRun),
    evidenceDigest,
    graderIdentity,
    usage,
  };
  await writeJsonAtomic(join(outDir, 'scores.json'), allScores);
  await writeJsonAtomic(join(outDir, 'receipts.json'), allReceipts);
  await writeJsonAtomic(join(outDir, 'summary.json'), summary);
  return summary;
}

function argumentValue(args: readonly string[], name: string): string | null {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] ?? null : null;
}

function numericArgument(args: readonly string[], name: string): number | undefined {
  const value = argumentValue(args, name);
  return value === null ? undefined : Number(value);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const inputDir = argumentValue(args, '--input');
  const outDir = argumentValue(args, '--out');
  if (!inputDir || !outDir) {
    throw new Error('Usage: tsx evals/token-efficiency/quality-grader-driver.ts --input BLIND_PACKAGE_DIR --out GRADING_DIR --auth-file AUTH_JSON [--chunk-size 20] [--concurrency 4] [--cost-cap 8] [--max-packages N] [--dry-run]');
  }
  const summary = await runQualityGraderDriver({
    inputDir,
    outDir,
    authFile: argumentValue(args, '--auth-file') ?? undefined,
    chunkSize: numericArgument(args, '--chunk-size'),
    concurrency: numericArgument(args, '--concurrency'),
    costCap: numericArgument(args, '--cost-cap'),
    maxPackages: numericArgument(args, '--max-packages'),
    dryRun: args.includes('--dry-run'),
  });
  console.log(JSON.stringify(summary));
}
