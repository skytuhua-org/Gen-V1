import { e2ePlaywrightConfig } from './playwright-config-factory';

// HostFixture exclusively binds 4337/4338 and serves the existing dist/web build.
// In particular, this config must not inherit the root config's pnpm dev server.
const label = process.env.SNAPSHOT_PERFORMANCE_LABEL ?? 'local';
if (!/^[a-z0-9-]+$/.test(label)) throw new Error('Invalid snapshot performance label');
export default e2ePlaywrightConfig({
  testMatch: 'snapshot-performance.spec.ts', timeout: 90_000, expectTimeout: 10_000,
  output: { dir: `../../.harness-snapshot-performance-${label}` },
  use: { browserName: 'chromium', baseURL: 'http://127.0.0.1:4337', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure' },
});
