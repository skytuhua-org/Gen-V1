import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['project-picker.spec.ts','saved-layout-chooser.spec.ts'],timeout:20000,expectTimeout:15000,
  output:{dir:'../../.harness-ui-shell/pickers'},
  use:{baseURL:'http://127.0.0.1:5407',channel:'msedge',viewport:{width:800,height:600},trace:'retain-on-failure'},
  webServer:{port:5407},
});
