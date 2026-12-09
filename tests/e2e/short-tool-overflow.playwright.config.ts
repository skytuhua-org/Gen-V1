import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'short-tool-overflow.spec.ts',timeout:20000,expectTimeout:15000,
  output:{dir:'../../.harness-ui-shell/short-tools',dirEnv:'SHELL_SHORT_EVIDENCE_DIR'},
  use:{baseURL:'http://127.0.0.1:5668',channel:'msedge',trace:'retain-on-failure'},
  webServer:{viteConfigFile:'vite.config.ts',includeHost:false,port:5668},
});
