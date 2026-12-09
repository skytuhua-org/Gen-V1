import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['project-picker.spec.ts','saved-layout-chooser.spec.ts','ui-shell-controls.spec.ts','ui-shell-overlays.spec.ts'],timeout:20000,expectTimeout:15000,
  output:{dir:'../../.harness-ui-shell/core'},
  use:{baseURL:'http://127.0.0.1:5393',channel:'msedge',viewport:{width:800,height:600},trace:'retain-on-failure'},
  webServer:{port:5393},
});
