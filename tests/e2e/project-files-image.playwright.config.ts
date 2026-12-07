import { e2ePlaywrightConfig } from './playwright-config-factory.ts';

export default e2ePlaywrightConfig({
	projects: [{ name: 'project-files-image', testMatch: 'project-files-image.spec.ts' }],
	output: { dir: '.harness-project-files-image-results', dirEnv: 'GEN_FILES_IMAGE_OUTPUT', jsonEnv: 'GEN_FILES_IMAGE_JSON' },
	use: {
		baseURL: 'http://127.0.0.1:5850', browserName: 'chromium', channel: process.platform === 'win32' ? 'msedge' : undefined,
		headless: true, serviceWorkers: 'block', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure', screenshot: 'only-on-failure',
	},
	webServer: { viteConfig: 'project-files-image', port: 5850 },
});
