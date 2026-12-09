import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'native-browser-bounds.spec.ts',timeout:15000,expectTimeout:15000,
  output:{dir:'../../.harness-browser-geometry',dirEnv:'GEN_BROWSER_GEOMETRY_EVIDENCE'},
  use:{baseURL:'http://127.0.0.1:5788',...(process.platform==='win32'?{channel:'msedge' as const}:{}),trace:'retain-on-failure'},
  webServer:{viteConfig:'vite',port:5788},
});
