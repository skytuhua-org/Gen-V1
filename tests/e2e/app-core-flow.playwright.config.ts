import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['plan-presentation.spec.ts','history-menu.spec.ts','resume-interruption.spec.ts','network-proxy-settings.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:'../../.harness-app-core/flow'},
  use:{baseURL:'http://127.0.0.1:5475',trace:'retain-on-failure'},
  webServer:{port:5475},
});
