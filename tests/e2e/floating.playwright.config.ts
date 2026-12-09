import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['planning-ui.spec.ts','floating-windows.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5222',trace:'retain-on-failure'},
  webServer:{port:5222},
});
