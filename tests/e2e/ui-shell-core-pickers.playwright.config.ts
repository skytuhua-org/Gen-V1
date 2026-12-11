import {e2ePlaywrightConfig,resolveE2eOutputDir} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  projects:[
    {name:'project-picker',testMatch:'project-picker.spec.ts',timeout:15000,expect:{timeout:15000},outputDir:resolveE2eOutputDir('../../.harness-ui-shell/project-picker','PROJECT_EVIDENCE_DIR')},
    {name:'saved-layout-chooser',testMatch:'saved-layout-chooser.spec.ts',timeout:15000,expect:{timeout:15000},outputDir:resolveE2eOutputDir('../../.harness-layout','GEN_LAYOUT_EVIDENCE')},
  ],
  expectTimeout:null,
  output:{dir:'../../.harness-ui-shell/project-picker',dirEnv:'PROJECT_EVIDENCE_DIR'},
  use:{baseURL:'http://127.0.0.1:5407',channel:'msedge',viewport:{width:800,height:600},trace:'retain-on-failure'},
  webServer:{port:5407},
});
