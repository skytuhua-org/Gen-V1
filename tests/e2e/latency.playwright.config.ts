import {e2ePlaywrightConfig} from './playwright-config-factory';

// Latency measures the real host fixture end to end. Keep it outside the
// composite root lane so artifact/dev-server work from unrelated specs cannot
// inflate the strict commit-to-visible budget.
export default e2ePlaywrightConfig({
  testMatch:'latency.spec.ts',timeout:45_000,expectTimeout:15_000,
  output:{dir:'../../test-results'},
  use:{viewport:{width:1440,height:1000},trace:'retain-on-failure'},
});
