import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'wo5-app-integration.spec.ts',timeout:45000,expectTimeout:15000,
  output:{dir:'/tmp/wo5-run-d-integration-results'},
  use:{baseURL:'http://127.0.0.1:5527',browserName:'chromium',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{viteConfigFile:'vite.config.ts',includeHost:false,port:5527,configLoader:true,timeoutCommand:true,externalEnv:'GEN_WO5_SERVER_EXTERNAL'},
});
