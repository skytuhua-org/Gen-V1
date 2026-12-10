import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  projects:[
    {name:'shell',testMatch:'frontend.spec.ts',expect:{timeout:15000}},
  ],
  expectTimeout:null,
  output:{dir:'../../test-results'},
  use:{baseURL:'http://127.0.0.1:5198',trace:'retain-on-failure'},
  webServer:{port:5198},
});
