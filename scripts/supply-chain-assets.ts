import {lstat,readFile,realpath} from 'node:fs/promises';
import {isAbsolute,relative,resolve,sep} from 'node:path';
import {z} from 'zod';
import {sha256Hex} from './hashing.ts';

export class SupplyChainEvidenceError extends Error {
 readonly code:string;
 constructor(code:string,message:string,options?:ErrorOptions){
  super(message,options);this.name='SupplyChainEvidenceError';this.code=code;
 }
}

const failure=(code:string,message:string,cause?:unknown)=>new SupplyChainEvidenceError(code,message,cause===undefined?undefined:{cause});
const sha256Schema=z.string().regex(/^[a-f0-9]{64}$/);
const componentIdSchema=z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const MAX_FILE_BYTES=64*1024*1024,MAX_COMPONENT_BYTES=1024*1024*1024*1024,MAX_COMPONENT_FILES=1_000_000;

export function repositoryRelativePath(path:string):boolean{
 if(!path||path.length>4096||path.includes('\0')||path.includes('\\')||path.includes(':')||path.startsWith('/')||isAbsolute(path))return false;
 return path.split('/').every(part=>part.length>0&&part!=='.'&&part!=='..');
}

const repositoryPathSchema=z.string().min(1).max(4096).refine(repositoryRelativePath,{message:'expected a repository-relative POSIX path without traversal'});
export const supplyChainFileDigestSchema=z.strictObject({
 path:repositoryPathSchema,
 bytes:z.number().int().nonnegative().max(MAX_COMPONENT_BYTES),
 sha256:sha256Schema,
});
export const supplyChainComponentSchema=z.strictObject({
 id:componentIdSchema,
 kind:z.enum(['runtime','toolchain','payload','native']),
 version:z.string().min(1).max(200),
 required:z.boolean(),
 lockfiles:z.array(supplyChainFileDigestSchema).max(32),
 artifacts:z.array(supplyChainFileDigestSchema).max(128),
 fileCount:z.number().int().nonnegative().max(MAX_COMPONENT_FILES),
 byteCount:z.number().int().nonnegative().max(MAX_COMPONENT_BYTES),
});
export const supplyChainEvidenceSchema=z.strictObject({
 version:z.literal(1),
 components:z.array(supplyChainComponentSchema).min(1).max(64),
});
export type SupplyChainFileDigest=z.infer<typeof supplyChainFileDigestSchema>;
export type SupplyChainComponent=z.infer<typeof supplyChainComponentSchema>;
export type SupplyChainEvidence=z.infer<typeof supplyChainEvidenceSchema>;

export const DEFAULT_REQUIRED_SUPPLY_CHAIN_COMPONENTS=['node','electron','git','hermes','integrations','native'] as const;

function parseWith<T>(schema:z.ZodType<T>,value:unknown,description:string):T{
 try{return schema.parse(value);}
 catch(error){throw failure('SUPPLY_CHAIN_EVIDENCE_INVALID',description+' is invalid.',error);}
}

function stableValue(value:unknown):string{
 if(value===null)return 'null';
 if(Array.isArray(value))return '['+value.map(stableValue).join(',')+']';
 if(typeof value==='object'){
  const record=value as Record<string,unknown>;
  return '{'+Object.keys(record).sort().map(key=>{
   const item=record[key];
   if(item===undefined)throw failure('SUPPLY_CHAIN_SERIALIZATION_INVALID','Supply-chain evidence cannot contain undefined values.');
   return JSON.stringify(key)+':'+stableValue(item);
  }).join(',')+'}';
 }
 if(typeof value==='number'&&!Number.isFinite(value))throw failure('SUPPLY_CHAIN_SERIALIZATION_INVALID','Supply-chain evidence cannot contain non-finite numbers.');
 if(['string','number','boolean'].includes(typeof value))return JSON.stringify(value) as string;
 throw failure('SUPPLY_CHAIN_SERIALIZATION_INVALID','Supply-chain evidence contains an unsupported value type.');
}

function validateDigestPaths(component:SupplyChainComponent){
 const paths=new Set<string>();
 for(const file of [...component.lockfiles,...component.artifacts]){
  if(paths.has(file.path))throw failure('SUPPLY_CHAIN_PATH_DUPLICATE','Supply-chain component '+component.id+' repeats digest path '+file.path+'.');
  paths.add(file.path);
 }
}

function validateComponentSet(components:SupplyChainComponent[],required:string[]){
 if(new Set(required).size!==required.length)throw failure('SUPPLY_CHAIN_COMPONENT_DUPLICATE','Required supply-chain component list repeats an id.');
 const byId=new Map<string,SupplyChainComponent>();
 for(const component of components){
  if(byId.has(component.id))throw failure('SUPPLY_CHAIN_COMPONENT_DUPLICATE','Supply-chain evidence repeats component '+component.id+'.');
  validateDigestPaths(component);byId.set(component.id,component);
 }
 for(const id of required){
  const component=byId.get(id);
  if(!component)throw failure('SUPPLY_CHAIN_COMPONENT_MISSING','Required supply-chain component '+id+' is absent.');
  if(!component.required)throw failure('SUPPLY_CHAIN_COMPONENT_REQUIRED','Required supply-chain component '+id+' must be marked required.');
 }
}

function requiredComponents(options:{requiredComponents?:readonly string[]}):string[]{
 return parseWith(z.array(componentIdSchema).min(1).max(64),options.requiredComponents??DEFAULT_REQUIRED_SUPPLY_CHAIN_COMPONENTS,'Required supply-chain component list');
}

export function validateSupplyChainEvidence(input:unknown,options:{requiredComponents?:readonly string[]}={}):SupplyChainEvidence{
 const evidence=parseWith(supplyChainEvidenceSchema,input,'Supply-chain evidence');
 validateComponentSet(evidence.components,requiredComponents(options));
 return evidence;
}

export function collectSupplyChainEvidence(input:unknown,options:{requiredComponents?:readonly string[]}={}):SupplyChainEvidence{
 const components=parseWith(z.array(supplyChainComponentSchema).min(1).max(64),input,'Supply-chain component list');
 validateComponentSet(components,requiredComponents(options));
 return validateSupplyChainEvidence({version:1,components:[...components].sort((a,b)=>a.id.localeCompare(b.id))},options);
}

export function serializeSupplyChainEvidence(evidence:unknown,options:{requiredComponents?:readonly string[]}={}):string{
 return stableValue(validateSupplyChainEvidence(evidence,options));
}

export function parseSupplyChainEvidence(text:string,options:{requiredComponents?:readonly string[]}={}):SupplyChainEvidence{
 let value:unknown;
 try{value=JSON.parse(text);}catch(error){throw failure('SUPPLY_CHAIN_EVIDENCE_INVALID','Supply-chain evidence JSON is invalid.',error);}
 return validateSupplyChainEvidence(value,options);
}

export async function hashSupplyChainFile(root:string,path:string,maxBytes=MAX_FILE_BYTES):Promise<SupplyChainFileDigest>{
 if(!repositoryRelativePath(path))throw failure('SUPPLY_CHAIN_PATH_INVALID','Supply-chain digest path is not a repository-relative POSIX path: '+path);
 if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_COMPONENT_BYTES)throw failure('SUPPLY_CHAIN_FILE_INVALID','Supply-chain digest byte cap is invalid.');
 const base=resolve(root),target=resolve(base,...path.split('/')),inside=relative(base,target);
 if(inside==='..'||inside.startsWith('..'+sep)||isAbsolute(inside))throw failure('SUPPLY_CHAIN_PATH_INVALID','Supply-chain digest path leaves its root: '+path);
 const info=await lstat(target);
 if(info.isSymbolicLink()||!info.isFile()||info.nlink!==1||info.size>maxBytes)throw failure('SUPPLY_CHAIN_FILE_INVALID','Supply-chain digest input must be a bounded ordinary single-link file: '+path);
 const baseReal=await realpath(base),targetReal=await realpath(target),realInside=relative(baseReal,targetReal);
 if(realInside==='..'||realInside.startsWith('..'+sep)||isAbsolute(realInside))throw failure('SUPPLY_CHAIN_PATH_INVALID','Supply-chain digest path leaves its root through a link: '+path);
 const bytes=await readFile(target),after=await lstat(target);
 if(bytes.length!==info.size||after.size!==info.size||after.mtimeMs!==info.mtimeMs||after.ctimeMs!==info.ctimeMs)throw failure('SUPPLY_CHAIN_FILE_INVALID','Supply-chain digest input changed during inspection: '+path);
 return {path,bytes:bytes.length,sha256:sha256Hex(bytes)};
}

export async function hashSupplyChainFiles(root:string,paths:readonly string[],maxBytes=MAX_FILE_BYTES):Promise<SupplyChainFileDigest[]>{
 const seen=new Set<string>();
 for(const path of paths){
  if(seen.has(path))throw failure('SUPPLY_CHAIN_PATH_DUPLICATE','Supply-chain digest path list repeats '+path+'.');
  seen.add(path);
 }
 const result:SupplyChainFileDigest[]=[];
 for(const path of paths)result.push(await hashSupplyChainFile(root,path,maxBytes));
 return result;
}
