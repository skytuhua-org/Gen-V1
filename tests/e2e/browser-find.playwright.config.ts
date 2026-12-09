import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'browser-find.spec.ts',timeout:30000,expectTimeout:4000,
  output:{dir:'../../.harness-browser-find',dirEnv:'GEN_BROWSER_FIND_EVIDENCE'},
  use:{baseURL:'http://127.0.0.1:5789',headless:true,serviceWorkers:'block',viewport:{width:900,height:700},trace:'retain-on-failure'},
  webServer:{viteConfigFile:'vite.config.ts',includeHost:false,port:5789},
});
