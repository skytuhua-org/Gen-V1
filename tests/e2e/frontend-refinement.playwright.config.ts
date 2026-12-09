import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['artifact-style.spec.ts','document-smoothness.spec.ts','conversation-scroll.spec.ts','frontend-refinement.spec.ts','canvas-clarity.spec.ts','no-detach-canvas.spec.ts','sidebar-compact.spec.ts','free-floating.spec.ts','floating-windows.spec.ts','reserved-rail.spec.ts','right-tools.spec.ts','context-compact.spec.ts','model-composer-refinement.spec.ts','drag-detach.spec.ts','composer-app-refinement.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:'../../.harness-frontend-refinement/browser-artifacts'},
  use:{baseURL:'http://127.0.0.1:5377',browserName:'chromium',channel:process.platform==='win32'?'msedge':undefined,viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5377},
});
