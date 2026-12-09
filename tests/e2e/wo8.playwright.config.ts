import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'wo8.spec.ts',timeout:30000,expectTimeout:15000,
  output:{dir:'../../test-results/wo8'},
  use:{baseURL:'http://127.0.0.1:5488',viewport:{width:1440,height:900},contextOptions:{reducedMotion:'reduce'},trace:'retain-on-failure'},
  webServer:{viteConfigFile:'vite.config.ts',includeHost:false,port:5488,serverTimeout:120000},
});
