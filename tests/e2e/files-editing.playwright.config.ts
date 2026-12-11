import { e2ePlaywrightConfig } from './playwright-config-factory.ts';

export default e2ePlaywrightConfig({
	testMatch: 'files-editing.spec.ts',
	expectTimeout: 4000,
	output: { dir: '.harness-files-editing-results' },
	reporter: 'list',
	use: {
		baseURL: 'http://127.0.0.1:5811', browserName: 'chromium', headless: true, serviceWorkers: 'block',
		viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure', screenshot: 'on', video: 'on',
	},
	webServer: { viteConfig: 'files-editing', port: 5811, externalEnv: 'GEN_FILES_EDITING_EXTERNAL', timeoutCommand: true },
});
