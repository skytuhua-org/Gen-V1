import {e2ePlaywrightConfig} from './playwright-config-factory';
/* API and widget routes in frontend.spec.ts are explicit protocol fixtures.
   A dedicated Vite port avoids stopping another worker's development server. */
export default e2ePlaywrightConfig({
  testMatch:'frontend.spec.ts',expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5198',trace:'retain-on-failure'},
  webServer:{port:5198},
});
