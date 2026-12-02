import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export default defineConfig({ expect: { timeout: 15000 },
  testDir: '.', testMatch: ['frontend.spec.ts', 'artifact-style.spec.ts'], grep: /archived artifact|undo restore|restore completed|archive failure leaves|workspace restore|archived list sorts|archive remains refused|dirty widget artifact archive|reduced motion makes the archive|canvas artifacts preserve fixed|workspace artifact tabs preserve|drafts, row selection|artifact source disclosure/,
  outputDir: resolve('.harness-artifact-restore/browser-artifacts'), workers: 1, timeout: 45000,
  use: { baseURL: 'http://127.0.0.1:5504', trace: 'retain-on-failure' },
  webServer: { command: 'pnpm exec vite --host 127.0.0.1 --port 5504 --strictPort', cwd: fileURLToPath(new URL('../../', import.meta.url)), url: 'http://127.0.0.1:5504', reuseExistingServer: false },
});
