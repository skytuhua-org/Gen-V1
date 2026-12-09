import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  testMatch:['chart-coordinates.spec.ts','clarity-review-parameters.spec.ts','clarity-schedule-logs.spec.ts','clarity-software.spec.ts','compact-tools-cleanup.spec.ts','composer-image-paste.spec.ts','composer-integration.spec.ts','composer-motion.spec.ts','composer-prediction.spec.ts','composer-spellcheck.spec.ts','desktop-surfaces.spec.ts','exploration-ui.spec.ts','inline-surfaces.spec.ts','interaction-tools.spec.ts','markdown-math-leaf.spec.ts','markdown.spec.ts','micro-motion.spec.ts','proactive-copy.spec.ts','progressive-fidelity.spec.ts','prompt-history.spec.ts','quick-ask.spec.ts','runtime-presentation.spec.ts','shared-motion.spec.ts','shared-smoothness.spec.ts','side-chat.spec.ts','software-clarity.spec.ts','software-development.spec.ts','tabs-identity.spec.ts','task-design.spec.ts','task-reviewing.spec.ts','task-scheduling.spec.ts','task-software.spec.ts','turn-duration.spec.ts'],timeout:45000,expectTimeout:15000,
  output:{dir:'../../.harness-wide-core'},
  use:{baseURL:'http://127.0.0.1:5487',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:{port:5487},
});
