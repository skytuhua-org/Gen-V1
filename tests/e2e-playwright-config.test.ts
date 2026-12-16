import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { e2ePlaywrightConfig, resolveE2eOutputDir } from './e2e/playwright-config-factory.ts';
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

it('preserves the original per-spec contracts inside consolidated core lanes', async () => {
  const flow = (await import('./e2e/app-core-flow.playwright.config.ts')).default;
  expect(flow.expect).toBeUndefined();
  expect(flow.outputDir).toBe(resolve(import.meta.dirname, '..', 'test-results'));
  expect(flow.projects).toEqual([
    expect.objectContaining({ name: 'plan-presentation', testMatch: 'plan-presentation.spec.ts', timeout: 30000, expect: { timeout: 15000 } }),
    expect.objectContaining({ name: 'history-menu', testMatch: 'history-menu.spec.ts' }),
    expect.objectContaining({ name: 'resume-interruption', testMatch: 'resume-interruption.spec.ts' }),
    expect.objectContaining({ name: 'network-proxy-settings', testMatch: 'network-proxy-settings.spec.ts' }),
  ]);
  for (const project of flow.projects!.slice(1)) {
    expect(project).not.toHaveProperty('timeout');
    expect(project).not.toHaveProperty('expect');
  }

  const media = (await import('./e2e/app-core-media.playwright.config.ts')).default;
  expect(media.projects).toEqual([
    expect.objectContaining({ name: 'fidelity', testMatch: ['progressive-fidelity.spec.ts', 'graph-fidelity.spec.ts', 'signing-fidelity.spec.ts'], expect: { timeout: 15000 } }),
    expect.objectContaining({ name: 'floating', testMatch: ['planning-ui.spec.ts', 'floating-windows.spec.ts'], timeout: 45000, expect: { timeout: 15000 } }),
    expect.objectContaining({ name: 'smooth-operational', testMatch: 'operational-smoothness.spec.ts', timeout: 45000, expect: { timeout: 15000 } }),
    expect.objectContaining({ name: 'smooth-pdf', testMatch: ['document-smoothness.spec.ts', 'image-compare.spec.ts'], timeout: 45000, expect: { timeout: 15000 } }),
    expect.objectContaining({ name: 't3-centered', testMatch: 't3-centered.spec.ts', timeout: 45000, expect: { timeout: 15000 } }),
  ]);

  expect(media.projects![0]).not.toHaveProperty('timeout');

  const shell = (await import('./e2e/app-core-shell.playwright.config.ts')).default;
  expect(shell.projects).toEqual([expect.objectContaining({ name: 'shell', testMatch: 'frontend.spec.ts', expect: { timeout: 15000 } })]);
  expect(shell.projects![0]).not.toHaveProperty('timeout');
  const tasks = (await import('./e2e/app-core-tasks.playwright.config.ts')).default;
  expect(tasks.projects).toEqual([
    expect.objectContaining({ name: 'pdf', testMatch: 'document-preview.spec.ts', timeout: 45000, expect: { timeout: 15000 } }),
    expect.objectContaining({ name: 'everyday', testMatch: 'everyday-ui.spec.ts', timeout: 45000, expect: { timeout: 15000 } }),
    expect.objectContaining({ name: 'task-interface', testMatch: ['task-interface.spec.ts', 'artifact-style.spec.ts', 'delivery-handoff-placement.spec.ts', 'task-layout-clarity.spec.ts'], expect: { timeout: 15000 } }),
  ]);
  expect(tasks.projects![2]).not.toHaveProperty('timeout');

  const interaction = (await import('./e2e/ui-shell-core-interaction.playwright.config.ts')).default;
  expect(interaction.outputDir).toBe(resolve(import.meta.dirname, '..', '.harness-ui-shell', 'overlays'));
  expect(interaction.projects).toEqual([
    expect.objectContaining({ name: 'ui-shell-controls', timeout: 15000, outputDir: resolve(import.meta.dirname, '..', '.harness-ui-shell', 'controls') }),
    expect.objectContaining({ name: 'ui-shell-overlays', timeout: 20000, outputDir: resolve(import.meta.dirname, '..', '.harness-ui-shell', 'overlays') }),
  ]);
  const pickers = (await import('./e2e/ui-shell-core-pickers.playwright.config.ts')).default;
  expect(pickers.outputDir).toBe(resolve(import.meta.dirname, '..', '.harness-ui-shell', 'project-picker'));
  expect(pickers.projects).toEqual([
    expect.objectContaining({ name: 'project-picker', timeout: 15000, outputDir: resolve(import.meta.dirname, '..', '.harness-ui-shell', 'project-picker') }),
    expect.objectContaining({ name: 'saved-layout-chooser', timeout: 15000, outputDir: resolve(import.meta.dirname, '..', '.harness-layout') }),
  ]);

  vi.stubEnv('PROJECT_EVIDENCE_DIR', 'custom-picker-output');
  expect(resolveE2eOutputDir('../../.harness-ui-shell/project-picker', 'PROJECT_EVIDENCE_DIR')).toBe(resolve(import.meta.dirname, 'e2e', 'custom-picker-output'));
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
    'delivery-handoff-placement.spec.ts', 'document-preview.spec.ts', 'everyday-ui.spec.ts', 'frontend.spec.ts', 'graph-fidelity.spec.ts',
    'history-menu.spec.ts', 'image-compare.spec.ts', 'network-proxy-settings.spec.ts', 'operational-smoothness.spec.ts',
    'plan-presentation.spec.ts', 'planning-ui.spec.ts', 'project-picker.spec.ts', 'resume-interruption.spec.ts',
    'saved-layout-chooser.spec.ts', 'signing-fidelity.spec.ts', 't3-centered.spec.ts', 'task-interface.spec.ts', 'task-layout-clarity.spec.ts',
    'ui-shell-controls.spec.ts', 'ui-shell-overlays.spec.ts',
  ].sort());
});
