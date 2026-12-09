import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['table-controls.spec.ts','migration-redesign.spec.ts','operational-smoothness.spec.ts'],
  timeout:30000,expectTimeout:15000,
  output:{dir:'../../test-results/wo7'},
  globalSetup:'./table-controls.setup.ts',
  use:{baseURL:'http://127.0.0.1:5480',viewport:{width:1440,height:900},trace:'retain-on-failure'},
});
