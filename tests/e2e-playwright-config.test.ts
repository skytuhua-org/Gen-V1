import { afterEach, expect, it, vi } from 'vitest';
import { resolve } from 'node:path';
import { e2ePlaywrightConfig } from './e2e/playwright-config-factory.ts';

const env = 'GEN_E2E_FACTORY_OUTPUT_TEST';

afterEach(() => vi.unstubAllEnvs());

it('resolves the default and nonblank environment output directories beneath the e2e config directory', () => {
  const options = () => ({ output: { dir: '.harness-factory-output', dirEnv: env }, use: {} });
  expect(e2ePlaywrightConfig(options()).outputDir).toBe(resolve(import.meta.dirname, 'e2e', '.harness-factory-output'));
  vi.stubEnv(env, 'custom-output');
  expect(e2ePlaywrightConfig(options()).outputDir).toBe(resolve(import.meta.dirname, 'e2e', 'custom-output'));
});

it('rejects blank output directory overrides before Playwright can clean the source tree', () => {
  const options = () => ({ output: { dir: '.harness-factory-output', dirEnv: env }, use: {} });
  for (const blank of ['', '   ']) {
    vi.stubEnv(env, blank);
    expect(() => e2ePlaywrightConfig(options())).toThrowError(/non-blank Playwright output directory/);
  }
});

it('rejects output directories that contain the e2e config and test source directory', () => {
  const options = () => ({ output: { dir: '.harness-factory-output', dirEnv: env }, use: {} });
  for (const destructive of ['.', './', '..']) {
    vi.stubEnv(env, destructive);
    expect(() => e2ePlaywrightConfig(options())).toThrowError(/must not contain the e2e config/);
  }
});
