import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['t3-centered.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5451',trace:'retain-on-failure'},
  webServer:{port:5451},
});
