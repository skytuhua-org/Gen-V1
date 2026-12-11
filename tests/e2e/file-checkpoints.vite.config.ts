import {e2eViteConfig} from './vite.config';

export default e2eViteConfig({useRepoRoot:true,outputCache:'test-results/file-checkpoints',port:5525,
  optimizeEntries:['tests/e2e/file-checkpoints-fixture.tsx'],fixtureName:'file-checkpoints-fixture',fixturePages:{'/file-checkpoints':'/tests/e2e/file-checkpoints-fixture.tsx'}});
