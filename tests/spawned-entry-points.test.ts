import {existsSync,readdirSync,readFileSync} from 'node:fs';
import {dirname,relative,resolve,sep} from 'node:path';
import {expect,it} from 'vitest';
import inventory from '../scripts/spawned-entry-points.json';

type InventoryEntry={
 path:string;
 kind:string;
 coverage:'direct'|'launcher'|'waived';
 evidence:string[];
 notes:string;
 expires?:string;
};
type InventoryDocument={version:number;entries:InventoryEntry[]};

const root=resolve(import.meta.dirname,'..');
const posix=(path:string)=>path.split(sep).join('/');
const sourceExtensions=new Set(['.ts','.tsx','.js','.mjs']);

function walk(directory:string):string[]{
 const out:string[]=[];
 for(const item of readdirSync(directory,{withFileTypes:true})){
  if(['node_modules','dist','generated','.git'].includes(item.name))continue;
  const path=resolve(directory,item.name);
  if(item.isDirectory())out.push(...walk(path));
  else if(item.isFile())out.push(path);
 }
 return out;
}

function resolveInsideRepository(spec:string,owner:string):string|null{
 const target=resolve(dirname(owner),spec);
 if(!existsSync(target))return null;
 const rel=posix(relative(root,target));
 return rel.startsWith('..')?null:rel;
}

function scanSpawnedEntries():string[]{
 // scripts/** already force-reruns every test in vitest.config.ts; this inventory
 // covers product entries that can otherwise evade the module-import graph.
 const found=new Map<string,string>();
 const relativeUrl=/new\s+URL\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g;
 const spawnedPythonPath=/['"]((?:packages|apps)\/[^'"]*worker\.py)['"]/g;
 for(const base of ['apps','packages']){
  for(const file of walk(resolve(root,base))){
   if(!sourceExtensions.has(file.slice(file.lastIndexOf('.'))))continue;
   const text=readFileSync(file,'utf8');
   const specs=[...text.matchAll(relativeUrl)].map(match=>match[1]);
   const launchesProcess=/\b(?:spawn|spawnSync|fork|execFile)\s*\(/.test(text);
   const launchesWorker=/new\s+Worker\s*\(/.test(text);
   const installsPreload=text.includes('TRUSTED_MODULE_PRELOAD_ARGUMENTS');
   const add=(spec:string)=>{
    const path=resolveInsideRepository(spec,file);
    if(path)found.set(path,posix(relative(root,file)));
   };
   if(launchesProcess||launchesWorker||installsPreload)for(const spec of specs)add(spec);
   for(const spec of specs)if(/(?:worker|supervisor)\.py$/.test(spec))add(spec);
   if(launchesProcess){
    for(const match of text.matchAll(spawnedPythonPath)){
     if(existsSync(resolve(root,match[1])))found.set(match[1],posix(relative(root,file)));
    }
   }
  }
 }
 return [...found.keys()].sort();
}

function record(value:unknown):value is Record<string,unknown>{return typeof value==='object'&&value!==null&&!Array.isArray(value);}

function inventoryErrors(value:unknown,detected:string[],now=Date.now()):string[]{
 const errors:string[]=[];
 if(!record(value)||value.version!==1||!Array.isArray(value.entries))return ['inventory must be a version-1 object with entries'];
 const entries=value.entries as unknown[];
 const paths=new Set<string>();
 for(const [index,item] of entries.entries()){
  if(!record(item)){errors.push(`entry ${index} is not an object`);continue;}
  const keys=Object.keys(item).sort(),allowed=['coverage','evidence','expires','kind','notes','path'];
  if(keys.some(key=>!allowed.includes(key)))errors.push(`entry ${index} has an unknown key`);
  if(typeof item.path!=='string'||!item.path.match(/^(apps|packages)\//)){errors.push(`entry ${index} has an invalid path`);continue;}
  if(paths.has(item.path))errors.push(`${item.path} is duplicated`);
  paths.add(item.path);
  if(!existsSync(resolve(root,item.path)))errors.push(`${item.path} does not exist`);
  if(typeof item.kind!=='string'||!item.kind)errors.push(`${item.path} has no kind`);
  if(item.coverage!=='direct'&&item.coverage!=='launcher'&&item.coverage!=='waived')errors.push(`${item.path} has invalid coverage`);
  if(!Array.isArray(item.evidence)||!item.evidence.length||item.evidence.some(path=>typeof path!=='string'||!existsSync(resolve(root,path))))errors.push(`${item.path} has missing evidence`);
  if(typeof item.notes!=='string'||item.notes.length<20)errors.push(`${item.path} has no exact rationale`);
  if(item.coverage==='waived'){
   if(typeof item.expires!=='string'||!Number.isFinite(Date.parse(item.expires)))errors.push(`${item.path} waiver has no valid expiry`);
   else if(Date.parse(item.expires)<=now)errors.push(`${item.path} waiver is expired`);
  }else if(item.expires!==undefined)errors.push(`${item.path} has expiry without waiver`);
 }
 const sorted=[...paths].sort();
 if(JSON.stringify([...paths])!==JSON.stringify(sorted))errors.push('entries are not sorted by path');
 const missing=detected.filter(path=>!paths.has(path)),extra=[...paths].filter(path=>!detected.includes(path));
 for(const path of missing)errors.push(`${path} is spawned but unregistered`);
 for(const path of extra)errors.push(`${path} is registered but not detected as spawned`);
 return errors;
}

const detected=scanSpawnedEntries();
const typedInventory=inventory as InventoryDocument;

it('registers exactly the spawned entry points detectable in source',()=>{
 expect(inventoryErrors(inventory,detected)).toEqual([]);
 expect(typedInventory.entries.map(entry=>entry.path).sort()).toEqual(detected);
});

it('accepts the two audit-named entries explicitly',()=>{
 const paths=new Set(typedInventory.entries.map(entry=>entry.path));
 expect(paths.has('packages/runtime-official/history-command.ts')).toBe(true);
 expect(paths.has('packages/runtime/tool-program-worker-child.mjs')).toBe(true);
});

it('fails closed for an unregistered spawned entry',()=>{
 const copy=structuredClone(inventory) as InventoryDocument;
 copy.entries=copy.entries.filter(entry=>entry.path!=='packages/runtime-official/history-command.ts');
 expect(inventoryErrors(copy,detected)).toContain('packages/runtime-official/history-command.ts is spawned but unregistered');
});

it('fails closed for an expired waiver',()=>{
 const copy=structuredClone(inventory) as InventoryDocument;
 copy.entries[0]={...copy.entries[0],coverage:'waived',expires:'2026-01-01T00:00:00Z'};
 expect(inventoryErrors(copy,detected)).toContain(`${copy.entries[0].path} waiver is expired`);
});

it('keeps non-extension-covered spawned entries in the narrow force-rerun set',()=>{
 const config=readFileSync(resolve(root,'vitest.config.ts'),'utf8');
 const extensionCovered=/\.(py|ps1)$/;
 for(const entry of typedInventory.entries){
  if(extensionCovered.test(entry.path))continue;
  expect(config).toContain(`"**/${entry.path}"`);
 }
});
