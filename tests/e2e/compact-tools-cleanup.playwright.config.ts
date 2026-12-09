import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'compact-tools-cleanup.spec.ts',timeout:30000,expectTimeout:15000,
  output:{dir:'../../.harness-ui-cleanup-20261104/compact-ui/browser-artifacts'},
  use:{baseURL:'http://127.0.0.1:5589',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5589},
});
