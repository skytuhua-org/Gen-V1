import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'terminal-read.spec.ts',timeout:20000,expectTimeout:4000,
  output:{dir:'.harness-terminal-read-results',dirEnv:'GEN_TERMINAL_READ_OUTPUT'},
  use:{baseURL:'http://127.0.0.1:5814',channel:'chrome',headless:true,serviceWorkers:'block',viewport:{width:1000,height:760},trace:'retain-on-failure',screenshot:'only-on-failure'},
  webServer:{viteConfig:'terminal-read',port:5814,urlPath:'/tests/e2e/fixtures/terminal-read.html'},
});
