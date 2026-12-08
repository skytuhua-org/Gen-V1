import { e2ePlaywrightConfig } from './playwright-config-factory';

export default e2ePlaywrightConfig({
  projects: [
    { name: 'files-reading', testMatch: 'files-reading.spec.ts' },
    { name: 'files-shared-panels', testMatch: 'shared-panels.spec.ts', grep: /directory navigation rejects a file response/ },
    { name: 'files-grant-select', testMatch: 'ui-shell-controls.spec.ts', grep: /actual resource selector/ },
    { name: 'files-host-binding', testMatch: 'workspace-host.spec.ts', grep: /Custom arranges Terminal below Files/ },
    { name: 'files-frontend-snapshot', testMatch: 'frontend.spec.ts', grep: /workspace files, diffs and executor output show actual scoped snapshot evidence/ },
  ],
  output: { dir: '.harness-files-reading-results', dirEnv: 'GEN_FILES_READING_OUTPUT', jsonEnv: 'GEN_FILES_READING_JSON' },
  use: { baseURL: 'http://127.0.0.1:5810', channel: 'chrome', headless: true, serviceWorkers: 'block', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { viteConfig: 'files-reading', port: 5810 },
});
