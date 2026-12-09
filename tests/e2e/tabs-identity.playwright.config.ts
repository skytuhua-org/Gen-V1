import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'tabs-identity.spec.ts',timeout:30000,expectTimeout:15000,
  output:{dir:'../../test-results/tabs-identity'},
  reporter:'line',
  use:{baseURL:'http://127.0.0.1:5483',browserName:'chromium',headless:true,viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5483},
});
