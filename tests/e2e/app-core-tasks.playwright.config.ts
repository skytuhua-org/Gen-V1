import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['document-preview.spec.ts','everyday-ui.spec.ts','task-interface.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:'../../.harness-app-core/tasks'},
  use:{baseURL:'http://127.0.0.1:5187',trace:'retain-on-failure'},
  webServer:{port:5187},
});
