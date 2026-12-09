import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'connect-project.spec.ts',timeout:30000,expectTimeout:15000,
  output:{dir:'../../.harness-ui-shell/connect-project'},
  use:{baseURL:'http://127.0.0.1:5833',browserName:'chromium',channel:process.platform==='win32'?'msedge':undefined,viewport:{width:1000,height:720},trace:'retain-on-failure'},
  webServer:{port:5833},
});
