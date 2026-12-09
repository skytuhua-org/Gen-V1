import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['desktop-surfaces.spec.ts','quick-ask.spec.ts'],timeout:30000,expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5248',trace:'retain-on-failure',viewport:{width:1440,height:1000}},
  webServer:{port:5248},
});
