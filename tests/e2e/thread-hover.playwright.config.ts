import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'thread-hover.spec.ts',timeout:20000,expectTimeout:15000,
  output:{dir:resolve(tmpdir(),'gen-thread-hover-renderer'),dirEnv:'HOVER_OUTPUT'},
  use:{baseURL:'http://127.0.0.1:5419',channel:'msedge',viewport:{width:1120,height:740},trace:'retain-on-failure'},
  webServer:{includeHost:false,viteConfig:'thread-hover',port:5419},
});
