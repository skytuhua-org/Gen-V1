import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'terminal-excerpts.spec.ts',timeout:30000,expectTimeout:15000,
  output:{dir:'../../.harness-ui-shell/terminal-excerpts'},
  use:{baseURL:'http://127.0.0.1:5523',viewport:{width:1440,height:900},trace:'retain-on-failure'},
  webServer:{includeHost:false,viteConfig:'terminal-excerpts',port:5523,urlPath:'/fixture',configLoader:true,timeoutCommand:true,externalEnv:'GEN_WO5_SERVER_EXTERNAL'},
});
