import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'workbench.spec.ts',timeout:30000,expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5591',viewport:{width:1280,height:800},trace:'retain-on-failure'},
  webServer:{includeHost:false,viteConfig:'workbench',port:5591,urlPath:'/fixture'},
});
