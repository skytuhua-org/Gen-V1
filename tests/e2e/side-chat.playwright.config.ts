import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'side-chat.spec.ts',timeout:30000,expectTimeout:15000,
  output:{dir:'test-results'},
  reporter:'line',
  use:{baseURL:'http://127.0.0.1:5484',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5484},
});
