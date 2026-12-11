import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { e2ePlaywrightConfig } from './playwright-config-factory';

export default e2ePlaywrightConfig({
  testMatch: 'thread-switching.spec.ts', timeout: 45_000, expectTimeout: null,
  output: { dir: resolve(tmpdir(), 'wo-1598-thread-switching-playwright') },
  use: { baseURL: 'http://127.0.0.1:5531', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure' },
  webServer: { viteConfig: 'thread-switching', port: 5531, configLoader: true },
});
