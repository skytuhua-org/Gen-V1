import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'runtime-presentation.spec.ts',timeout:30000,expectTimeout:15000,
  output:{dir:'.harness-runtime-presentation'},
  use:{baseURL:'http://127.0.0.1:5461',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5461},
});
