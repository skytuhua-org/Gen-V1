import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:/(clarity-software|task-software|software-development|software-clarity)\.spec\.ts$/,timeout:45000,expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5469',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5469},
});
