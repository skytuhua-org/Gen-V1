import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['clarity-review-parameters.spec.ts','task-reviewing.spec.ts','interaction-tools.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5468',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5468},
});
