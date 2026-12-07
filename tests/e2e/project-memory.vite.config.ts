import {e2eViteConfig} from './vite.config';

export default e2eViteConfig({useRepoRoot:true,outputCache:'test-results/project-memory',port:5538,
  optimizeEntries:['tests/e2e/project-memory-fixture.tsx'],fixtureName:'project-memory-fixture',fixturePages:{'/project-memory':'/tests/e2e/project-memory-fixture.tsx'}});
