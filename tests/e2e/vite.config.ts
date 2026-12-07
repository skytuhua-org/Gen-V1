import {readFileSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {defineConfig,normalizePath,type Plugin} from 'vite';
import {application} from '../../vite.config';

export const e2eRepoRoot=resolve(import.meta.dirname,'../..');
const e2eNodeModules=realpathSync(resolve(e2eRepoRoot,'node_modules'));

type E2eViteConfigOptions={
  harnessCache?:string;
  tmpCache?:string;
  outputCache?:string;
  port?:number;
  root?:string;
  useRepoRoot?:boolean;
  strictFs?:boolean;
  optimizeEntries?:string[];
  fixtureName?:string;
  fixturePages?:Record<string,string>;
  compactViewport?:boolean;
  omitWatch?:boolean;
};

function fixturePagesPlugin(name:string,pages:Record<string,string>,compactViewport=false):Plugin{
  const viewport=compactViewport?'width=device-width,initial-scale=1':'width=device-width, initial-scale=1';
  return {name,configureServer(server){
    server.middlewares.use((request,response,next)=>{
      const entry=pages[new URL(request.url??'/','http://localhost').pathname];
      if(!entry)return next();
      const html=`<!doctype html><html data-theme="dark"><head><meta name="viewport" content="${viewport}"></head><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`;
      void server.transformIndexHtml(request.url!,html).then(value=>{response.setHeader('Content-Type','text/html');response.end(value);}).catch(next);
    });
  }};
}

export function e2eViteConfig(options:E2eViteConfigOptions={}){
  const cacheDir=(options.harnessCache?resolve(e2eRepoRoot,`.harness-${options.harnessCache}/node_modules/.vite`):undefined)
    ??(options.tmpCache?resolve(tmpdir(),options.tmpCache):undefined)
    ??(options.outputCache?resolve(process.env.GEN_BROWSER_OUTPUT_DIR??options.outputCache,'node_modules/.vite'):undefined);
  const root=options.root??(options.useRepoRoot?e2eRepoRoot:undefined);
  return defineConfig({...base,
    ...(root?{root}:{}),
    ...(cacheDir?{cacheDir}:{}),
    ...(options.optimizeEntries?{optimizeDeps:{entries:options.optimizeEntries}}:{}),
    ...(options.fixturePages?{plugins:[...base.plugins??[],fixturePagesPlugin(options.fixtureName??'e2e-fixture',options.fixturePages,options.compactViewport)]}:{}),
    server:{...base.server,
      ...(options.port?{port:options.port}:{}),
      fs:{...(options.strictFs?{strict:true}:{}),allow:[e2eRepoRoot,e2eNodeModules]},
      ...(options.omitWatch?{watch:undefined}:{}),
    },
  });
}

// Contract tests own their hosts or intercept APIs. A missed intercept must
// never fall through to the user's running host on 4317.
const base=defineConfig({ ...application,
  plugins:[...application.plugins??[],{name:'root-plan-timeline-fixture',configureServer(server){
    server.middlewares.use((request,response,next)=>{
      if(new URL(request.url??'/','http://localhost').pathname!=='/plan-timeline.html')return next();
      const entry='/@fs/'+normalizePath(resolve('tests/e2e/plan-timeline-renderer.tsx'));
      const html=readFileSync(resolve('tests/e2e/plan-timeline.html'),'utf8').replace('src="./plan-timeline-renderer.tsx"',`src="${entry}"`);
      void server.transformIndexHtml(request.url!,html).then(value=>{response.setHeader('Content-Type','text/html');response.end(value);}).catch(next);
    });
  }}],
  cacheDir:resolve(process.env.GEN_BROWSER_OUTPUT_DIR??'/tmp/wo5-run-d-integration-results','node_modules/.vite'), server: { host: '127.0.0.1', port: 5499, strictPort: true,watch:{ignored:['**/.harness*/**']}, fs:{allow:[resolve('.'),realpathSync('node_modules')]} } });

export default base;
