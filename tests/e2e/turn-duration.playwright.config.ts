import { e2ePlaywrightConfig } from './playwright-config-factory';

export default e2ePlaywrightConfig({
  testMatch: 'turn-duration.spec.ts', expectTimeout: null,
  output: { dir: '.harness-turn-duration' },
  use: { baseURL: 'http://127.0.0.1:5479', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure' },
  webServer: { port: 5479 },
});
