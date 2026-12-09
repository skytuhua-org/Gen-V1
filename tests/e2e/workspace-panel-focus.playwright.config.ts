import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'workspace-panel-focus.spec.ts',timeout:45000,expectTimeout:15000,
  output:{dir:'../../.harness-ui-shell/panel-focus'},
  use:{baseURL:'http://127.0.0.1:5673',trace:'retain-on-failure'},
  webServer:{viteConfigFile:'vite.config.ts',includeHost:false,port:5673},
});
