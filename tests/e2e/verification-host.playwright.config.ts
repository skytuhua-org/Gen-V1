import { resolve } from 'node:path';
import { e2ePlaywrightConfig } from './playwright-config-factory';

// Uses the built production App through actual authenticated host routes.
export default e2ePlaywrightConfig({
  testMatch: 'verification-host.spec.ts', timeout: 90_000, expectTimeout: 10_000,
  output: { dir: resolve('test-results/verification-host') },
  use: { browserName: 'chromium', baseURL: 'http://127.0.0.1:5600', actionTimeout: 10_000, viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
});
