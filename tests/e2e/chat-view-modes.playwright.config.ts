import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['chat-view-modes.spec.ts','chat-view-escape.spec.ts','chat-view-layer.spec.ts'],timeout:30000,expectTimeout:15000,
  output:{dir:'../../test-results-chat-view-modes'},
  reporter:'line',
  use:{baseURL:'http://127.0.0.1:5491',viewport:{width:1440,height:900},trace:'retain-on-failure'},
  webServer:{port:5491,env:{GEN_E2E:'1'}},
});
