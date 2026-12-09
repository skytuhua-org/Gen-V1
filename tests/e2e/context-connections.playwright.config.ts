import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'context-connections.spec.ts',timeout:30000,expectTimeout:15000,
  output:{dir:'.harness-context-connections'},
  use:{baseURL:'http://127.0.0.1:5455',viewport:{width:1600,height:1000},trace:'retain-on-failure'},
  webServer:{port:5455},
});
