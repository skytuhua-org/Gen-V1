import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['artifact-settle.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:resolve(tmpdir(),'wo-3-1-artifact-settle-playwright')},
  use:{baseURL:'http://127.0.0.1:5501',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{viteConfig:'artifact-settle',port:5501,configLoader:true},
});
