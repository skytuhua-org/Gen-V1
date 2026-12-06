import {lstat} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {HarnessError} from '../contracts/index.ts';
import type {SkillSummary} from '../contracts/skills.ts';
import type {Store} from '../storage/store.ts';
import {readBoundFile,withPathGuard} from '../core/file-access.ts';
import {readManifest,payloadPath} from '../integrations/manifest.ts';
import {readPluginIndex,verifyPluginPackage} from '../plugins/installation.ts';
import {ProjectTools} from '../workspace/tools.ts';
import {storedWorkspaceBinding,storedWorkspaceCustodyThread,storedWorkspaceProject,storedWorkspaceProjectRoot} from '../workspace/workspace-custody-state.ts';
import {catalogFailure,captureSkillPackage,directoryCatalog,unavailableInventory} from './filesystem.ts';
import {catalogHash,catalogItem,catalogPackageByteLimit,deniedItem,personalScope,unavailable,type CatalogCustody,type CatalogInventory,type CatalogItem,type SkillCatalogCapabilityProvider} from './repository.ts';
import {SkillCatalogRepository} from './repository.ts';

function invalidHarnessSkillState():never{throw new HarnessError('SKILL_CATALOG_STORE_INVALID','Durable harness skill state is invalid.')}
function harnessSkillJson(body:string):unknown{try{return JSON.parse(body);}catch{invalidHarnessSkillState();}}
function harnessSkillRows(store:Store,kind:string):{id:string;threadId:string|null;value:unknown}[]{
 return (store.db.prepare('SELECT id,thread_id AS threadId,body FROM entities WHERE kind=? ORDER BY rowid').all(kind) as {id:string;threadId:string|null;body:string}[]).map(row=>({id:row.id,threadId:row.threadId,value:harnessSkillJson(row.body)}));
}
function harnessSkillRow(store:Store,kind:string,id:string):{threadId:string|null;value:unknown}|null{
 const row=store.db.prepare('SELECT thread_id AS threadId,body FROM entities WHERE kind=? AND id=?').get(kind,id) as {threadId:string|null;body:string}|undefined;
 return row===undefined?null:{threadId:row.threadId,value:harnessSkillJson(row.body)};
}
const harnessSkillIdentity=z.string().min(1).max(200).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/);
const harnessSkillActorSchema=z.looseObject({kind:z.enum(['user','agent','curator']),threadId:harnessSkillIdentity.optional(),runId:harnessSkillIdentity.optional(),evidence:z.array(harnessSkillIdentity).max(8).optional()});
const harnessSkillSummarySchema=z.looseObject({
 name:harnessSkillIdentity,description:z.string(),category:z.string(),revision:z.number().int().positive(),state:z.enum(['active','stale','archived']),enabled:z.boolean(),protected:z.boolean(),
 origin:z.enum(['user','agent']),managed:z.boolean(),author:z.enum(['user','agent','curator']),sourceThreadId:harnessSkillIdentity.optional(),sourceRunId:harnessSkillIdentity.optional(),
 createdAt:z.string().min(1),updatedAt:z.string().min(1),lastUsedAt:z.string().min(1).nullable(),useCount:z.number().int().nonnegative(),patchCount:z.number().int().nonnegative(),migrationError:z.string().optional(),
});
const harnessSkillRecordSchema=harnessSkillSummarySchema.extend({content:z.string(),files:z.record(z.string(),z.string())});
const harnessSkillVersionSchema=z.looseObject({revision:z.number().int().positive(),at:z.string().min(1),actor:harnessSkillActorSchema,action:z.string().min(1).max(200),skill:harnessSkillRecordSchema,sourceAvailability:z.enum(['retained','unavailable']).optional(),document:z.string().optional(),sourceId:z.string().optional()});
function checkedHarnessSkillState<T>(schema:z.ZodType<T>,value:unknown):T{const parsed=schema.safeParse(value);if(!parsed.success)invalidHarnessSkillState();return parsed.data;}
function checkedHarnessSkillSummary(row:{id:string;threadId:string|null;value:unknown}):SkillSummary{
 const summary=checkedHarnessSkillState(harnessSkillSummarySchema,row.value) as SkillSummary;
 if(summary.name!==row.id||row.threadId!==null)invalidHarnessSkillState();
 return summary;
}
function checkedHarnessSkillVersion(row:{threadId:string|null;value:unknown},key:string):{skill:SkillSummary&{content:string;files:Record<string,string>};document?:string}{
 const version=checkedHarnessSkillState(harnessSkillVersionSchema,row.value) as {revision:number;skill:SkillSummary&{content:string;files:Record<string,string>};document?:string},at=key.lastIndexOf('@'),name=key.slice(0,at),revision=Number(key.slice(at+1));
 if(at<1||version.revision!==revision||version.skill.name!==name||row.threadId!==null)invalidHarnessSkillState();
 return version;
}
function checkedHarnessSkillProjection(store:Store,name:string):unknown{
 const row=harnessSkillRow(store,'hermesSkill',name);
 if(row===null)return null;
 if(row.threadId!==null)invalidHarnessSkillState();
 return row.value;
}

export function harnessCatalog(store:Store):SkillCatalogCapabilityProvider{
 return{scope:personalScope,cacheRevision:()=>store.inTransaction?null:String(store.sequence),async read(){
  const source={id:'harness:library',kind:'harness' as const,label:'Harness',availability:{status:'available' as const}},items:CatalogItem[]=[];
  for(const row of harnessSkillRows(store,'skill')){
   const summary=checkedHarnessSkillSummary(row),versionKey=`${summary.name}@${summary.revision}`,versionRow=harnessSkillRow(store,'skillVersion',versionKey);
   if(!versionRow){items.push(deniedItem(source.id,summary.name,'missing'));continue;}
   const saved=checkedHarnessSkillVersion(versionRow,versionKey);
   const document=saved.document??`---\nname: ${JSON.stringify(saved.skill.name)}\ndescription: ${JSON.stringify(saved.skill.description)}\n---\n\n${saved.skill.content}`;
   const files=[{path:'SKILL.md',bytes:Buffer.byteLength(document),digest:catalogHash(document)},...Object.entries(saved.skill.files).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([path,bytes])=>({path,bytes:Buffer.byteLength(bytes),digest:catalogHash(bytes)}))];
   if(files.reduce((total,file)=>total+file.bytes,0)>catalogPackageByteLimit){items.push(deniedItem(source.id,summary.name,'limit'));continue;}
   const custody:CatalogCustody={kind:'harness',record:{name:summary.name,revision:summary.revision},binding:catalogHash({dataDir:store.dataDir,projection:checkedHarnessSkillProjection(store,summary.name)}),files};
   items.push(catalogItem(source.id,summary.name,{name:summary.name,description:summary.description},custody,summary.enabled&&summary.state!=='archived'&&!summary.migrationError?{status:'available'}:unavailable('disabled')));
  }
  return{sources:[source],items};
 }};
}

export function bundledCatalog(root:string):SkillCatalogCapabilityProvider{
 return{scope:personalScope,async read(){
  const sources:CatalogInventory['sources']=[],items:CatalogItem[]=[];
  try{
   const manifestPath=join(root,'third-party','integrations','manifest.json');
   await withPathGuard([{path:manifestPath,leaf:true,readOnly:true}],new AbortController().signal,async()=>{
    const bytes=await readBoundFile(manifestPath,4*1024*1024),manifest=await readManifest(root);
    for(const integration of manifest.integrations){if(!integration.skills.length)continue;
     const id='bundled:'+integration.id;sources.push({id,kind:'bundled',label:integration.name,availability:{status:'available'}});
     for(const skill of integration.skills){
      try{
       const absolute=payloadPath(root,skill.path);if(!skill.path.endsWith('/SKILL.md'))throw Error();
       const folder=dirname(absolute),prefix=skill.path.slice(0,-8),expected=integration.files.filter(file=>file.path.startsWith(prefix));
       const item=await captureSkillPackage(id,skill.path,folder,catalogHash({manifest:catalogHash(bytes),pin:integration.upstream.pin,version:integration.version}));
       if(item.custody&&(expected.length!==item.custody.files.length||item.custody.files.some(file=>!expected.some(saved=>saved.path===prefix+file.path&&saved.bytes===file.bytes&&saved.sha256===file.digest))))items.push(deniedItem(id,skill.path,'changed'));
       else items.push(item);
      }catch(error){items.push(deniedItem(id,skill.path,catalogFailure(error)));}
     }
    }
   });
   return{sources,items};
  }catch(error){return unavailableInventory('bundled:registry','bundled','Bundled',catalogFailure(error));}
 }};
}

export function projectCatalog(store:Store):SkillCatalogCapabilityProvider{
 const projects=new ProjectTools(store);
 return{scope:personalScope,async read(context){
  let projectId=context.projectId;
  if(context.threadId){const thread=storedWorkspaceCustodyThread(store,context.threadId);if(!thread||thread.kind==='delegate'||projectId&&thread.projectId!==projectId)return unavailableInventory('project:connection','project','Project','denied');projectId=thread.projectId;}
  if(!projectId)return unavailableInventory('project:connection','project','Project','disconnected');
  try{
   const before=await projects.binding(projectId,context.threadId),stamp=()=>{
    const project=storedWorkspaceProject(store,projectId!),root=storedWorkspaceProjectRoot(store,projectId!),thread=context.threadId?storedWorkspaceCustodyThread(store,context.threadId):null,binding=before.workspace?storedWorkspaceBinding(store,before.workspace.id):null;
    // Only custody and authority identities fence a reference; unrelated presentation/run state does not.
    return catalogHash({project:project&&{id:project.id,authority:project.authority,rootPath:project.rootPath},root:root&&{path:root.path,identity:root.identity},thread:thread&&{id:thread.id,kind:thread.kind,projectId:thread.projectId,workspaceId:thread.workspaceId},binding:binding&&{id:binding.id,threadId:binding.threadId,projectId:binding.projectId,familyId:binding.familyId,path:binding.path,identity:binding.identity,gitDirectory:binding.gitDirectory,gitDirectoryIdentity:binding.gitDirectoryIdentity,commonDirectory:binding.commonDirectory,commonDirectoryIdentity:binding.commonDirectoryIdentity}});
   };
   const captured=stamp(),result:CatalogInventory={sources:[],items:[]};
   // Fixed skill roots only; never walk the whole project or accept a browser path.
   for(const suffix of ['.agents/skills','.codex/skills','.claude/skills']){
    const adapter=directoryCatalog({id:'project:'+catalogHash({projectId,workspaceId:before.workspace?.id??null,root:suffix}),kind:'project',label:before.project.name,root:join(before.path,...suffix.split('/')),binding:captured});
    const inventory=await adapter.read(context);result.sources.push(...inventory.sources);result.items.push(...inventory.items);
   }
   const after=await projects.binding(projectId,context.threadId);if(before.path!==after.path||captured!==stamp())return unavailableInventory('project:connection','project','Project','changed');return result;
  }catch(error){return unavailableInventory('project:connection','project','Project',catalogFailure(error));}
 }};
}

export function installedAppCatalog(options:{root?:string}):SkillCatalogCapabilityProvider{
 return{scope:personalScope,async read(){
  if(!options.root)return unavailableInventory('app:registry','app','Installed apps','unsupported');
  const root=resolve(options.root),result:CatalogInventory={sources:[{id:'app:registry',kind:'app',label:'Installed apps',availability:{status:'available'}}],items:[]};
  try{
   await lstat(join(root,'active.json'));
   // The existing installation index, never a cache directory, grants package membership.
   const index=await readPluginIndex(root);if(!index.length)return result;
   await withPathGuard([{path:join(root,'active.json'),leaf:true,readOnly:true}],new AbortController().signal,async()=>{
    if(catalogHash(index)!==catalogHash(await readPluginIndex(root)))throw Error();
    for(const record of index){
     const folder=join(root,record.id,record.version);
     await withPathGuard([{path:folder,leaf:false,tree:true,readOnly:true}],new AbortController().signal,async()=>{
      const verified=await verifyPluginPackage(folder,record.digest);if(verified.manifest.id!==record.id||verified.manifest.version!==record.version)throw Error();
      const skills=verified.manifest.skills??[];if(!skills.length)return;
      const id='app:'+record.id;result.sources.push({id,kind:'app',label:verified.manifest.name,availability:{status:'available'}});
      for(const skill of skills){
       const prefix=skill.entry.slice(0,-8),inventory=[...verified.files.keys()].filter(path=>path.startsWith(prefix));
       if(inventory.length!==skill.files.length||inventory.some(path=>!skill.files.includes(path))){result.items.push(deniedItem(id,skill.id,'invalid'));continue;}
       const item=await captureSkillPackage(id,skill.id,join(folder,...prefix.split('/').filter(Boolean)),catalogHash({record,root}));
       if(item.custody?.files.some(file=>catalogHash(verified.files.get(prefix+file.path))!==file.digest))result.items.push(deniedItem(id,skill.id,'changed'));else result.items.push(item);
      }
     });
    }
    if(catalogHash(index)!==catalogHash(await readPluginIndex(root)))throw Error();
   });
   return result;
  }catch(error){return unavailableInventory('app:registry','app','Installed apps',catalogFailure(error));}
 }};
}

export interface PersonalCatalogOptions {personalRoots?:{id:string;label:string;root:string}[];bundleRoot?:string;pluginRoot?:string}
export function createPersonalSkillCatalog(store:Store,options:PersonalCatalogOptions={}):SkillCatalogRepository{
 const roots=options.personalRoots??[{id:'personal:agents',label:'Personal · Agents',root:join(homedir(),'.agents','skills')},{id:'personal:codex',label:'Personal · Codex',root:join(homedir(),'.codex','skills')},{id:'personal:claude',label:'Personal · Claude',root:join(homedir(),'.claude','skills')}];
 const bundleRoot=options.bundleRoot??fileURLToPath(new URL('../../',import.meta.url));
 // The composition owner supplies the actual installation registry; a conventional cache path is not a connection.
 return new SkillCatalogRepository([harnessCatalog(store),bundledCatalog(bundleRoot),...roots.map(root=>directoryCatalog({...root,kind:'personal'})),projectCatalog(store),installedAppCatalog({root:options.pluginRoot})]);
}
