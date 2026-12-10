import {e2ePlaywrightConfig,resolveE2eOutputDir} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  projects:[
    {name:'ui-shell-controls',testMatch:'ui-shell-controls.spec.ts',timeout:15000,expect:{timeout:15000},outputDir:resolveE2eOutputDir('../../.harness-ui-shell/controls')},
    {name:'ui-shell-overlays',testMatch:'ui-shell-overlays.spec.ts',timeout:20000,expect:{timeout:15000},outputDir:resolveE2eOutputDir('../../.harness-ui-shell/overlays')},
  ],
  expectTimeout:null,
  output:{dir:'../../.harness-ui-shell/overlays'},
  use:{baseURL:'http://127.0.0.1:5393',channel:'msedge',viewport:{width:800,height:600},trace:'retain-on-failure'},
  webServer:{port:5393},
});
