import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'project-app-integration.spec.mjs',timeout:20000,expectTimeout:15000,
  output:{dir:'../../.harness-ui-shell/project-app-integration',dirEnv:'PROJECT_APP_EVIDENCE'},
  use:{baseURL:'http://127.0.0.1:5440',channel:'msedge',viewport:{width:1000,height:720},trace:'retain-on-failure'},
  webServer:{port:5440},
});
