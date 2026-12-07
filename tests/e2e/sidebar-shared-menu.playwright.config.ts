import { e2ePlaywrightConfig } from './playwright-config-factory';

export default e2ePlaywrightConfig({
  projects: [
    { name: 'sidebar-menu', testMatch: ['sidebar-shared-menu.spec.ts', 'sidebar-compact.spec.ts'] },
    { name: 'caller-handoff', timeout: 45_000, expect: { timeout: 20_000 }, testMatch: ['composer-app-refinement.spec.ts', 'frontend.spec.ts', 'workspace-host.spec.ts'],
      grep: /chat header omits retired|sidebar presentation, ordering|dirty widgets require a checkpoint|monitor preserves unpin|monitor honors disabled archive|Settings close waits for an accepted preference|Custom sidebar offers/ },
  ],
  expectTimeout: 7_000,
  output: { dir: '.harness-sidebar-menu-results', dirEnv: 'GEN_SIDEBAR_MENU_OUTPUT' },
  use: { baseURL: 'http://127.0.0.1:5804', channel: 'chrome', headless: true, serviceWorkers: 'block', viewport: { width: 1280, height: 800 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { viteConfig: 'sidebar-shared-menu', port: 5804 },
});
