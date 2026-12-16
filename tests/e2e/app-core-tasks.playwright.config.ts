import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  projects:[
    {name:'pdf',testMatch:'document-preview.spec.ts',timeout:45000,expect:{timeout:15000}},
    {name:'everyday',testMatch:'everyday-ui.spec.ts',timeout:45000,expect:{timeout:15000}},
    {name:'task-interface',testMatch:['task-interface.spec.ts','artifact-style.spec.ts','delivery-handoff-placement.spec.ts','task-layout-clarity.spec.ts'],expect:{timeout:15000}},
  ],
  expectTimeout:null,
  output:{dir:'../../test-results'},
  use:{baseURL:'http://127.0.0.1:5187',trace:'retain-on-failure'},
  webServer:{port:5187},
});
