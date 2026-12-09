import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'composer-commands.spec.ts',expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5343',viewport:{width:1280,height:800}},
  webServer:{port:5343},
});
