import { execFileSync } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { codingVerifierSource, repoScaleVerifierSource } from './verifiers.ts';

type CodingVerifierResult = { frozenVectors?: unknown; argumentsUnchanged?: unknown; repoScaleScenarios?: unknown; inputsUnchanged?: unknown };

/** The verifier imports model-written source, so it receives only the process
 * variables needed to start Node and locate temporary/system paths. */
export function verifierChildEnv(root: string): NodeJS.ProcessEnv {
  return {
    TOKEN_EFFICIENCY_DISPOSABLE_FIXTURE: resolve(root),
    PATH: process.env.PATH ?? '',
    SystemRoot: process.env.SystemRoot ?? '',
    SYSTEMROOT: process.env.SYSTEMROOT ?? '',
    TEMP: process.env.TEMP ?? '',
    TMP: process.env.TMP ?? '',
  };
}

const trustedChildKeys = ['PATH', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'COMSPEC', 'PATHEXT'];

/** Trusted evaluator helper processes still do not inherit evaluator API keys or
 * other ambient credentials; extend this list only for a documented non-secret requirement. */
export function trustedEvalChildEnv(overrides: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of trustedChildKeys) if (typeof process.env[key] === 'string') env[key] = process.env[key];
  return { ...env, ...overrides };
}

function verifierJson(output: string): CodingVerifierResult {
  const line = output.split(String.fromCharCode(10)).find(row => row.trim().startsWith('{') && (row.includes('frozenVectors') || row.includes('repoScaleScenarios')));
  if (!line) return {};
  try { return JSON.parse(line) as CodingVerifierResult; } catch { return {}; }
}

export async function runCodingVerifier(fixtureRoot: string, caseId: string): Promise<CodingVerifierResult> {
  const root = resolve(fixtureRoot);
  const harness = join(root, '.eval-verifier.mjs');
  await writeFile(harness, caseId.startsWith('repo-scale-') ? repoScaleVerifierSource(caseId) : codingVerifierSource(caseId), 'utf8');
  try {
    const output = execFileSync(process.execPath, ['--test', harness], {
      encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
      env: verifierChildEnv(root),
    });
    return verifierJson(output);
  } catch (error) {
    // node --test exits nonzero when a vector fails; stdout still carries the JSON summary.
    return verifierJson((error as { stdout?: string }).stdout ?? '');
  } finally {
    await rm(harness, { force: true }).catch(() => undefined);
  }
}
