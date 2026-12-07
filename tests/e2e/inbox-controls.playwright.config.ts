import { e2ePlaywrightConfig } from './playwright-config-factory';

export default e2ePlaywrightConfig({
  testMatch: 'inbox-controls.spec.ts', expectTimeout: 8000,
  output: { dir: '.harness-inbox-controls-results', dirEnv: 'GEN_INBOX_CONTROLS_OUTPUT' },
  use: { baseURL: 'http://127.0.0.1:5802', headless: true, serviceWorkers: 'block', viewport: { width: 1100, height: 760 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { viteConfig: 'inbox-controls', port: 5802, urlPath: '/tests/e2e/fixtures/inbox-controls.html' },
});
