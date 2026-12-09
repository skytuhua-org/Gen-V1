import {e2ePlaywrightConfig} from './playwright-config-factory';
/* 45 s contains the 30 s boot budget in ./app-ready.ts; the rest is the test. */
export default e2ePlaywrightConfig({
  testMatch:['composer-image-paste.spec.ts','micro-motion.spec.ts','composer-motion.spec.ts','composer-integration.spec.ts','markdown.spec.ts','markdown-math-leaf.spec.ts','proactive-copy.spec.ts','progressive-fidelity.spec.ts','shared-motion.spec.ts','shared-smoothness.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:'test-results'},
  reporter:'line',
  use:{baseURL:'http://127.0.0.1:5476',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5476},
});
