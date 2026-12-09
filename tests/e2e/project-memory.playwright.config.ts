import {e2ePlaywrightConfig} from './playwright-config-factory';
/* Synthetic renderer coverage. An executable override does not establish native desktop proof. */
export default e2ePlaywrightConfig({
  testMatch:'project-memory.spec.ts',timeout:25000,expectTimeout:15000,
  output:{dir:'../../test-results/project-memory'},
  use:{baseURL:'http://127.0.0.1:5538',browserName:'chromium',viewport:{width:1280,height:900},trace:'retain-on-failure',screenshot:'only-on-failure',
    launchOptions:process.env.GEN_MEMORY_BROWSER_EXECUTABLE?{executablePath:process.env.GEN_MEMORY_BROWSER_EXECUTABLE}:{}},
  webServer:{includeHost:false,viteConfig:'project-memory',port:5538,urlPath:'/project-memory',configLoader:true,stdout:'pipe'},
});
