import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';

const outDir=resolve('dist/plugin-worker');
await mkdir(outDir,{recursive:true});
await build({
  entryPoints:['packages/plugins/worker-entry.ts'],
  outfile:resolve(outDir,'worker-entry.mjs'),
  bundle:true,
  format:'esm',
  platform:'node',
  target:'node24',
  sourcemap:false,
  logLevel:'silent',
});
console.log('Plugin worker built: '+outDir);
