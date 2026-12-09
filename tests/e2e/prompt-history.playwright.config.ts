import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'prompt-history.spec.ts',timeout:30000,expectTimeout:null,
  output:{dir:'../../.harness-ui-shell/prompt-history'},
  use:{baseURL:'http://127.0.0.1:5351',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5351,timeoutCommand:true,externalEnv:'GEN_WO5_SERVER_EXTERNAL'},
});
