import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'composer-prediction.spec.ts',expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5327',viewport:{width:1440,height:1000}},
  webServer:{port:5327},
});
