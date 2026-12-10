import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['graph-fidelity.spec.ts','signing-fidelity.spec.ts','planning-ui.spec.ts','operational-smoothness.spec.ts','image-compare.spec.ts','t3-centered.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:'../../.harness-app-core/media'},
  use:{baseURL:'http://127.0.0.1:5199',trace:'retain-on-failure'},
  webServer:{port:5199},
});
