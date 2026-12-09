import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'settings-fontsize.spec.ts',expectTimeout:null,
  output:{dir:'.harness-settings-fontsize',dirEnv:'GEN_SETTINGS_FONTSIZE_OUTPUT'},
  use:{baseURL:'http://127.0.0.1:5599',channel:'chrome',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5599},
});
