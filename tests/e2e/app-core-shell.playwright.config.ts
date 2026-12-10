import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['frontend.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:'../../.harness-app-core/shell'},
  use:{baseURL:'http://127.0.0.1:5198',trace:'retain-on-failure'},
  webServer:{port:5198},
});
