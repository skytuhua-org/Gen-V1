import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { chmod, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { blindQualityScoreSchema, scoreQualityBatch, type QualityBatchInput } from './quality.ts';
import { z } from 'zod';

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, path);
  await chmod(path, 0o600);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export interface QualityScorerDriverOptions {
  packageDir: string;
  gradingDir: string;
  outDir: string;
}

export async function runQualityScorerDriver(options: QualityScorerDriverOptions) {
  const packageDir = resolve(options.packageDir);
  const gradingDir = resolve(options.gradingDir);
  const outDir = resolve(options.outDir);
  if (existsSync(outDir)) throw new Error(`Output directory already exists: ${outDir}`);

  const batch = JSON.parse(await readFile(join(packageDir, 'pregrader-batch.json'), 'utf8')) as QualityBatchInput;
  if (!Array.isArray(batch.scores) || batch.scores.length !== 0) throw new Error('Pregrader batch must contain an empty scores array');
  const evidenceBytes = await readFile(join(packageDir, 'blind-packages.json'));
  const evidenceDigest = createHash('sha256').update(evidenceBytes).digest('hex');
  const summary = JSON.parse(await readFile(join(gradingDir, 'summary.json'), 'utf8')) as {
    evidenceDigest?: unknown; incompleteChunks?: unknown; failures?: unknown; scores?: unknown; graderIdentity?: unknown; usage?: unknown; dryRun?: unknown;
  };
  if (summary.evidenceDigest !== evidenceDigest) throw new Error('Grading summary evidence digest does not match the packaged blind evidence bytes');
  const scores = z.array(blindQualityScoreSchema).parse(JSON.parse(await readFile(join(gradingDir, 'scores.json'), 'utf8')));
  const scoreDigests = [...new Set(scores.map(score => score.evidenceDigest))].sort(compareText);
  if (scoreDigests.some(digest => ![...new Set(batch.mappings.flatMap(mapping => [mapping.packages.A.evidenceDigest, mapping.packages.B.evidenceDigest]))].includes(digest))) {
    throw new Error('Score evidence digest does not match any sealed package digest');
  }

  const incompleteChunks = Array.isArray(summary.incompleteChunks) ? summary.incompleteChunks.length : null;
  const gradingIncomplete = incompleteChunks !== 0 || summary.failures !== 0;
  const report = scoreQualityBatch({ ...batch, scores });
  const output = {
    schemaVersion: 1 as const,
    evidenceDigest,
    graderIdentity: typeof summary.graderIdentity === 'string' ? summary.graderIdentity : null,
    grading: {
      summary,
      incomplete: gradingIncomplete,
      dryRun: summary.dryRun === true,
    },
    quality: report,
    status: summary.dryRun === true ? 'DRY_RUN' : gradingIncomplete || report.status !== 'PASS' ? 'INCOMPLETE_OR_FAIL' : 'PASS',
  };
  mkdirSync(dirname(outDir), { recursive: true });
  try {
    mkdirSync(outDir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`Output directory already exists: ${outDir}`);
    throw error;
  }
  chmodSync(outDir, 0o700);
  await writeJsonAtomic(join(outDir, 'quality-report.json'), output);
  return {
    status: output.status,
    qualityStatus: report.status,
    rows: report.summary.totalRows,
    eligibleRows: report.summary.eligibleRows,
    ineligibleRows: report.summary.ineligibleRows,
    criticalFailures: report.summary.criticalFailures,
    overall: report.summary.overall,
    largerTask: report.summary.largerTask,
    reportDigest: report.reportDigest,
    evidenceDigest,
    gradingIncomplete,
  };
}

function argumentValue(args: readonly string[], name: string): string | null {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] ?? null : null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const packageDir = argumentValue(args, '--packages');
  const gradingDir = argumentValue(args, '--grading');
  const outDir = argumentValue(args, '--out');
  if (!packageDir || !gradingDir || !outDir) {
    throw new Error('Usage: tsx evals/token-efficiency/quality-scorer-driver.ts --packages BLIND_PACKAGE_DIR --grading GRADING_DIR --out NEW_DIR');
  }
  console.log(JSON.stringify(await runQualityScorerDriver({ packageDir, gradingDir, outDir })));
}
