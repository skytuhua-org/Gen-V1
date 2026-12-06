import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';

export default defineConfig({ expect: { timeout: 15000 },
  testDir: '.', testMatch: ['artifact-style.spec.ts'], grep: /artifact source/,
  outputDir: resolve('.harness-artifact-source/browser-artifacts'), workers: 1, timeout: 45000,
  use: { baseURL: 'http://127.0.0.1:5502', browserName: 'chromium', channel: process.platform === 'win32' ? 'msedge' : undefined, viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure' },
  webServer: { command: 'pnpm exec vite --host 127.0.0.1 --port 5502 --strictPort', cwd: resolve(import.meta.dirname, '../..'), url: 'http://127.0.0.1:5502', reuseExistingServer: false },
});
