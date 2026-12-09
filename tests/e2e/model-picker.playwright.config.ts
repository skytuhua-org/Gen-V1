import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:/model-picker\.spec\.ts|subscription-accounts\.spec\.ts|composer-reference\.spec\.ts|composer-motion\.spec\.ts/,
  timeout:45000,expectTimeout:15000,
  output:{dir:'test-results'},
  use:{baseURL:'http://127.0.0.1:5827',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{viteConfigFile:'vite.config.ts',includeHost:false,port:5827},
});
