import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['clarity-schedule-logs.spec.ts','task-scheduling.spec.ts','exploration-ui.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:'.harness-clarity-schedule-logs-results'},
  use:{baseURL:'http://127.0.0.1:5467',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5467},
});
