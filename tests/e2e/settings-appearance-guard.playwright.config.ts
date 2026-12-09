import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'settings-appearance-guard.spec.ts',expectTimeout:null,
  output:{dir:'.harness-settings-appearance-guard',dirEnv:'GEN_SETTINGS_GUARD_OUTPUT'},
  use:{baseURL:'http://127.0.0.1:5597',channel:(process.env.GEN_TEST_BROWSER_CHANNEL as 'chrome' | 'chromium' | undefined) ?? 'chrome',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5597},
});
