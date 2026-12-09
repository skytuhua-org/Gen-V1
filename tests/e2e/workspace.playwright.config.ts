import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['workspace-components.spec.ts','workspace-ui.spec.ts','code-intelligence.spec.ts'],timeout:30000,expectTimeout:15000,
  output:{dir:'../../.harness-gen-v1-workspace/browser-artifacts'},
  use:{baseURL:'http://127.0.0.1:5369',viewport:{width:1700,height:1050},trace:'off'},
  webServer:{port:5369},
});
