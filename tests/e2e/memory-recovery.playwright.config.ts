import { e2ePlaywrightConfig } from './playwright-config-factory';

const mode = process.env.GEN_MEMORY_MODE;
export default e2ePlaywrightConfig({
  testMatch: mode === 'app' ? 'memory-recovery-app.spec.ts' : mode === 'journal' ? 'memory-recovery-journal.spec.ts' : 'memory-recovery.spec.ts',
  timeout: 20000, expectTimeout: 4000,
  output: { dir: '.harness-memory-recovery/results', dirEnv: 'GEN_MEMORY_OUTPUT' },
  use: { baseURL: 'http://127.0.0.1:5816', channel: 'chrome', headless: true, serviceWorkers: 'block', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { viteConfig: 'memory-recovery', port: 5816, urlPath: mode ? '' : '/tests/e2e/fixtures/memory-recovery.html' },
});
