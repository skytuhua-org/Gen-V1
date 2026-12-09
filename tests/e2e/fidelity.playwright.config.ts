import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['progressive-fidelity.spec.ts','graph-fidelity.spec.ts','signing-fidelity.spec.ts'],expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5199',trace:'retain-on-failure'},
  webServer:{port:5199},
});
