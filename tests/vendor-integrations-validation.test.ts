import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {vendorIntegrations} from '../scripts/vendor-integrations.ts';

const roots:string[]=[];
afterEach(async()=>{vi.unstubAllGlobals();for(const root of roots.splice(0))await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
const root=async()=>{const directory=await mkdtemp(join(tmpdir(),'vendor-validation-'));roots.push(directory);return directory;};
const response=(body:unknown)=>({ok:true,status:200,arrayBuffer:async()=>Buffer.isBuffer(body)?body:Buffer.from(typeof body==='string'?body:JSON.stringify(body))}) as unknown as Response;

it('rejects malformed GitHub tree metadata before using it',async()=>{
 vi.stubGlobal('fetch',async()=>response({truncated:false,tree:[{path:'SKILL.md',type:'blob',sha:'not-a-sha'}]}));
 await expect(vendorIntegrations(await root())).rejects.toThrow(/GitHub upstream tree is invalid/i);
});

it('rejects malformed npm distribution metadata before using it',async()=>{
 const engine=await readFile('third-party/integrations/impeccable/engine/impeccable.exe');
 vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>{
  const url=String(input);
  if(url.startsWith('https://api.github.com/'))return response({sha:'0'.repeat(40),url,truncated:false,tree:[]});
  if(url.startsWith('https://registry.npmjs.org/'))return response({dist:{integrity:'not-integrity',tarball:'not-a-url'},gitHead:'bad'});
  if(url.includes('impeccable-windows-x64.exe'))return response(engine);
  return response('fixture bytes');
 });
 await expect(vendorIntegrations(await root())).rejects.toThrow(/npm registry version metadata is invalid/i);
});
