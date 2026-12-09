import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'redundant-ui.spec.ts',timeout:60000,expectTimeout:15000,
  output:{dir:'/tmp/wo5-run-d-redundant-ui-playwright'},
  use:{baseURL:'http://127.0.0.1:5526',browserName:'chromium',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{includeHost:false,viteConfig:'redundant-ui',port:5526,urlPath:'/redundant-ui',configLoader:true,timeoutCommand:true,externalEnv:'GEN_WO5_SERVER_EXTERNAL'},
});
