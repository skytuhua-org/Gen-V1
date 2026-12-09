import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['agents-workspace.spec.ts','agents-workspace-evidence.spec.ts'],timeout:20000,expectTimeout:15000,
  output:{dir:'../../.harness-ui-shell/agents-workspace',dirEnv:'AGENTSUI_EVIDENCE_DIR'},
  use:{baseURL:'http://127.0.0.1:5636',channel:'msedge',viewport:{width:1440,height:900},trace:'retain-on-failure'},
  webServer:{includeHost:false,viteConfig:'agents-workspace',port:5636},
});
