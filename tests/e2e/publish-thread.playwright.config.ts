import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['publish-thread.spec.ts'],timeout:30000,expectTimeout:15000,
  output:{dir:resolve(tmpdir(),'publish-thread-playwright')},
  use:{baseURL:'http://127.0.0.1:5560',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{viteConfig:'publish-thread',port:5560,configLoader:true},
});
