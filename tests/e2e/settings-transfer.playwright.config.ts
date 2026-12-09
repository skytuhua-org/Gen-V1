import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'settings-transfer.spec.ts',expectTimeout:15000,
  output:{dir:'.harness-settings-transfer',dirEnv:'GEN_SETTINGS_TEST_OUTPUT'},
  use:{baseURL:'http://127.0.0.1:5795',channel:process.platform==='win32'?'msedge':undefined,headless:true,serviceWorkers:'block',viewport:{width:1440,height:1000},trace:'retain-on-failure',screenshot:'only-on-failure'},
  webServer:{port:5795},
});
