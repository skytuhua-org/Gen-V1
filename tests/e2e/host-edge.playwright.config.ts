import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['native-browser-bounds.spec.ts','short-tool-overflow.spec.ts','workspace-host.spec.ts'],timeout:20000,expectTimeout:15000,
  output:{dir:'../../.harness-host-edge'},
  use:{baseURL:'http://127.0.0.1:5678',channel:'msedge',trace:'retain-on-failure'},
  webServer:{viteConfigFile:'vite.config.ts',includeHost:false,port:5678},
});
