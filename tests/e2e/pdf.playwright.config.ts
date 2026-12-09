import {e2ePlaywrightConfig} from './playwright-config-factory';
/* PDF fixtures intercept every API request; a dedicated Vite avoids shared-server teardown races. */
export default e2ePlaywrightConfig({
  testMatch:'document-preview.spec.ts',timeout:45000,expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5187',trace:'retain-on-failure'},
  webServer:{port:5187},
});
