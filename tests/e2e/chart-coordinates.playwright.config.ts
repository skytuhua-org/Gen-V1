import {resolve} from 'node:path';
import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'chart-coordinates.spec.ts',timeout:45000,expectTimeout:15000,
  output:{dir:'.harness-chart-coordinates-tests'},
  reporter:[['list'],['json',{outputFile:resolve(import.meta.dirname,'.harness-chart-coordinates-tests/report.json')}]],
  use:{baseURL:'http://127.0.0.1:5482',browserName:'chromium',headless:true,trace:'retain-on-failure',viewport:{width:1440,height:1000}},
  webServer:{port:5482},
});
