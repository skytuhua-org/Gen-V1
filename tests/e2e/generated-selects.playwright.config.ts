import { e2ePlaywrightConfig } from './playwright-config-factory';

export default e2ePlaywrightConfig({
  projects: [
    { name: 'generated-controls', testMatch: ['generated-selects.spec.ts', 'work-objects.spec.ts', 'inline-diagrams.spec.ts'] },
    { name: 'schema-review', testMatch: 'desktop-surfaces.spec.ts', grep: /review: clearing an enum/ },
  ],
  timeout: 45_000, expectTimeout: 15_000,
  output: { dir: '.harness-generated-selects-results', dirEnv: 'GEN_GENERATED_SELECTS_OUTPUT' },
  use: { baseURL: 'http://127.0.0.1:5796', channel: 'chrome', headless: true, serviceWorkers: 'block', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { viteConfig: 'generated-selects', port: 5796 },
});
