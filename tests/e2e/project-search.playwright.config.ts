import { e2ePlaywrightConfig } from './playwright-config-factory';

const command = (process.platform === 'win32' ? '' : 'exec timeout --kill-after=5s 300s ') + 'pnpm exec vite --configLoader runner --config tests/e2e/project-search.vite.config.ts';
export default e2ePlaywrightConfig({
  testMatch: 'project-search.spec.ts', expectTimeout: 4000, reporter: 'list',
  output: { dir: '/tmp/gen-wo5-project-search-results' },
  use: { baseURL: 'http://127.0.0.1:5521', browserName: 'chromium', headless: true, serviceWorkers: 'block', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { port: 5521, externalEnv: 'GEN_WO5_SERVER_EXTERNAL', command },
});
