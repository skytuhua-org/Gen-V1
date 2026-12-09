import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['composer-press.spec.ts'],timeout:30000,expectTimeout:15000,
  output:{dir:resolve(tmpdir(),'wo-3-3-composer-press-playwright')},
  use:{baseURL:'http://127.0.0.1:5503',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{viteConfig:'composer-press',port:5503,configLoader:true},
});
