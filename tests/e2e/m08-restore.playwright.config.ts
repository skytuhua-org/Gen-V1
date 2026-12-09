import {e2ePlaywrightConfig} from './playwright-config-factory';
/* Test-only playwright config for the M08 restore-UI and PR-checks specs. */
export default e2ePlaywrightConfig({
  testMatch:['m08-restore-ui.spec.ts','m08-pr-checks.spec.ts','ci-failure-panel.spec.ts','ci-fix.spec.ts','secret-check.spec.ts'],timeout:60000,expectTimeout:15000,
  output:{dir:'../../test-results/m08-restore'},
  use:{baseURL:'http://127.0.0.1:5530',browserName:'chromium',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{includeHost:false,viteConfig:'m08-restore',port:5530,urlPath:'/m08-restore',configLoader:true,serverTimeout:60000},
});
