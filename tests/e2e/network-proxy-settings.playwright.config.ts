import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['network-proxy-settings.spec.ts'],expectTimeout:null,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5871',trace:'retain-on-failure'},
  webServer:{port:5871},
});
