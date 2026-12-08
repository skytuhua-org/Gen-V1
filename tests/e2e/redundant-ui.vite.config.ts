import {e2eViteConfig} from './vite.config';

export default e2eViteConfig({useRepoRoot:true,outputCache:'/tmp/wo5-run-d-redundant-ui-playwright',port:5526,
  optimizeEntries:['tests/e2e/redundant-ui-fixture.tsx','apps/web/src/main.tsx'],fixtureName:'redundant-ui-fixture',fixturePages:{'/redundant-ui':'/tests/e2e/redundant-ui-fixture.tsx','/actual-app':'/apps/web/src/main.tsx'},compactViewport:true});
