import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['task-interface.spec.ts','artifact-style.spec.ts'],expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5188',trace:'retain-on-failure'},
  webServer:{port:5188},
});
