import { e2ePlaywrightConfig } from './playwright-config-factory';

export default e2ePlaywrightConfig({
  testMatch: 'usage-dialog.spec.ts',
  timeout: 20000, expectTimeout: 4000,
  output: { dir: '.harness-usage-dialog/results', dirEnv: 'GEN_USAGE_OUTPUT' },
  use: { baseURL: 'http://127.0.0.1:5822', channel: 'chrome', headless: true, serviceWorkers: 'block', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { viteConfig: 'usage-dialog', port: 5822, urlPath: '/tests/e2e/fixtures/usage-dialog.html' },
});
