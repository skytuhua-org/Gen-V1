import type { ApiErrorCode } from '../contracts/errors.ts';
import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {HarnessError} from '../contracts/index.ts';
import {Sha256Hex} from '../contracts/hashing.ts';
import {skillCatalogEntrySchema,skillCatalogPageSchema,skillCatalogQuerySchema,skillCatalogSourceSchema,skillReferenceSchema,type SkillAvailability,type SkillCatalogEntry,type SkillCatalogPage,type SkillCatalogQuery,type SkillCatalogScope,type SkillCatalogSource,type SkillReference} from '../contracts/skill-catalog.ts';

export const catalogPackageByteLimit=16*1024*1024;
export const catalogHash=(value:unknown)=>createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
export interface CatalogFileCustody {path:string;bytes:number;digest:string;identity?:{dev:string;ino:string}}
export interface CatalogCustody {kind:'filesystem'|'harness';root?:string;path?:string;identity?:{dev:string;ino:string};files:CatalogFileCustody[];record?:{name:string;revision:number};binding:string}
export interface CatalogItem {entry:SkillCatalogEntry;custody?:CatalogCustody}
export interface CatalogInventory {sources:SkillCatalogSource[];items:CatalogItem[]}
/** Only the owning host may supply a capability provider; HTTP never accepts roots or provider IDs. */
export interface SkillCatalogCapabilityProvider {
 scope:SkillCatalogScope;
 read(context:SkillCatalogQuery):Promise<CatalogInventory>;
 /** Host-owned revision covering every inventory/custody/authority change. Null or absence requires a live read. */
 cacheRevision?(context:SkillCatalogQuery):string|null;
}
export const personalScope={kind:'personal'} as const;
export const unavailable=(reason:Extract<SkillAvailability,{status:'unavailable'}>['reason']):SkillAvailability=>({status:'unavailable',reason});
export function catalogItem(sourceId:string,locatorKey:string,metadata:{name:string;description:string},custody:CatalogCustody,availability:SkillAvailability={status:'available'}):CatalogItem{
 const locator=catalogHash(locatorKey),id=sourceId+':'+locator,digest=catalogHash(custody.files.map(({path,bytes,digest})=>({path,bytes,digest}))),sourceBinding=catalogHash(custody);
 const ref:SkillReference={version:1,scope:personalScope,sourceId,skillId:id,locator,digest,sourceBinding,revision:catalogHash({digest,sourceBinding,metadata,availability})};
 return{entry:{id,sourceId,...metadata,files:custody.files.length,availability,ref:availability.status==='available'?ref:null},custody};
}
export function deniedItem(sourceId:string,key:string,reason:Extract<SkillAvailability,{status:'unavailable'}>['reason']):CatalogItem{
 const fallback=key.split('/').at(-1)??key;
 return{entry:{id:sourceId+':'+catalogHash(key),sourceId,name:Array.from(fallback).slice(0,200).join('')||'Unavailable skill',description:'',files:0,availability:unavailable(reason),ref:null}};
}
const fail=(code:ApiErrorCode,message:string):never=>{throw new HarnessError(code,message);};
const hash=Sha256Hex;
const custodyIdentitySchema=z.strictObject({dev:z.string().regex(/^\d{1,20}$/),ino:z.string().regex(/^\d{1,20}$/)});
const catalogPathSchema=z.string().min(1).max(4096).refine(path=>!/[\x00-\x1f]/.test(path)&&!path.includes('\\')&&!path.startsWith('/')&&!/^[A-Za-z]:/.test(path)&&!path.split('/').some(part=>!part||part==='.'||part==='..'));
const catalogFileCustodySchema=z.strictObject({path:catalogPathSchema,bytes:z.number().int().nonnegative().max(catalogPackageByteLimit),digest:hash,identity:custodyIdentitySchema.optional()});
const catalogCustodySchema=z.strictObject({
 kind:z.enum(['filesystem','harness']),root:z.string().min(1).max(4096).optional(),path:z.string().min(1).max(4096).optional(),identity:custodyIdentitySchema.optional(),
 files:z.array(catalogFileCustodySchema).max(512),record:z.strictObject({name:z.string().min(1).max(200),revision:z.number().int().positive().max(Number.MAX_SAFE_INTEGER)}).optional(),binding:hash,
}).superRefine((custody,ctx)=>{
 if(custody.files.reduce((total,file)=>total+file.bytes,0)>catalogPackageByteLimit)ctx.addIssue({code:'custom',message:'The catalog custody exceeds its byte limit.'});
 if(custody.kind==='filesystem'&&(!custody.root||!custody.path||!custody.identity))ctx.addIssue({code:'custom',message:'Filesystem custody requires its root identity.'});
});
const catalogItemSchema=z.strictObject({entry:skillCatalogEntrySchema,custody:catalogCustodySchema.optional()});
const catalogInventorySchema=z.strictObject({sources:z.array(skillCatalogSourceSchema).max(512),items:z.array(catalogItemSchema).max(20000)});
/** Validate provider inventory before any identity, cache revision, paging or reference decision. */
export function validateCatalogInventory(value:unknown):CatalogInventory{
 const parsed=catalogInventorySchema.safeParse(value);
 if(!parsed.success)fail('INVALID_SKILL_CATALOG','Skill catalog inventory evidence is invalid.');
 // Strict validation proves the shape; return the original object because custody hashes bind exact producer key order.
 return value as CatalogInventory;
}


type ResolvedInventory=CatalogInventory&{revision:string};
export class SkillCatalogRepository {
 private readonly secret=randomBytes(32);
 private readonly inventoryTtlMs:number;
 private readonly inventoryCacheSize:number;
 private readonly inventories=new Map<string,{at:number;promise:Promise<CatalogInventory>}>();
 constructor(private readonly providers:readonly SkillCatalogCapabilityProvider[],readonly scope:SkillCatalogScope=personalScope,options:{inventoryTtlMs?:number;inventoryCacheSize?:number}={}){this.inventoryTtlMs=options.inventoryTtlMs??2000;this.inventoryCacheSize=options.inventoryCacheSize??8;}
 private async readProvider(provider:SkillCatalogCapabilityProvider,index:number,query:SkillCatalogQuery):Promise<CatalogInventory>{
  const revision=provider.cacheRevision?.(query);
  const read=async()=>validateCatalogInventory(await provider.read(query));
  if(typeof revision!=='string'||!(this.inventoryTtlMs>0&&this.inventoryCacheSize>0))return read();
  const key=catalogHash({provider:index,scope:this.scope,query:query.query,threadId:query.threadId,projectId:query.projectId,limit:query.limit??50,revision}),now=Date.now();
  let cached=this.inventories.get(key);
  if(!cached||now-cached.at>=this.inventoryTtlMs){
   cached={at:now,promise:read()};this.inventories.delete(key);this.inventories.set(key,cached);
   while(this.inventories.size>this.inventoryCacheSize)this.inventories.delete(this.inventories.keys().next().value!);
  }
  try{
   const inventory=await cached.promise;
   if(inventory.sources.length>512||inventory.items.length>20000)fail('RESOURCE_LIMIT','The catalog exceeds its inventory limit.');
   if(provider.cacheRevision?.(query)!==revision)fail('SKILL_CATALOG_CHANGED','The catalog changed. Start again from its first page.');
   // Page consumers cannot mutate the retained provider snapshot.
   return structuredClone(inventory);
  }catch(error){if(this.inventories.get(key)===cached)this.inventories.delete(key);throw error;}
 }
 private async inventory(query:SkillCatalogQuery):Promise<ResolvedInventory>{
  const all:CatalogInventory={sources:[],items:[]};
  for(const [index,provider]of this.providers.entries()){if(JSON.stringify(provider.scope)!==JSON.stringify(this.scope))continue;const value=await this.readProvider(provider,index,query);all.sources.push(...value.sources);all.items.push(...value.items);}
  if(all.sources.length>512||all.items.length>20000)fail('RESOURCE_LIMIT','The catalog exceeds its inventory limit.');
  if(new Set(all.sources.map(s=>s.id)).size!==all.sources.length||new Set(all.items.map(i=>i.entry.id)).size!==all.items.length)fail('INVALID_SKILL_CATALOG','Catalog identities must be unique.');
  all.sources.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);all.items.sort((a,b)=>a.entry.id<b.entry.id?-1:a.entry.id>b.entry.id?1:0);
  const revision=catalogHash({sources:all.sources,entries:all.items.map(i=>i.entry)});return{...all,revision};
 }
 async list(input:SkillCatalogQuery={}):Promise<SkillCatalogPage>{
  const query=skillCatalogQuerySchema.parse(input),{cursor}=query,limit=query.limit??50,context=catalogHash({scope:this.scope,query:query.query,threadId:query.threadId,projectId:query.projectId,limit});let offset=0,expected:string|undefined;
  if(cursor){
   const parts=cursor.split('.');if(parts.length!==2)fail('INVALID_CURSOR','Choose a current catalog page.');
   const mac=createHmac('sha256',this.secret).update(parts[0]).digest('base64url'),actual=Buffer.from(parts[1]),wanted=Buffer.from(mac);
   if(actual.length!==wanted.length||!timingSafeEqual(actual,wanted))fail('INVALID_CURSOR','Choose a current catalog page.');
   try{const value=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));if(value.context!==context||!Number.isSafeInteger(value.offset)||value.offset<1||typeof value.revision!=='string')throw Error();offset=value.offset;expected=value.revision;}catch{fail('INVALID_CURSOR','Choose a current catalog page.');}
  }
  // A signed cursor binds the current inventory; retained data alone cannot
  // prove that a source is still available or its custody is unchanged.
  const inventory=await this.inventory(query);
  if(expected&&expected!==inventory.revision)fail('SKILL_CATALOG_CHANGED','The catalog changed. Start again from its first page.');
  const terms=(query.query??'').toLowerCase().trim().split(/\s+/).filter(Boolean);
  const entries=inventory.items.map(i=>i.entry);
  const sourceLabels=new Map(inventory.sources.map(s=>[s.id,s.label]));
  const matching=terms.length?entries.filter(entry=>{
   const searchText=`${entry.name} ${entry.description} ${sourceLabels.get(entry.sourceId)??''}`.toLowerCase();
   return terms.every(term=>searchText.includes(term));
  }):entries;
  if(offset>matching.length)fail('INVALID_CURSOR','Choose a current catalog page.');
  const skills:SkillCatalogEntry[]=[];let bytes=0;
  for(const entry of matching.slice(offset,offset+limit)){const size=Buffer.byteLength(JSON.stringify(entry));if(bytes+size>192*1024)break;skills.push(entry);bytes+=size;}
  const next=offset+skills.length;let nextCursor:string|null=null;
  if(next<matching.length){if(!skills.length)fail('RESOURCE_LIMIT','A catalog entry exceeds the response limit.');const payload=Buffer.from(JSON.stringify({context,offset:next,revision:inventory.revision})).toString('base64url');nextCursor=payload+'.'+createHmac('sha256',this.secret).update(payload).digest('base64url');}
  return skillCatalogPageSchema.parse({scope:this.scope,sources:inventory.sources,skills,inventoryRevision:inventory.revision,nextCursor});
 }
 /** Freshness/custody inspection only. SKSEND must independently admit and materialize on Send. */
 async checkReference(input:SkillReference,context:SkillCatalogQuery={}):Promise<CatalogCustody>{
  const ref=skillReferenceSchema.parse(input);if(JSON.stringify(ref.scope)!==JSON.stringify(this.scope))fail('CAPABILITY_DENIED','This catalog scope is unavailable.');
  const inventory=await this.inventory(skillCatalogQuerySchema.parse(context)),item=inventory.items.find(i=>i.entry.id===ref.skillId&&i.entry.sourceId===ref.sourceId);
  if(!item?.entry.ref||!item.custody||JSON.stringify(skillReferenceSchema.parse(item.entry.ref))!==JSON.stringify(ref))fail('SKILL_CATALOG_CHANGED','This skill changed or is unavailable. Select it again.');
  return structuredClone(item!.custody!);
 }
}
