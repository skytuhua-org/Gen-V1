import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'personal-instructions.spec.ts',expectTimeout:15000,
  output:{dir:'.harness-personal-instructions',dirEnv:'GEN_PERSONAL_INSTRUCTIONS_OUTPUT'},
  use:{baseURL:'http://127.0.0.1:5823',headless:true,serviceWorkers:'block',viewport:{width:1440,height:1000},trace:'retain-on-failure',screenshot:'only-on-failure'},
  webServer:{viteConfig:'personal-instructions',port:5823},
});
