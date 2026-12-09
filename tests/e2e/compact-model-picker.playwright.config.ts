import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:/(?:compact-model-picker|model-composer-refinement|ui-shell-overlays|subscription-accounts|project-model-defaults)\.spec\.ts/,timeout:20000,expectTimeout:15000,
  output:{dir:resolve(tmpdir(),'gen-compact-model-picker'),dirEnv:'MODEL_PICKER_OUTPUT'},
  use:{baseURL:'http://127.0.0.1:5397',channel:'msedge',viewport:{width:1024,height:768},trace:'retain-on-failure'},
  webServer:{includeHost:false,viteConfig:'compact-model-picker',port:5397},
});
