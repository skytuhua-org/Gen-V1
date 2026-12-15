import {e2ePlaywrightConfig} from './playwright-config-factory';

// Performance-qualification mirror of the latency gate configuration (#3764):
// same fixture isolation and strict commit-to-visible measurement, separate
// testMatch so the scheduled lane qualifies wall-clock budgets independently
// of the correctness gate.
export default e2ePlaywrightConfig({
  testMatch:'latency-performance.spec.ts',timeout:45_000,expectTimeout:15_000,
  output:{dir:'../../test-results'},
  use:{viewport:{width:1440,height:1000},trace:'retain-on-failure'},
});
