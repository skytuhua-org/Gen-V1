import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'conversation-scroll.spec.ts',timeout:20000,expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5481',headless:true,viewport:{width:1000,height:800}},
  webServer:{port:5481,serverTimeout:30000},
});
