import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  projects:[
    {name:'fidelity',testMatch:['progressive-fidelity.spec.ts','graph-fidelity.spec.ts','signing-fidelity.spec.ts'],expect:{timeout:15000}},
    {name:'floating',testMatch:['planning-ui.spec.ts','floating-windows.spec.ts'],timeout:45000,expect:{timeout:15000}},
    {name:'smooth-operational',testMatch:'operational-smoothness.spec.ts',timeout:45000,expect:{timeout:15000}},
    {name:'smooth-pdf',testMatch:['document-smoothness.spec.ts','image-compare.spec.ts'],timeout:45000,expect:{timeout:15000}},
    {name:'t3-centered',testMatch:'t3-centered.spec.ts',timeout:45000,expect:{timeout:15000}},
  ],
  expectTimeout:null,
  output:{dir:'../../test-results'},
  use:{baseURL:'http://127.0.0.1:5199',trace:'retain-on-failure'},
  webServer:{port:5199},
});
