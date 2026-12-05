import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';

// Serves the production dist/web build through the real host on exclusive ports.
// Run pnpm build first. No Vite server or browser API interception is involved.
export default defineConfig({
  testDir: '.', testMatch: 'composer-model-catalog.spec.ts', workers: 1, timeout: 240_000,
  outputDir: resolve('test-results/composer-model-catalog'),
  expect: { timeout: 20_000 },
  use: { browserName: 'chromium', baseURL: 'http://127.0.0.1:5561', viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure', screenshot: 'only-on-failure' },
});
