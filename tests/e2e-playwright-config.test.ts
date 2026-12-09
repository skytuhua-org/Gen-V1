import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { e2ePlaywrightConfig } from './e2e/playwright-config-factory.ts';
import { browserSuites, shardBrowserSuites } from '../scripts/browser-suites.ts';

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
  const lanes = ['clarity-review-parameters', 'clarity-software', 'composer-commands', 'composer-prediction', 'composer-spellcheck', 'conversation-scroll', 'desktop-surfaces', 'inline-surfaces', 'micro-motion', 'model-picker', 'side-chat', 'task-design', 'workbench-app', 'workbench'];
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

it('keeps consolidated core suite coverage split across scheduled shards', () => {
  const scheduled = browserSuites.filter(suite => suite.lane === 'scheduled');
  const assigned = new Map<string, number>();
  for (const shard of [1, 2, 3, 4]) {
    for (const suite of shardBrowserSuites(scheduled, shard, 4)) assigned.set(suite.name, shard);
  }
  const appCore = ['app-core-flow', 'app-core-media', 'app-core-shell', 'app-core-tasks'];
  expect(new Set(appCore.map(name => assigned.get(name)))).toEqual(new Set([1, 2, 3, 4]));
  expect(assigned.get('ui-shell-core-interaction')).not.toBe(assigned.get('ui-shell-core-pickers'));
  const groupedSpecs = browserSuites.filter(suite => suite.name.startsWith('app-core-') || suite.name.startsWith('ui-shell-core-')).flatMap(suite => suite.specs).sort();
  expect(groupedSpecs).toEqual([
    'document-preview.spec.ts', 'everyday-ui.spec.ts', 'frontend.spec.ts', 'graph-fidelity.spec.ts',
    'history-menu.spec.ts', 'image-compare.spec.ts', 'network-proxy-settings.spec.ts', 'operational-smoothness.spec.ts',
    'plan-presentation.spec.ts', 'planning-ui.spec.ts', 'project-picker.spec.ts', 'resume-interruption.spec.ts',
    'saved-layout-chooser.spec.ts', 'signing-fidelity.spec.ts', 't3-centered.spec.ts', 'task-interface.spec.ts',
    'ui-shell-controls.spec.ts', 'ui-shell-overlays.spec.ts',
  ].sort());
});
