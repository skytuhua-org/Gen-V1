import {afterEach,expect,it} from 'vitest';
import {mkdtemp,mkdir,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sha256Hex} from '../scripts/hashing.ts';
import {DEFAULT_REQUIRED_SUPPLY_CHAIN_COMPONENTS,SupplyChainEvidenceError,collectSupplyChainEvidence,hashSupplyChainFile,hashSupplyChainFiles,parseSupplyChainEvidence,repositoryRelativePath,serializeSupplyChainEvidence,type SupplyChainComponent} from '../scripts/supply-chain-assets.ts';

const directories:string[]=[];
afterEach(async()=>{for(const directory of directories.splice(0))await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
async function directory(){const value=await mkdtemp(join(tmpdir(),'harness-supply-chain-'));directories.push(value);return value;}
const digest=(letter:string)=>letter.repeat(64);
const file=(path:string,letter='a',bytes=1)=>({path,bytes,sha256:digest(letter)});
function component(id:string,overrides:Partial<SupplyChainComponent>={}):SupplyChainComponent{
 return {id,kind:'runtime',version:'1.0.0',required:true,lockfiles:[file(`locks/${id}.json`)],artifacts:[],fileCount:1,byteCount:1,...overrides};
}
function representative(){
 const kinds:Record<string,SupplyChainComponent['kind']>={node:'runtime',electron:'runtime',git:'toolchain',hermes:'payload',integrations:'payload',native:'native'};
 return DEFAULT_REQUIRED_SUPPLY_CHAIN_COMPONENTS.map(id=>component(id,{kind:kinds[id],version:id+'-1'}));
}

it('validates representative components and serializes byte-stable deterministic evidence',()=>{
 const evidence=collectSupplyChainEvidence([...representative()].reverse());
 expect(evidence.components.map(item=>item.id)).toEqual([...DEFAULT_REQUIRED_SUPPLY_CHAIN_COMPONENTS].sort());
 const first=serializeSupplyChainEvidence(evidence),second=serializeSupplyChainEvidence(evidence);
 expect(first).toBe(second);expect(parseSupplyChainEvidence(first)).toEqual(evidence);
 const reordered=collectSupplyChainEvidence([...representative()].reverse());
 expect(serializeSupplyChainEvidence(reordered)).toBe(first);
});

it('hashes bounded ordinary manifest and lock files with exact digests',async()=>{
 const root=await directory();await mkdir(join(root,'locks'),{recursive:true});
 const one=Buffer.from('{"lock":true}\n'),two=Buffer.from('{"manifest":[]}\n');
 await writeFile(join(root,'locks','one.json'),one);await writeFile(join(root,'locks','two.json'),two);
 expect(await hashSupplyChainFile(root,'locks/one.json')).toEqual({path:'locks/one.json',bytes:one.length,sha256:sha256Hex(one)});
 expect(await hashSupplyChainFiles(root,['locks/one.json','locks/two.json'])).toEqual([
  {path:'locks/one.json',bytes:one.length,sha256:sha256Hex(one)},
  {path:'locks/two.json',bytes:two.length,sha256:sha256Hex(two)},
 ]);
});

it('rejects linked intermediate directories that escape the declared root',async()=>{
 const root=await directory(),outside=await directory();
 await writeFile(join(outside,'one.json'),'outside');
 await symlink(outside,join(root,'locks'),'junction');
 await expect(hashSupplyChainFile(root,'locks/one.json')).rejects.toThrowError(expect.objectContaining({code:'SUPPLY_CHAIN_PATH_INVALID'}));
});

it('rejects invalid hashes and negative counts',()=>{
 const components=representative();
 components[0]={...components[0],lockfiles:[{path:'locks/node.json',bytes:1,sha256:'not-a-sha'}]};
 expect(()=>collectSupplyChainEvidence(components)).toThrowError(SupplyChainEvidenceError);
 for(const patch of [{fileCount:-1},{byteCount:-1}]){
  const invalid=representative();invalid[1]={...invalid[1],...patch};
  expect(()=>collectSupplyChainEvidence(invalid)).toThrowError(SupplyChainEvidenceError);
 }
});

it('rejects duplicate and missing required components precisely',()=>{
 const duplicate=[...representative(),component('node')];
 expect(()=>collectSupplyChainEvidence(duplicate)).toThrowError(expect.objectContaining({code:'SUPPLY_CHAIN_COMPONENT_DUPLICATE'}));
 const missing=representative().filter(item=>item.id!=='electron');
 expect(()=>collectSupplyChainEvidence(missing)).toThrowError(expect.objectContaining({code:'SUPPLY_CHAIN_COMPONENT_MISSING'}));
 const unmarked=representative();unmarked[2]={...unmarked[2],required:false};
 expect(()=>collectSupplyChainEvidence(unmarked)).toThrowError(expect.objectContaining({code:'SUPPLY_CHAIN_COMPONENT_REQUIRED'}));
 const reparsed=JSON.parse(serializeSupplyChainEvidence(collectSupplyChainEvidence(representative()))) as {components:unknown[]};
 reparsed.components.push(reparsed.components[0]);
 expect(()=>parseSupplyChainEvidence(JSON.stringify(reparsed))).toThrowError(expect.objectContaining({code:'SUPPLY_CHAIN_COMPONENT_DUPLICATE'}));
});

it('rejects absolute, traversal, repeated, and non-portable paths',async()=>{
 for(const path of ['/abs/manifest.json','C:/abs/manifest.json','../manifest.json','locks/../manifest.json','locks\\manifest.json','locks//manifest.json','','manifest.json\0'])expect(repositoryRelativePath(path)).toBe(false);
 expect(repositoryRelativePath('third-party/integrations/PYTHON_LOCK.json')).toBe(true);
 const invalid=representative();invalid[0]={...invalid[0],lockfiles:[file('../outside.json')]};
 expect(()=>collectSupplyChainEvidence(invalid)).toThrowError(SupplyChainEvidenceError);
 const root=await directory();
 await expect(hashSupplyChainFile(root,'../outside.json')).rejects.toThrowError(expect.objectContaining({code:'SUPPLY_CHAIN_PATH_INVALID'}));
 await expect(hashSupplyChainFiles(root,['same.json','same.json'])).rejects.toThrowError(expect.objectContaining({code:'SUPPLY_CHAIN_PATH_DUPLICATE'}));
});
