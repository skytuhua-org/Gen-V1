import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['motion-tokens.spec.ts','document-smoothness.spec.ts','document-pair-layout.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:resolve(tmpdir(),'wo-2-6-playwright')},
  use:{baseURL:'http://127.0.0.1:5496',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{viteConfig:'motion-tokens',port:5496,configLoader:true},
});
