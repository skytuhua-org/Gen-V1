import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'file-checkpoints.spec.ts',timeout:20000,expectTimeout:15000,
  output:{dir:'../../test-results/file-checkpoints'},
  use:{baseURL:'http://127.0.0.1:5525',browserName:'chromium',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{includeHost:false,viteConfig:'file-checkpoints',port:5525,urlPath:'/file-checkpoints',configLoader:true,timeoutCommand:true,serverTimeout:30000,externalEnv:'GEN_WO5_SERVER_EXTERNAL'},
});
