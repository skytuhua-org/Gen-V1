import {defineConfig} from '@playwright/test';
import {resolve} from 'node:path';
export default defineConfig({expect:{timeout:15000},testDir: '.', testMatch: 'workspace-panel-focus.spec.ts', workers: 1, timeout: 45000,
  outputDir: resolve('.harness-ui-shell/panel-focus'), use: {baseURL: 'http://127.0.0.1:5673', trace: 'retain-on-failure'},
  webServer: {command: 'pnpm exec vite --config tests/e2e/vite.config.ts --port 5673 --strictPort', cwd: resolve(import.meta.dirname, '../..'), url: 'http://127.0.0.1:5673', reuseExistingServer: false}});
