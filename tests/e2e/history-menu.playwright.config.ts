import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'history-menu.spec.ts',
  output:{dir:'test-results'},expectTimeout:null,
  use:{baseURL:'http://127.0.0.1:5475',trace:'retain-on-failure'},
  webServer:{port:5475},
});
