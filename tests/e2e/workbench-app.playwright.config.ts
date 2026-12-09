import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'workbench-app.spec.ts',timeout:30000,expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5592',viewport:{width:1280,height:800},trace:'retain-on-failure'},
  webServer:{viteConfigFile:'vite.config.ts',includeHost:false,port:5592},
});
