import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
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

it('keeps legacy default-output lanes at the repository-root test-results directory', () => {
  const lanes = ['clarity-review-parameters', 'clarity-software', 'composer-commands', 'composer-prediction', 'composer-spellcheck', 'conversation-scroll', 'desktop-surfaces', 'everyday', 'fidelity', 'floating', 'history-menu', 'inline-surfaces', 'micro-motion', 'model-picker', 'network-proxy-settings', 'pdf', 'plan-presentation', 'resume-interruption', 'shell', 'side-chat', 'smooth-operational', 'smooth-pdf', 't3-centered', 'task-design', 'task-interface', 'workbench-app', 'workbench'];
  for (const lane of lanes) {
    const source = readFileSync(resolve(import.meta.dirname, 'e2e', `${lane}.playwright.config.ts`), 'utf8');
    expect(source).toContain("output:{dir:'../../test-results'}");
  }
});

it('materializes the reviewed output, timeout, and Corepack invocation parity', async () => {
  const composer = (await import('./e2e/composer-commands.playwright.config.ts')).default;
  expect(composer.outputDir).toBe(resolve(import.meta.dirname, '..', 'test-results'));
  const compact = (await import('./e2e/compact-settings.playwright.config.ts')).default;
  expect(compact.expect).toEqual({ timeout: 15000 });
  const visual = (await import('./e2e/visual-matrix.playwright.config.ts')).default;
  expect(visual.expect).toBeUndefined();
  const usage = (await import('./e2e/usage-context.playwright.config.ts')).default;
  expect(usage.webServer).toMatchObject({ command: 'corepack pnpm exec vite --host 127.0.0.1 --port 5413 --strictPort' });
});
