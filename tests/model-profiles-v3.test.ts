import {afterEach, expect, it} from 'vitest';
import {mkdtempSync, realpathSync, rmSync, lstatSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, sep} from 'node:path';
import {Store} from '../packages/storage/store.ts';
import {Service} from '../packages/core/service.ts';
import type {RuntimeAdapter, Thread} from '../packages/contracts/index.ts';
import type {AgentWorkChild, AgentWorkSend} from '../packages/core/agent-work.ts';
import {__setCapabilityFlagForTests} from '../packages/core/capability-flags.ts';

const cleanups:(()=>Promise<void>)[]=[];
afterEach(async()=>{
 __setCapabilityFlagForTests('agents.workV1',undefined);
 __setCapabilityFlagForTests('models.newTaskProfilesV1',undefined);
 for(const close of cleanups.splice(0).reverse())await close();
});

class Child implements AgentWorkChild{
 supportsLiveSteer=false;
 sent:AgentWorkSend[]=[];
 async send(input:AgentWorkSend){this.sent.push(input);return{inputId:input.inputId,owner:input.owner,receiptId:'fake:'+input.inputId,entered:true as const};}
 async cancel(){}
 async dispose(){}
}

function fixture(preferences:Record<string,unknown>|null){
 const base=realpathSync(tmpdir()),directory=mkdtempSync(join(base,'model-profiles-')),store=new Store(directory);
 const child=new Child(),modelCalls:(string|null|undefined)[]=[];
 const runtime:RuntimeAdapter={
  configure(){},
  models:async input=>{modelCalls.push(input?.accountId);return[{id:'openai/profile-model',provider:'openai',name:'Profile model',thinkingLevels:['low']}] as never;},
  async start(){},async followUp(){},async cancel(){},async compact(){},async history(){return[];},async dispose(){},
 };
 __setCapabilityFlagForTests('agents.workV1',true as never);
 __setCapabilityFlagForTests('models.newTaskProfilesV1',true as never);
 const service=new Service(store,runtime,{agentWorkRuntimeFactory:()=>child});
 const parent:Thread={id:'parent',title:'Parent',projectName:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'working',epoch:1,runId:'run',modelId:'openai/parent-model',sessionPath:null,accountId:'parent-account'};
 store.internal('fixture',parent.id,()=>{
  store.put('thread',parent.id,parent.id,parent);
  store.put('settings','global',null,{theme:'dark',modelId:null,...(preferences?{preferences}:{})});
 });
 cleanups.push(async()=>{await service.dispose();store.close();if(realpathSync(directory)!==resolve(directory)||!directory.startsWith(base+sep)||lstatSync(directory).isSymbolicLink())throw Error('unsafe cleanup');rmSync(directory,{recursive:true,force:true});});
 return{store,service,child,modelCalls,parent};
}

const schema={type:'object',required:['outcome','summary','evidenceRefs','requirementIds'],properties:{outcome:{enum:['COMPLETED','INCOMPLETE','BLOCKED']},summary:{type:'string'},evidenceRefs:{type:'array'},requirementIds:{type:'array'}}};
const admission=(over:Record<string,unknown>={})=>({commandId:'admit-1',workId:'work-1',role:'PLAN_READ',childThreadId:'child-1',prompt:'Read and report.',expectedOutputSchema:schema,grantSubset:[],budget:{tokens:100,ms:5000},...over});

it('routes a new explicit child through the operator-approved static profile without rebinding its parent',async()=>{
 const f=fixture({taskModelProfiles:{PLAN_READ:{providerId:'openai',accountId:'profile-account',modelId:'openai/profile-model',thinkingLevel:'low'}}});
 const work=await f.service.agentWork.admit({threadId:'parent',runId:'run',epoch:1},admission(),new AbortController().signal);
 expect(f.modelCalls).toEqual(['profile-account']);
 expect(f.store.get<Thread>('thread',work.childOwner.threadId)).toMatchObject({modelId:'openai/profile-model',accountId:'profile-account',thinkingLevel:'low'});
 expect(f.store.get<Thread>('thread','parent')).toMatchObject({modelId:'openai/parent-model',accountId:'parent-account'});
 expect(f.child.sent[0]?.owner.threadId).toBe(work.childOwner.threadId);
});

it('blocks child creation when the enabled static mapping lacks the requested role or catalog availability',async()=>{
 const f=fixture({taskModelProfiles:{QA:{providerId:'openai',accountId:null,modelId:'openai/profile-model'}}});
 await expect(f.service.agentWork.admit({threadId:'parent',runId:'run',epoch:1},admission(),new AbortController().signal)).rejects.toMatchObject({code:'MODEL_PROFILE_UNKNOWN'});
 expect(f.store.all('agentWork')).toHaveLength(0);
 expect(f.store.get<Thread>('thread','child-1')).toBeNull();

 const unavailable=fixture({taskModelProfiles:{PLAN_READ:{providerId:'openai',accountId:null,modelId:'openai/missing-model'}}});
 await expect(unavailable.service.agentWork.admit({threadId:'parent',runId:'run',epoch:1},admission({commandId:'admit-2',workId:'work-2',childThreadId:'child-2'}),new AbortController().signal)).rejects.toMatchObject({code:'MODEL_PROFILE_UNAVAILABLE'});
 expect(unavailable.store.get<Thread>('thread','child-2')).toBeNull();
});

it('keeps an exact admission replay recoverable after the operator mapping changes',async()=>{
 const f=fixture({taskModelProfiles:{PLAN_READ:{providerId:'openai',accountId:'profile-account',modelId:'openai/profile-model'}}});
 const spec=admission();
 const work=await f.service.agentWork.admit({threadId:'parent',runId:'run',epoch:1},spec,new AbortController().signal);
 f.store.internal('operator.mapping.change','parent',()=>f.store.put('settings','global',null,{theme:'dark',modelId:null,preferences:{taskModelProfiles:{}}}));
 const replay=await f.service.agentWork.admit({threadId:'parent',runId:'run',epoch:1},spec,new AbortController().signal);
 expect(replay.workId).toBe(work.workId);
 expect(f.store.get<Thread>('thread',work.childOwner.threadId)).toMatchObject({modelId:'openai/profile-model',accountId:'profile-account'});
 expect(f.store.all('agentWork')).toHaveLength(1);
});

it('blocks child creation when the profile reasoning level is not advertised by the selected model',async()=>{
 const f=fixture({taskModelProfiles:{PLAN_READ:{providerId:'openai',accountId:'profile-account',modelId:'openai/profile-model',thinkingLevel:'xhigh'}}});
 await expect(f.service.agentWork.admit({threadId:'parent',runId:'run',epoch:1},admission(),new AbortController().signal)).rejects.toMatchObject({code:'MODEL_PROFILE_UNAVAILABLE'});
 expect(f.store.all('agentWork')).toHaveLength(0);
 expect(f.store.get<Thread>('thread','child-1')).toBeNull();
});
