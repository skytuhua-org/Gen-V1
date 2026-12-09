import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['shared-panels.spec.ts'],timeout:30000,expectTimeout:15000,
  output:{dir:'../../.harness-shared-panels-results'},
  use:{baseURL:'http://127.0.0.1:5371',viewport:{width:1500,height:1000},trace:'off'},
  webServer:{port:5371},
});
