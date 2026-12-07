import { e2ePlaywrightConfig } from './playwright-config-factory.ts';

export default e2ePlaywrightConfig({
	projects: [{ name: 'settings-file-policy', testMatch: 'settings-file-policy.spec.ts' }],
	output: { dir: '.harness-settings-policy-results', dirEnv: 'GEN_SETTINGS_POLICY_OUTPUT', jsonEnv: 'GEN_SETTINGS_POLICY_JSON' },
	use: {
		baseURL: 'http://127.0.0.1:5820', channel: 'chrome', headless: true, serviceWorkers: 'block',
		viewport: { width: 1280, height: 900 }, trace: 'retain-on-failure', screenshot: 'only-on-failure',
	},
	webServer: { viteConfig: 'settings-file-policy', port: 5820 },
});
