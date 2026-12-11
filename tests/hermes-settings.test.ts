import {afterEach,expect,it} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/storage/store.ts';
import {hermesSettings} from '../packages/runtime-hermes/settings.ts';
import {__setCapabilityFlagForTests} from '../packages/core/capability-flags.ts';
import type {StartRun} from '../packages/contracts/index.ts';
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function fixture(){const path=await mkdtemp(join(tmpdir(),'hermes-settings-')),store=new Store(path);cleanup.push(async()=>{store.close();await rm(path,{recursive:true,force:true,maxRetries:5});});return store;}
it('uses original cadence config and original skill schemas while retaining only host-owned capabilities',async()=>{
 const store=await fixture();store.internal('fixture',null,()=>{store.put('skill','disabled',null,{name:'disabled',enabled:false,state:'active',protected:false});store.put('skill','protected',null,{name:'protected',enabled:true,state:'active',protected:true});});
 const settings=await hermesSettings(store);expect(settings.config).toMatchObject({skills:{creation_nudge_interval:10,write_approval:false,disabled:['disabled']}});expect(settings.skillPolicy).toMatchObject({enabled:true,allowWrites:true,disabledNames:['disabled'],protectedNames:['protected']});
 const names=settings.hostTools!.map(tool=>tool.name);expect(names).toContain('task_finish');expect(names).toContain('harness_session_search');expect(names).not.toContain('session_search');expect(names).not.toContain('skill_manage');expect(names).not.toContain('bash');
});
it('disables source automatic learning and writes in Plan without removing skill reading',async()=>{
 const store=await fixture();store.internal('fixture',null,()=>store.put('thread','plan','plan',{id:'plan',mode:'plan'}));
 const settings=await hermesSettings(store,{threadId:'plan'} as StartRun);expect(settings.config).toMatchObject({skills:{creation_nudge_interval:0}});expect(settings.skillPolicy).toMatchObject({enabled:true,allowWrites:false});
});
it('refuses typed-child metadata for a stale run owner',async()=>{
 const store=await fixture();store.internal('fixture',null,()=>{
  store.put('thread','child','child',{id:'child',kind:'delegate',jobId:'work',runId:'current',epoch:2});
  store.put('agentWork','work','parent',{role:'PLAN_READ',childOwner:{threadId:'child',runId:'current',epoch:2},expectedOutputSchema:{type:'object'}});
 });
 await expect(hermesSettings(store,{threadId:'child',runId:'old',epoch:1} as StartRun)).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
});
it('fails closed for contradictory durable archive custody before prompt-module selection',async()=>{
 const store=await fixture(),input={threadId:'main',runId:'run',epoch:1,modelId:'model',inputId:'input',prompt:'hello',resources:[],sessionPath:null} as StartRun;
 store.internal('fixture',null,()=>{
  store.put('thread','main','main',{id:'main',kind:'main',status:'working',runId:'run',epoch:1,modelId:'model',projectName:null});
  store.put('archivedThread','main','foreign-thread',true);
 });
 await expect(hermesSettings(store,input,{promptModules:true})).rejects.toMatchObject({code:'EXECUTION_CONTEXT_STORE_INVALID'});
});

it('rebases schema references without changing literal objects with a $ref key',async()=>{
 const store=await fixture(),ctx={threadId:'child',runId:'current',epoch:2};
 const literal={$ref:'#/literal'};
 const declared={
  type:'object',
  properties:{label:{const:literal},choice:{enum:[literal]},default:{$ref:'#/$defs/text'}},
  $defs:{text:{type:'string',examples:[literal],default:literal},standalone:{$id:'https://example.invalid/standalone',allOf:[{$ref:'#/$defs/leaf'}],$defs:{leaf:{type:'string'}}}},
  anyOf:[{$ref:'#/$defs/text'},{type:'object'}],
 };
 store.internal('fixture',null,()=>{
  store.put('thread','child','child',{id:'child',kind:'delegate',jobId:'work',runId:ctx.runId,epoch:ctx.epoch});
  store.put('agentWork','work','parent',{role:'PLAN_READ',childOwner:ctx,expectedOutputSchema:declared});
 });
 const settings=await hermesSettings(store,ctx as StartRun);
 expect(settings.hostTools!.find(tool=>tool.name==='agent_result')?.parameters).toMatchObject({
  properties:{output:{allOf:[{
   ...declared,
   properties:{...declared.properties,default:{$ref:'#/properties/output/allOf/0/$defs/text'}},
   anyOf:[{$ref:'#/properties/output/allOf/0/$defs/text'},{type:'object'}],
  },expect.any(Object)]}},
 });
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
