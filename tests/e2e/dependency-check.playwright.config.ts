import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'dependency-check.spec.ts',timeout:30000,expectTimeout:null,
  output:{dir:'../../.harness-ui-shell/dependency-check'},
  use:{baseURL:'http://127.0.0.1:5537',viewport:{width:1440,height:900},trace:'retain-on-failure'},
  webServer:{includeHost:false,viteConfig:'dependency-check',port:5537,urlPath:'/fixture',configLoader:true,timeoutCommand:true,externalEnv:'GEN_WO5_SERVER_EXTERNAL'},
});
