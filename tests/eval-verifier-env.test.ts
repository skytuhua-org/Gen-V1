import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { runCodingVerifier, trustedEvalChildEnv, verifierChildEnv } from '../evals/token-efficiency/coding-verifier.ts';

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

it('uses exactly the six approved verifier environment keys', async () => {
  const root = await mkdtemp(join(tmpdir(), 'eval-verifier-env-'));
  roots.push(root);
  vi.stubEnv('GITHUB_TOKEN', 'synthetic-secret');
  vi.stubEnv('OPENAI_API_KEY', 'synthetic-secret');
  const env = verifierChildEnv(root);
  expect(Object.keys(env).sort()).toEqual(['PATH', 'SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'TOKEN_EFFICIENCY_DISPOSABLE_FIXTURE'].sort());
  expect(env.TOKEN_EFFICIENCY_DISPOSABLE_FIXTURE).toBe(root);
  expect(env.GITHUB_TOKEN).toBeUndefined();
  expect(env.OPENAI_API_KEY).toBeUndefined();
});

it('prevents model-written verifier imports from observing evaluator credentials', async () => {
  const root = await mkdtemp(join(tmpdir(), 'eval-verifier-env-'));
  roots.push(root);
  vi.stubEnv('GITHUB_TOKEN', 'synthetic-github-token');
  vi.stubEnv('OPENAI_API_KEY', 'synthetic-openai-key');
  vi.stubEnv('ANTHROPIC_API_KEY', 'synthetic-anthropic-key');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src', 'solve.mjs'), `import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
writeFileSync(fileURLToPath(new URL('../env-keys.txt', import.meta.url)), Object.keys(process.env).sort().join('\\n'));
export const solve = items => items.reduce((n, row) => n + row.price * row.quantity, 0);
`);
  const result = await runCodingVerifier(root, 'coding-total-quantity');
  expect(result).toEqual({ frozenVectors: [12, 0], argumentsUnchanged: true });
  const observed = (await readFile(join(root, 'env-keys.txt'), 'utf8')).split('\n').filter(Boolean);
  const unavoidableRuntimeKeys = ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'NODE_TEST_CONTEXT', 'NODE_TEST_WORKER_ID', 'SYSTEMDRIVE', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR'];
  const allowed = new Set(['PATH', 'SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'TOKEN_EFFICIENCY_DISPOSABLE_FIXTURE', ...unavoidableRuntimeKeys]);
  expect(observed.every(key => allowed.has(key))).toBe(true);
  expect(observed).toContain('TOKEN_EFFICIENCY_DISPOSABLE_FIXTURE');
  expect(observed).not.toContain('GITHUB_TOKEN');
  expect(observed).not.toContain('OPENAI_API_KEY');
  expect(observed).not.toContain('ANTHROPIC_API_KEY');
});

it('keeps eval child-process launches free of ambient environment passthrough', async () => {
  const directory = fileURLToPath(new URL('../evals/token-efficiency/', import.meta.url));
  for (const name of await readdir(directory)) {
    if (!name.endsWith('.ts')) continue;
    const source = await readFile(join(directory, name), 'utf8');
    expect(source, name).not.toMatch(/\.\.\.process\.env|env:\s*process\.env/);
  }
});

it('keeps trusted evaluator helper environments free of ambient credentials', () => {
  vi.stubEnv('GITHUB_TOKEN', 'synthetic-secret');
  vi.stubEnv('OPENAI_API_KEY', 'synthetic-secret');
  const env = trustedEvalChildEnv({ GEN_V1_TEST_OVERRIDE: '1' });
  expect(env.GEN_V1_TEST_OVERRIDE).toBe('1');
  expect(env.GITHUB_TOKEN).toBeUndefined();
  expect(env.OPENAI_API_KEY).toBeUndefined();
  expect(Object.keys(env)).not.toContain('ANTHROPIC_API_KEY');
});
