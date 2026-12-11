import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  projects:[
    {name:'plan-presentation',testMatch:'plan-presentation.spec.ts',timeout:30000,expect:{timeout:15000}},
    {name:'history-menu',testMatch:'history-menu.spec.ts'},
    {name:'resume-interruption',testMatch:'resume-interruption.spec.ts'},
    {name:'network-proxy-settings',testMatch:'network-proxy-settings.spec.ts'},
  ],
  expectTimeout:null,
  output:{dir:'../../test-results'},
  use:{baseURL:'http://127.0.0.1:5475',trace:'retain-on-failure'},
  webServer:{port:5475},
});
