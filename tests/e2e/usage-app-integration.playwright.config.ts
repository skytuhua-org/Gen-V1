import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['usage-app-integration.spec.ts','shell-error-ownership.spec.ts','workspace-notifications.spec.ts','mobile-navigation.spec.ts'],timeout:15000,expectTimeout:15000,
  output:{dir:'../../.harness-ui-shell/usage-app',dirEnv:'USAGE_APP_EVIDENCE_DIR'},
  use:{baseURL:'http://127.0.0.1:5623',channel:'msedge',viewport:{width:1440,height:900},trace:'retain-on-failure'},
  webServer:{viteConfigFile:'vite.config.ts',includeHost:false,port:5623},
});
