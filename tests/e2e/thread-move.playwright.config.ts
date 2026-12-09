import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['thread-move.spec.ts'],timeout:30000,expectTimeout:15000,
  output:{dir:resolve(tmpdir(),'wo-3-4-thread-move-playwright')},
  use:{baseURL:'http://127.0.0.1:5504',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{viteConfig:'thread-move',port:5504,configLoader:true},
});
