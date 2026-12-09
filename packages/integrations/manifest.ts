import {z} from 'zod';
import {sha256Hex} from '../core/hash.ts';
import {Sha256Hex} from '../contracts/hashing.ts';
import {lstat,open} from 'node:fs/promises';
import {isAbsolute,relative,resolve,sep} from 'node:path';
import type {IntegrationId,IntegrationStatus} from '../contracts/integrations.ts';

export interface IntegrationFile {path:string;bytes:number;sha256:string;source:string;gitBlob?:string;use?:'upstream-validator'|'reference-example'}
export interface IntegrationDefinition {
 id:IntegrationId;name:string;version:string;license:string[];
 upstream:{repository:string;pin:string};additionalSources?:{repository:string;pin:string}[];
 files:IntegrationFile[];skills:{name:string;path:string;description:string}[];
 capabilities:IntegrationStatus['capabilities'];
 runtime?:{kind:'node'|'python';entry:string;args:string[];package?:string;version:string};
}
export interface IntegrationManifest {version:1;createdAt:string;integrations:IntegrationDefinition[];bytes:number}
export const integrationIds=['humanizer','emil','impeccable','graphify','promptfoo','biome','superpowers','spec-kit','context7','ponytail'] as const;
const text=(max=200)=>z.string().min(1).max(max);
const unique=(values:readonly string[])=>new Set(values).size===values.length;
const capabilityList=z.array(text()).max(64).refine(unique);
const integrationFileSchema=z.strictObject({
 path:text(4096),bytes:z.number().int().min(0).max(64*1024*1024),sha256:Sha256Hex,source:text(2048),
 gitBlob:z.string().regex(/^[a-f0-9]{40}$/).optional(),use:z.enum(['upstream-validator','reference-example']).optional(),
});
const integrationRuntimeSchema=z.strictObject({
 kind:z.enum(['node','python']),entry:text(300),args:z.array(text(1024)).max(64),package:text(300).optional(),version:text(100),
}).superRefine((runtime,ctx)=>{if(runtime.kind==='node'&&!runtime.package)ctx.addIssue({code:'custom',message:'Node runtime requires a pinned package'});});
const integrationDefinitionSchema=z.strictObject({
 id:z.enum(integrationIds),name:text(100),version:text(100),license:z.array(text(120)).min(1).max(16).refine(unique),
 upstream:z.strictObject({repository:text(2048),pin:text(120)}),additionalSources:z.array(z.strictObject({repository:text(2048),pin:text(120)})).max(8).optional(),
 files:z.array(integrationFileSchema).min(1).max(512),
 skills:z.array(z.strictObject({name:text(200),path:text(4096),description:z.string().max(1024)})).max(128),
 capabilities:z.strictObject({skills:capabilityList,mcp:z.boolean(),hooks:capabilityList,commands:capabilityList}),
 runtime:integrationRuntimeSchema.optional(),
}).superRefine((item,ctx)=>{
 if(!unique(item.skills.map(skill=>skill.name))||!unique(item.skills.map(skill=>skill.path)))ctx.addIssue({code:'custom',message:'Integration skill names and paths must be unique'});
 if(item.runtime&&(item.runtime.entry.includes('\\')||item.runtime.entry.includes(':')||item.runtime.entry.split('/').some(part=>!part||part==='.'||part==='..')))ctx.addIssue({code:'custom',message:'Integration runtime entries must stay within their managed installation'});
 const expected=item.skills.map(skill=>item.id+':'+skill.name);
 if(JSON.stringify(item.capabilities.skills)!==JSON.stringify(expected))ctx.addIssue({code:'custom',message:'Capability skills must exactly mirror admitted skill entries'});
 for(const skill of item.skills){
  const file=item.files.find(file=>file.path===skill.path);
  if(!file||file.use!==undefined)ctx.addIssue({code:'custom',message:'Every admitted skill entry requires checksum custody'});
 }
});
const integrationManifestSchema=z.strictObject({
 version:z.literal(1),createdAt:z.string().datetime(),integrations:z.array(integrationDefinitionSchema).length(integrationIds.length),bytes:z.number().int().min(0).max(256*1024*1024),
}).superRefine((manifest,ctx)=>{
 if(new Set(manifest.integrations.map(item=>item.id)).size!==integrationIds.length||integrationIds.some(id=>!manifest.integrations.some(item=>item.id===id)))ctx.addIssue({code:'custom',message:'Bundled integration registry does not match the explicit allowlist'});
 const files=manifest.integrations.flatMap(item=>item.files.map(file=>file.path));
 if(!unique(files))ctx.addIssue({code:'custom',message:'Integration custody paths must be unique'});
 if(manifest.bytes!==manifest.integrations.reduce((sum,item)=>sum+item.files.reduce((bytes,file)=>bytes+file.bytes,0),0))ctx.addIssue({code:'custom',message:'Integration byte total must exactly match custody records'});
});
export const sha256=sha256Hex;
export function payloadPath(root:string,path:string){
 if(!path||path.includes('\\')||path.includes(':')||path.split('/').some(part=>!part||part==='.'||part==='..'))throw Error('Invalid integration payload path');
 const target=resolve(root,...path.split('/')),part=relative(resolve(root),target);if(part==='..'||part.startsWith('..'+sep)||isAbsolute(part))throw Error('Integration payload leaves its root');return target;
}
export async function ordinaryFile(path:string,maxBytes=64*1024*1024,allowPackageHardlinks=false){
 const info=await lstat(path);if(!info.isFile()||info.isSymbolicLink()||!allowPackageHardlinks&&info.nlink!==1||info.size>maxBytes)throw Error('Integration payload requires bounded ordinary files: '+path);
 const handle=await open(path,'r');
 try{
  const opened=await handle.stat();
  if(!opened.isFile()||opened.size!==info.size||(!allowPackageHardlinks&&opened.nlink!==1))throw Error('Integration payload changed while reading');
  const data=Buffer.alloc(info.size+1);let length=0;
  while(length<data.length){const part=await handle.read(data,length,data.length-length,length);if(!part.bytesRead)break;length+=part.bytesRead;}
  const after=await handle.stat();
  if(length!==info.size||after.size!==info.size||(!allowPackageHardlinks&&after.nlink!==1))throw Error('Integration payload changed while reading');
  return data.subarray(0,length);
 }finally{await handle.close();}
}
/** pnpm dependencies can be hardlinked; native Biome exceeds source-file limits. */
export const dependencyFile=(path:string)=>ordinaryFile(path,256*1024*1024,true);
export const installedIntegrationFiles=(item:IntegrationDefinition)=>item.files.filter(file=>file.use!=='upstream-validator');
export async function readManifest(root:string):Promise<IntegrationManifest>{
 const bytes=await ordinaryFile(resolve(root,'third-party/integrations/manifest.json'),4*1024*1024);
 let parsed:unknown;
 try{parsed=JSON.parse(bytes.toString());}catch{throw Error('Bundled integration registry is not valid JSON');}
 const result=integrationManifestSchema.safeParse(parsed);
 if(!result.success)throw Error('Bundled integration registry is invalid');
 const value:IntegrationManifest=result.data;
 for(const item of value.integrations)for(const file of item.files){payloadPath(root,file.path);if(!file.path.startsWith('third-party/integrations/')||file.use==='upstream-validator'&&item.skills.some(skill=>skill.path===file.path))throw Error('Invalid integration custody record');}
 return value;
}
export async function verifyDefinition(root:string,item:IntegrationDefinition,options:{includeUpstream?:boolean}={}){
 const files=options.includeUpstream?item.files:installedIntegrationFiles(item);
 for(const file of files){const data=await ordinaryFile(payloadPath(root,file.path));if(data.length!==file.bytes||sha256(data)!==file.sha256)throw Error('Integration payload checksum mismatch: '+file.path);}
}
