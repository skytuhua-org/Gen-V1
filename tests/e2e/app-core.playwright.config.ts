import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['frontend.spec.ts','everyday-ui.spec.ts','graph-fidelity.spec.ts','signing-fidelity.spec.ts','planning-ui.spec.ts','document-preview.spec.ts','operational-smoothness.spec.ts','image-compare.spec.ts','plan-presentation.spec.ts','history-menu.spec.ts','resume-interruption.spec.ts','t3-centered.spec.ts','task-interface.spec.ts','network-proxy-settings.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:'../../.harness-app-core'},
  use:{baseURL:'http://127.0.0.1:5198',trace:'retain-on-failure'},
  webServer:{port:5198},
});
