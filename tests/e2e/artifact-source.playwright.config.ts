import { resolve } from 'node:path';
import { e2ePlaywrightConfig } from './playwright-config-factory';

export default e2ePlaywrightConfig({
  testMatch: ['artifact-style.spec.ts'], grep: /artifact source/, timeout: 45000, expectTimeout: 15000,
  output: { dir: resolve('.harness-artifact-source/browser-artifacts') },
  use: { baseURL: 'http://127.0.0.1:5502', browserName: 'chromium', channel: process.platform === 'win32' ? 'msedge' : undefined, viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure' },
  webServer: { port: 5502 },
});
