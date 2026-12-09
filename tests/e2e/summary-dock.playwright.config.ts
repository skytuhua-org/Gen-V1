import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'summary-dock.spec.ts',timeout:20000,expectTimeout:15000,
  output:{dir:'../../.harness-summary-dock/artifacts'},
  use:{baseURL:'http://127.0.0.1:5421',channel:'msedge',viewport:{width:1000,height:650},contextOptions:{reducedMotion:'reduce'},trace:'retain-on-failure'},
  webServer:{port:5421},
});
