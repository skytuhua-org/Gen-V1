import {afterEach,expect,it} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/storage/store.ts';
import {hermesSettings} from '../packages/runtime-hermes/settings.ts';
import {__setCapabilityFlagForTests} from '../packages/core/capability-flags.ts';
import {PLANNING_CHILD_SYSTEM_PROMPT,SIDE_SYSTEM_PROMPT} from '../packages/runtime-pi/tool-definitions.ts';
import type {StartRun} from '../packages/contracts/index.ts';
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function fixture(){const path=await mkdtemp(join(tmpdir(),'hermes-settings-')),store=new Store(path);cleanup.push(async()=>{store.close();await rm(path,{recursive:true,force:true,maxRetries:5});});return store;}
it('uses original cadence config and original skill schemas while retaining only host-owned capabilities',async()=>{
 const store=await fixture();store.internal('fixture',null,()=>{store.put('skill','disabled',null,{name:'disabled',enabled:false,state:'active',protected:false});store.put('skill','protected',null,{name:'protected',enabled:true,state:'active',protected:true});});
 const settings=await hermesSettings(store);expect(settings.config).toMatchObject({skills:{creation_nudge_interval:10,write_approval:false,disabled:['disabled']}});expect(settings.skillPolicy).toMatchObject({enabled:true,allowWrites:true,disabledNames:['disabled'],protectedNames:['protected']});
 const names=settings.hostTools!.map(tool=>tool.name);expect(names).toContain('task_finish');expect(names).toContain('agent_progress');expect(names).toContain('harness_session_search');expect(names).not.toContain('session_search');expect(names).not.toContain('skill_manage');expect(names).not.toContain('bash');
});
it.each([
 ['planning_child',PLANNING_CHILD_SYSTEM_PROMPT,['agent_progress','task_finish','repository_files','repository_search','repository_read','repository_status','repository_diff','repository_log','text_import','knowledge_publish'],4136,625],
 ['side',SIDE_SYSTEM_PROMPT,['task_finish'],368,542],
] as const)('propagates the %s profile through Hermes settings',async(toolProfile,systemPrompt,names,toolBytes,promptBytes)=>{
 const store=await fixture(),input={threadId:'profiled',runId:'run',epoch:1,modelId:'openai/test',inputId:'input',prompt:'hello',resources:[],sessionPath:null,toolProfile} as StartRun;
 const settings=await hermesSettings(store,input),measure=(tools:NonNullable<typeof settings.hostTools>)=>tools.reduce((total,tool)=>total+Buffer.byteLength(tool.description)+Buffer.byteLength(JSON.stringify(tool.parameters)),0);
 expect(settings.systemPrompt).toBe(systemPrompt);
 expect(settings.skillPolicy).toMatchObject({enabled:toolProfile!=='side',allowWrites:false});
 expect(settings.config).toMatchObject({skills:{creation_nudge_interval:0}});
 expect(settings.hostTools!.map(tool=>tool.name)).toEqual(names);
 expect(measure(settings.hostTools!)).toBe(toolBytes);
 expect(Buffer.byteLength(settings.systemPrompt!)).toBe(promptBytes);
});
it('disables source automatic learning and writes in Plan without removing skill reading',async()=>{
 const store=await fixture();store.internal('fixture',null,()=>store.put('thread','plan','plan',{id:'plan',mode:'plan'}));
 const settings=await hermesSettings(store,{threadId:'plan'} as StartRun);expect(settings.config).toMatchObject({skills:{creation_nudge_interval:0}});expect(settings.skillPolicy).toMatchObject({enabled:true,allowWrites:false});
});
it('fails closed for contradictory durable archive custody before prompt-module selection',async()=>{
 const store=await fixture(),input={threadId:'main',runId:'run',epoch:1,modelId:'model',inputId:'input',prompt:'hello',resources:[],sessionPath:null} as StartRun;
 store.internal('fixture',null,()=>{
  store.put('thread','main','main',{id:'main',kind:'main',status:'working',runId:'run',epoch:1,modelId:'model',projectName:null});
  store.put('archivedThread','main','foreign-thread',true);
 });
 await expect(hermesSettings(store,input,{promptModules:true})).rejects.toMatchObject({code:'EXECUTION_CONTEXT_STORE_INVALID'});
});

it('narrows the full-lane tool surface to the grants present when the flag is enabled',async()=>{
 const store=await fixture();
 const base={threadId:'main',runId:'run',epoch:1,modelId:'model',inputId:'input',prompt:'hello',resources:[],sessionPath:null} as StartRun;
 store.internal('fixture',null,()=>{
  store.put('thread','main','main',{id:'main',kind:'main',status:'working',runId:'run',epoch:1,modelId:'model'});
 });
 __setCapabilityFlagForTests('tools.grantAwareSurfaceV1',true);
 try{
  const narrowed=await hermesSettings(store,base);
  const names=narrowed.hostTools!.map(tool=>tool.name);
  expect(names).not.toContain('repository_read');
  expect(names).not.toContain('database_inspect');
  expect(names).not.toContain('pdf_prepare');
  expect(names).toContain('task_memory');
  expect(names).toContain('plan_update');
  expect(names).toContain('task_finish');
  const granted=await hermesSettings(store,{...base,resources:[{id:'resource',threadId:'main',kind:'project',path:'/tmp/project',label:'project',writable:false,createdAt:'now'}]} as StartRun);
  const grantedNames=granted.hostTools!.map(tool=>tool.name);
  expect(grantedNames).toContain('repository_read');
  expect(grantedNames).not.toContain('database_inspect');
 }finally{__setCapabilityFlagForTests('tools.grantAwareSurfaceV1',undefined);}
 const unfiltered=await hermesSettings(store,base);
 expect(unfiltered.hostTools!.map(tool=>tool.name)).toContain('repository_read');
});
