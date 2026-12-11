import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { e2ePlaywrightConfig } from './playwright-config-factory';

export default e2ePlaywrightConfig({
  testMatch: ['frontend.spec.ts', 'artifact-style.spec.ts'],
  grep: /archived artifact|undo restore|restore completed|archive failure leaves|workspace restore|archived list sorts|archive remains refused|dirty widget artifact archive|reduced motion makes the archive|canvas artifacts preserve fixed|workspace artifact tabs preserve|drafts, row selection|artifact source disclosure/,
  timeout: 45000, expectTimeout: 15000,
  output: { dir: resolve('.harness-artifact-restore/browser-artifacts') },
  use: { baseURL: 'http://127.0.0.1:5504', trace: 'retain-on-failure' },
  webServer: { port: 5504, cwd: fileURLToPath(new URL('../../', import.meta.url)) },
});
