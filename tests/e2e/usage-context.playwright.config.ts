import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'usage-context.spec.ts',timeout:45000,expectTimeout:30000,
  output:{dir:'../../.harness-ui-shell/usage-context',dirEnv:'USAGE_EVIDENCE_DIR'},
  use:{baseURL:'http://127.0.0.1:5413',browserName:'chromium',channel:process.platform==='win32'?'msedge':undefined,viewport:{width:900,height:700},trace:'retain-on-failure'},
  webServer:{command:'corepack pnpm exec vite --host 127.0.0.1 --port 5413 --strictPort',port:5413},
});
