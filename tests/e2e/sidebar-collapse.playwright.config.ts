import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'sidebar-collapse.spec.ts',timeout:45000,expectTimeout:15000,
  output:{dir:resolve(tmpdir(),'wo-3-2-sidebar-collapse-playwright')},
  use:{baseURL:'http://127.0.0.1:5502',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{viteConfig:'sidebar-collapse',port:5502,configLoader:true},
});
