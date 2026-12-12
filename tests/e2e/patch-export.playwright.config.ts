import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { e2ePlaywrightConfig } from './playwright-config-factory';

export default e2ePlaywrightConfig({
  testMatch: ['patch-export.spec.ts'], timeout: 45_000, expectTimeout: null,
  output: { dir: resolve(tmpdir(), 'wo-1604-patch-export-playwright') },
  use: { baseURL: 'http://127.0.0.1:5486', viewport: { width: 1024, height: 768 }, trace: 'retain-on-failure' },
  webServer: { viteConfig: 'patch-export', port: 5486, includeHost: false },
});
