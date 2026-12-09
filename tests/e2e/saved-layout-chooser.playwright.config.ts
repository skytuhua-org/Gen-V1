import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'saved-layout-chooser.spec.ts',timeout:15000,expectTimeout:15000,
  output:{dir:'../../.harness-layout',dirEnv:'GEN_LAYOUT_EVIDENCE'},
  use:{baseURL:'http://127.0.0.1:5416',channel:'msedge',viewport:{width:800,height:600},trace:'retain-on-failure'},
  webServer:{port:5416},
});
