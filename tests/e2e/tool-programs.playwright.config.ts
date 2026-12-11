import { resolve } from 'node:path';
import { e2ePlaywrightConfig } from './playwright-config-factory';

export default e2ePlaywrightConfig({
  testMatch: ['tool-programs.spec.ts'], timeout: 15000, expectTimeout: null,
  output: { dir: resolve('test-results/tool-programs') },
  use: { baseURL: 'http://127.0.0.1:5587', browserName: 'chromium', viewport: { width: 1100, height: 1000 }, trace: 'retain-on-failure' },
  webServer: { port: 5587, command: 'corepack pnpm@10.30.3 exec vite --config tests/e2e/tool-programs.vite.config.ts --configLoader runner', urlPath: '/tool-programs', serverTimeout: 30000 },
});
