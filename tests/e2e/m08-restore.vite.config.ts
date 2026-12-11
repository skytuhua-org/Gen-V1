import {e2eViteConfig} from './vite.config';

// Test-only vite server for the M08 restore-UI and PR-checks fixture specs.
export default e2eViteConfig({useRepoRoot:true,outputCache:'test-results/m08-restore',port:5530,
  optimizeEntries:['tests/e2e/m08-restore-fixture.tsx','tests/e2e/shared-panels-fixture.tsx'],fixtureName:'m08-restore-fixture',fixturePages:{'/m08-restore':'/tests/e2e/m08-restore-fixture.tsx','/shared-panels-check':'/tests/e2e/shared-panels-fixture.tsx'}});
