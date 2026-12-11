import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { e2ePlaywrightConfig } from './playwright-config-factory';

export default e2ePlaywrightConfig({
  testMatch: ['changes-remote-sync.spec.ts'], timeout: 45_000, expectTimeout: null,
  output: { dir: resolve(tmpdir(), 'wo-1626-remote-sync-playwright') },
  use: { baseURL: 'http://127.0.0.1:5485', viewport: { width: 1024, height: 768 }, trace: 'retain-on-failure' },
  webServer: { viteConfig: 'changes-remote-sync', port: 5485, includeHost: false },
});
