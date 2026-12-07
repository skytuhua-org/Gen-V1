import { e2ePlaywrightConfig } from './playwright-config-factory.ts';

export default e2ePlaywrightConfig({
	projects: [{ name: 'file-policy-mentions', testMatch: 'file-policy-mentions.spec.ts' }],
	output: { dir: '.harness-file-policy-results', dirEnv: 'GEN_FILE_POLICY_OUTPUT', jsonEnv: 'GEN_FILE_POLICY_JSON' },
	use: {
		baseURL: 'http://127.0.0.1:5818', channel: 'chrome', headless: true, serviceWorkers: 'block',
		viewport: { width: 1280, height: 900 }, trace: 'retain-on-failure', screenshot: 'only-on-failure',
	},
	webServer: { viteConfig: 'file-policy-mentions', port: 5818 },
});
