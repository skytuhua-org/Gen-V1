import { e2ePlaywrightConfig } from './playwright-config-factory';

export default e2ePlaywrightConfig({
  testMatch: 'background-work.spec.ts', expectTimeout: 8000,
  output: { dir: '.harness-background-work-results', dirEnv: 'GEN_BACKGROUND_WORK_OUTPUT' },
  use: { baseURL: 'http://127.0.0.1:5821', headless: true, serviceWorkers: 'block', viewport: { width: 1100, height: 900 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { viteConfig: 'background-work', port: 5821, urlPath: '/tests/e2e/fixtures/background-work.html' },
});
