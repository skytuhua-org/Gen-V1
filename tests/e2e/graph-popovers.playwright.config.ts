import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'graph-popovers.spec.ts',timeout:30000,expectTimeout:7000,
  output:{dir:'.harness-graph-popovers-results',dirEnv:'GEN_GRAPH_POPOVERS_OUTPUT'},
  use:{baseURL:'http://127.0.0.1:5806',channel:'chrome',headless:true,serviceWorkers:'block',viewport:{width:1000,height:760},trace:'retain-on-failure',screenshot:'only-on-failure'},
  webServer:{viteConfig:'graph-popovers',port:5806,urlPath:'/tests/e2e/fixtures/graph-popovers.html'},
});
