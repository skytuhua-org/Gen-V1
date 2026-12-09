import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'compact-settings.spec.ts',expectTimeout:null,
  output:{dir:'.harness-compact-settings',dirEnv:'GEN_SETTINGS_TEST_OUTPUT'},
  use:{baseURL:'http://127.0.0.1:5596',channel:'chrome',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5596},
});
