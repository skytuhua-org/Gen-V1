import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['browser-action.spec.ts','browser-bookmarks.spec.ts'],timeout:60000,expectTimeout:2500,
  output:{dir:'.harness-browser-action-results',dirEnv:'GEN_BROWSER_ACTION_OUTPUT'},
  use:{baseURL:'http://127.0.0.1:5812',channel:'chrome',headless:true,serviceWorkers:'block',viewport:{width:1000,height:760},trace:'retain-on-failure',screenshot:'only-on-failure'},
  webServer:{viteConfig:'browser-action',port:5812,urlPath:'/tests/e2e/fixtures/browser-action.html'},
});
