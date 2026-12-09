import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'scoped-conversation.spec.ts',timeout:20000,expectTimeout:15000,
  output:{dir:'../../.harness-ui-shell/scoped-conversation'},
  use:{baseURL:'http://127.0.0.1:5576',channel:'msedge',viewport:{width:1000,height:720},trace:'retain-on-failure'},
  webServer:{includeHost:false,viteConfig:'scoped-conversation',port:5576,urlPath:'/tests/e2e/fixtures/scoped-conversation.html',serverTimeout:30000},
});
