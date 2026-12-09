import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['plan-presentation.spec.ts'],timeout:30000,expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5271',trace:'retain-on-failure'},
  webServer:{port:5271},
});
