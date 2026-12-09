import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['conversation-find.spec.ts','message-day-headers.spec.ts'],timeout:30000,expectTimeout:15000,
  output:{dir:'.harness-ui-shell/conversation-find'},
  use:{baseURL:'http://127.0.0.1:5524',viewport:{width:1440,height:900},trace:'retain-on-failure'},
  webServer:{includeHost:false,viteConfig:'conversation-find',port:5524,urlPath:'/fixture',configLoader:true,timeoutCommand:true,externalEnv:'GEN_WO5_SERVER_EXTERNAL'},
});
