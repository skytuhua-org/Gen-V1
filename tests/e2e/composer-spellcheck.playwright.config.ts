import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:'composer-spellcheck.spec.ts',
  output:{dir:'test-results'},expectTimeout:null,
  use:{baseURL:'http://127.0.0.1:5398',viewport:{width:1440,height:1000}},
  webServer:{port:5398},
});
