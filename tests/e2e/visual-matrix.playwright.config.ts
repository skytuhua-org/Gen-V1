import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'visual-matrix.spec.ts',workers:2,fullyParallel:true,timeout:45000,expectTimeout:null,
  output:{dir:'.harness-visual-matrix/results'},
  use:{baseURL:'http://127.0.0.1:5817',trace:'retain-on-failure'},
  webServer:{viteConfigFile:'vite.config.ts',includeHost:false,port:5817},
});
