import {e2eViteConfig} from './vite.config';

export default e2eViteConfig({useRepoRoot:true,outputCache:'test-results/tool-programs',port:5587,
  optimizeEntries:['tests/e2e/tool-programs-fixture.tsx'],fixtureName:'tool-programs-fixture',omitWatch:true,fixturePages:{'/tool-programs':'/tests/e2e/tool-programs-fixture.tsx'}});
