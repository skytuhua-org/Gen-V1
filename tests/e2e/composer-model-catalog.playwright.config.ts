import { resolve } from 'node:path';
import { e2ePlaywrightConfig } from './playwright-config-factory';

// Serves the production dist/web build through the real host on exclusive ports.
// Run pnpm build first. No Vite server or browser API interception is involved.
export default e2ePlaywrightConfig({
  testMatch: 'composer-model-catalog.spec.ts', timeout: 240_000, expectTimeout: 20_000,
  output: { dir: resolve('test-results/composer-model-catalog') },
  use: { browserName: 'chromium', baseURL: 'http://127.0.0.1:5561', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
});
