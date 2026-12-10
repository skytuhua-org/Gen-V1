import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['compact-settings.spec.ts','settings-appearance-guard.spec.ts','settings-fontsize.spec.ts'],timeout:30000,expectTimeout:15000,
  output:{dir:'../../.harness-settings-chrome'},
  use:{baseURL:'http://127.0.0.1:5597',channel:'chrome',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5597},
});
