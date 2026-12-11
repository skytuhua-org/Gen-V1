import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/storage/store.ts';
import type {ResourceGrant,RuntimeAdapter,RuntimeCallbacks,StartRun,Thread} from '../packages/contracts/index.ts';
import type {BackgroundWorkRecord} from '../packages/core/background-work.ts';
import {createHermesIdleExecutor,IDLE_REVIEW_TOOL_LIST} from '../apps/server/hermes-idle-executor.ts';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});

async function fixture() {
 const directory=await mkdtemp(join(tmpdir(),'hermes-idle-executor-')),store=new Store(directory);
 cleanup.push(async()=>{store.close();await rm(directory,{recursive:true,force:true,maxRetries:5});});
 const thread:Thread={id:'parent-thread',title:'Parent',projectName:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'ready',epoch:3,runId:'parent-run',modelId:'openai/model',sessionPath:'C:/parent/session.json',accountId:null,thinkingLevel:null};
 store.internal('fixture.thread',thread.id,()=>store.put('thread',thread.id,thread.id,thread));
 const messages=[{role:'user',content:'remember this'}];
 const runtime={
  nativeHistoryDigest:vi.fn(async()=>({sha256:'a'.repeat(64),messages})),
  fork:vi.fn(),
 } as never;
 return {store,thread,messages,runtime};
}

function work(thread:Thread):BackgroundWorkRecord {
 return {workId:'work-1',owner:{threadId:thread.id,runId:null,epoch:0,accountBinding:null,projectId:null,workspaceId:null},kind:'REVIEW',parentThreadId:thread.id,invalidated:false} as BackgroundWorkRecord;
}

it('runs production idle review through the exact source-cut fork and confirms teardown',async()=>{
 const f=await fixture();
 let callbacks!:RuntimeCallbacks,confirmed=false;const starts:StartRun[]=[];
 const child:RuntimeAdapter={
  configure(value){callbacks=value;},
  models:async()=>[],
  start:async input=>{starts.push(input);callbacks.onEvent({...input,type:'model.observation',observation:{version:1,requestId:'request-1',owner:{threadId:input.threadId,runId:input.runId,epoch:input.epoch,sequence:1,inputIds:[input.inputId],phase:'background'},binding:{providerId:'openai',modelId:input.modelId,accountId:null},timings:{queued:1,acquired:2,runtimeReady:3,requestSent:4,firstProviderDelta:5,firstPublicDelta:6,settled:7,teardownConfirmed:8},usage:{inputTokens:10,outputTokens:2,cacheReadTokens:null,cacheWriteTokens:null,cost:null},usageConvention:'provider-reported',measurementSource:'test',outcome:'completed'}});callbacks.onEvent({...input,type:'assistant.message',content:'advisory text'});callbacks.onEvent({...input,type:'settled'});},
  followUp:async()=>{},cancel:async()=>{},compact:async()=>{},history:async()=>[],dispose:async()=>{},
 };
 const fork={forkId:'fork-test',deadlineMs:Date.now()+1000,runtime:child,get teardownConfirmed(){return confirmed;},cancel:vi.fn(async()=>{}),dispose:vi.fn(async()=>{confirmed=true;})};
 const admission=vi.fn(()=>({status:'ADMITTED' as const,forkId:fork.forkId,fork}));
 const grant:ResourceGrant={id:'grant-1',threadId:f.thread.id,kind:'project',path:'C:/project',label:'Project',writable:true,createdAt:new Date().toISOString()};
 f.store.internal('fixture.grant',f.thread.id,()=>f.store.put('resource',grant.id,f.thread.id,grant));
 const executeTool=vi.fn(async()=>({status:'OK'}));
 const executor=createHermesIdleExecutor({store:f.store,runtime:f.runtime,executeTool,service:()=>({backgroundWork:{admitReviewFork:admission}})});
 const backgroundWork=work(f.thread),signal=new AbortController().signal;
 const result=await executor(backgroundWork,signal);
 expect(result).toMatchObject({outcome:'SUCCEEDED',teardownConfirmed:true,advisory:{kind:'idle-review',forkId:'fork-test',parentThreadId:f.thread.id,sourceCutDigest:'a'.repeat(64),content:'advisory text',historical:false,modelEvidence:{budget:{maxCalls:2,maxTokens:16000},requestCount:1,inputTokens:10,outputTokens:2,totalTokens:12,requests:[{sequence:1,outcome:'completed',usage:{inputTokens:10,outputTokens:2},timings:{requestSent:4,teardownConfirmed:8}}]}}});
 expect(admission).toHaveBeenCalledWith({sourceCutDigest:'a'.repeat(64),sourceCut:{sessionPath:f.thread.sessionPath,messages:f.messages},toolList:IDLE_REVIEW_TOOL_LIST,auxiliaryBudget:{maxCalls:2,maxTokens:16000},parentThreadId:f.thread.id});
 expect(starts).toHaveLength(1);
 expect(starts[0]).toMatchObject({threadId:'fork-test',sessionPath:f.thread.sessionPath,modelId:f.thread.modelId,resources:[{...grant,writable:false}]});
 expect(starts[0]!.prompt).toContain('immutable migrated conversation source cut');
 const call={name:'repository_files',args:{resourceId:grant.id}};
 await expect(callbacks.onTool(call,{threadId:'fork-test',runId:'run',epoch:1})).resolves.toEqual({status:'OK'});
 expect(executeTool).toHaveBeenCalledWith(call,backgroundWork,expect.any(AbortSignal));
 expect((executeTool.mock.calls[0] as unknown[])[2]).not.toBe(signal);
 expect(fork.dispose).toHaveBeenCalledOnce();
});

it('preserves a native answer that completes while foreground cancellation is tearing down',async()=>{
 const f=await fixture();
 let callbacks!:RuntimeCallbacks;
 const child:RuntimeAdapter={
  configure(value){callbacks=value;},
  models:async()=>[],
  start:async input=>{controller.abort();callbacks.onEvent({...input,type:'assistant.message',content:'late advisory'});callbacks.onEvent({...input,type:'settled'});},
  followUp:async()=>{},cancel:async()=>{},compact:async()=>{},history:async()=>[],dispose:async()=>{},
 };
 let confirmed=false;const fork={forkId:'fork-test',deadlineMs:Date.now()+1000,runtime:child,get teardownConfirmed(){return confirmed;},cancel:vi.fn(async()=>{}),dispose:vi.fn(async()=>{confirmed=true;})};
 const admission=vi.fn(()=>({status:'ADMITTED' as const,forkId:fork.forkId,fork}));
 const executor=createHermesIdleExecutor({store:f.store,runtime:f.runtime,service:()=>({backgroundWork:{admitReviewFork:admission}})});
 const controller=new AbortController();
 const result=await executor(work(f.thread),controller.signal);
 expect(result).toMatchObject({outcome:'SUCCEEDED',teardownConfirmed:true,advisory:{content:'late advisory'}});
 expect(fork.cancel).toHaveBeenCalledOnce();
 expect(fork.dispose).toHaveBeenCalledOnce();
});


it('does not preserve an interrupted native reply as a completed advisory',async()=>{
 const f=await fixture();
 let callbacks!:RuntimeCallbacks;
 const child:RuntimeAdapter={
  configure(value){callbacks=value;},
  models:async()=>[],
  start:async input=>{controller.abort();callbacks.onEvent({...input,type:'assistant.message',content:'interrupted partial'});callbacks.onEvent({...input,type:'settled',aborted:true});},
  followUp:async()=>{},cancel:async()=>{},compact:async()=>{},history:async()=>[],dispose:async()=>{},
 };
 let confirmed=false;const fork={forkId:'fork-test',deadlineMs:Date.now()+1000,runtime:child,get teardownConfirmed(){return confirmed;},cancel:vi.fn(async()=>{}),dispose:vi.fn(async()=>{confirmed=true;})};
 const admission=vi.fn(()=>({status:'ADMITTED' as const,forkId:fork.forkId,fork}));
 const executor=createHermesIdleExecutor({store:f.store,runtime:f.runtime,service:()=>({backgroundWork:{admitReviewFork:admission}})});
 const controller=new AbortController();
 const result=await executor(work(f.thread),controller.signal);
 expect(result).toMatchObject({outcome:'CANCELLED',teardownConfirmed:true,advisory:null});
});

it('accepts exactly the 4 MiB accumulated output byte bound',async()=>{
 const f=await fixture();
 let callbacks!:RuntimeCallbacks;
 const child:RuntimeAdapter={
  configure(value){callbacks=value;},
  models:async()=>[],
  start:async input=>{callbacks.onEvent({...input,type:'assistant.message',content:'é'.repeat(2*1024*1024)});callbacks.onEvent({...input,type:'settled'});},
  followUp:async()=>{},cancel:async()=>{},compact:async()=>{},history:async()=>[],dispose:async()=>{},
 };
 let confirmed=false;const fork={forkId:'fork-test',deadlineMs:Date.now()+1000,runtime:child,get teardownConfirmed(){return confirmed;},cancel:vi.fn(async()=>{}),dispose:vi.fn(async()=>{confirmed=true;})};
 const executor=createHermesIdleExecutor({store:f.store,runtime:f.runtime,service:()=>({backgroundWork:{admitReviewFork:()=>({status:'ADMITTED',forkId:fork.forkId,fork})}})});
 const result=await executor(work(f.thread),new AbortController().signal);
 expect(result.outcome).toBe('SUCCEEDED');
 expect(Buffer.byteLength((result.advisory as {content:string}).content)).toBe(4*1024*1024);
});

it('fails honestly when accumulated output exceeds the 4 MiB byte bound',async()=>{
 const f=await fixture();
 let callbacks!:RuntimeCallbacks;
 const child:RuntimeAdapter={
  configure(value){callbacks=value;},
  models:async()=>[],
  start:async input=>{callbacks.onEvent({...input,type:'assistant.message',content:'x'.repeat(4*1024*1024)});callbacks.onEvent({...input,type:'assistant.message',content:'x'});callbacks.onEvent({...input,type:'settled'});},
  followUp:async()=>{},cancel:async()=>{},compact:async()=>{},history:async()=>[],dispose:async()=>{},
 };
 let confirmed=false;const fork={forkId:'fork-test',deadlineMs:Date.now()+1000,runtime:child,get teardownConfirmed(){return confirmed;},cancel:vi.fn(async()=>{}),dispose:vi.fn(async()=>{confirmed=true;})};
 const executor=createHermesIdleExecutor({store:f.store,runtime:f.runtime,service:()=>({backgroundWork:{admitReviewFork:()=>({status:'ADMITTED',forkId:fork.forkId,fork})}})});
 await expect(executor(work(f.thread),new AbortController().signal)).resolves.toMatchObject({outcome:'FAILED',teardownConfirmed:true,advisory:null,error:'The idle review output exceeds its bound.'});
 expect(fork.dispose).toHaveBeenCalledOnce();
});

it('fails honestly without allocating a fork when exact parent source custody is unavailable',async()=>{
 const f=await fixture();
 (f.runtime as {nativeHistoryDigest:ReturnType<typeof vi.fn>}).nativeHistoryDigest.mockResolvedValueOnce(null);
 const admission=vi.fn();
 const executor=createHermesIdleExecutor({store:f.store,runtime:f.runtime,service:()=>({backgroundWork:{admitReviewFork:admission}})});
 await expect(executor(work(f.thread),new AbortController().signal)).resolves.toMatchObject({outcome:'FAILED',teardownConfirmed:true,advisory:null,error:expect.stringContaining('source cut')});
 expect(admission).not.toHaveBeenCalled();
});


it('uses an inspection context for settled parents and catches snapshot rejection before allocating a fork',async()=>{
 const f=await fixture();
 f.store.internal('fixture.settled',f.thread.id,()=>f.store.put('thread',f.thread.id,f.thread.id,{...f.thread,runId:null}));
 const digest=vi.fn(async()=>{throw new Error('source busy');});
 const runtime={nativeHistoryDigest:digest,fork:vi.fn()} as never;
 const admission=vi.fn();
 const executor=createHermesIdleExecutor({store:f.store,runtime,service:()=>({backgroundWork:{admitReviewFork:admission}})});
 await expect(executor(work(f.thread),new AbortController().signal)).resolves.toMatchObject({outcome:'FAILED',teardownConfirmed:true,advisory:null,error:expect.stringContaining('source busy')});
 expect(digest).toHaveBeenCalledWith({threadId:f.thread.id,runId:'idle-inspection-work-1',epoch:f.thread.epoch},f.thread.sessionPath,null);
 expect(admission).not.toHaveBeenCalled();
});

it('validates parent owner and resource evidence before allocating a review fork',async()=>{
 const malformedParent=await fixture();
 malformedParent.store.internal('fixture.bad-parent',malformedParent.thread.id,()=>malformedParent.store.put('thread',malformedParent.thread.id,malformedParent.thread.id,{...malformedParent.thread,modelId:42}));
 const admission=vi.fn();
 const first=createHermesIdleExecutor({store:malformedParent.store,runtime:malformedParent.runtime,service:()=>({backgroundWork:{admitReviewFork:admission}})});
 await expect(first(work(malformedParent.thread),new AbortController().signal)).resolves.toMatchObject({outcome:'FAILED',teardownConfirmed:true,advisory:null,error:expect.stringContaining('Durable idle-review evidence is invalid')});
 expect(admission).not.toHaveBeenCalled();

 const malformedGrant=await fixture(),grant:ResourceGrant={id:'grant-bad',threadId:malformedGrant.thread.id,kind:'project',path:'C:/project',label:'Project',writable:true,createdAt:new Date().toISOString()};
 malformedGrant.store.internal('fixture.bad-grant',malformedGrant.thread.id,()=>malformedGrant.store.put('resource',grant.id,malformedGrant.thread.id,{...grant,writable:'corrupt'}));
 const secondAdmission=vi.fn();
 const second=createHermesIdleExecutor({store:malformedGrant.store,runtime:malformedGrant.runtime,service:()=>({backgroundWork:{admitReviewFork:secondAdmission}})});
 await expect(second(work(malformedGrant.thread),new AbortController().signal)).resolves.toMatchObject({outcome:'FAILED',teardownConfirmed:true,advisory:null,error:expect.stringContaining('Durable idle-review evidence is invalid')});
 expect(secondAdmission).not.toHaveBeenCalled();
});

it('fails closed before fork allocation when resource evidence exceeds the complete-set bound',async()=>{
 const f=await fixture();
 const grant=(index:number):ResourceGrant=>({id:`overflow-${String(index).padStart(3,'0')}`,threadId:f.thread.id,kind:'file',path:`C:/project/${index}.ts`,label:`Grant ${index}`,writable:true,createdAt:new Date().toISOString()});
 f.store.internal('fixture.overflow',f.thread.id,()=>{for(let index=0;index<257;index++)f.store.put('resource',grant(index).id,f.thread.id,grant(index));});
 const admission=vi.fn();
 const executor=createHermesIdleExecutor({store:f.store,runtime:f.runtime,service:()=>({backgroundWork:{admitReviewFork:admission}})});
 await expect(executor(work(f.thread),new AbortController().signal)).resolves.toMatchObject({outcome:'FAILED',teardownConfirmed:true,advisory:null,error:expect.stringContaining('Durable idle-review evidence is invalid')});
 expect(admission).not.toHaveBeenCalled();
 expect((f.runtime as {nativeHistoryDigest:ReturnType<typeof vi.fn>}).nativeHistoryDigest).not.toHaveBeenCalled();
});

it('never reports confirmed teardown when fork disposal rejects',async()=>{
 const f=await fixture();
 let callbacks!:RuntimeCallbacks;
 const child:RuntimeAdapter={
  configure(value){callbacks=value;},
  models:async()=>[],
  start:async input=>{callbacks.onEvent({...input,type:'assistant.message',content:'completed before disposal'});callbacks.onEvent({...input,type:'settled'});},
  followUp:async()=>{},cancel:async()=>{},compact:async()=>{},history:async()=>[],dispose:async()=>{},
 };
 const fork={forkId:'fork-test',deadlineMs:Date.now()+1000,runtime:child,teardownConfirmed:true,cancel:vi.fn(async()=>{}),dispose:vi.fn(async()=>{throw Error('synthetic dispose failure');})};
 const executor=createHermesIdleExecutor({store:f.store,runtime:f.runtime,service:()=>({backgroundWork:{admitReviewFork:()=>({status:'ADMITTED',forkId:fork.forkId,fork})}})});
 await expect(executor(work(f.thread),new AbortController().signal)).resolves.toMatchObject({outcome:'FAILED',teardownConfirmed:false,advisory:null,error:'synthetic dispose failure'});
 expect(fork.dispose).toHaveBeenCalledOnce();
});

it('retains unconfirmed custody when the admitted fork has no runtime and disposal fails',async()=>{
 const f=await fixture();
 const fork={forkId:'missing-child',deadlineMs:Date.now()+1000,teardownConfirmed:false,cancel:vi.fn(async()=>{}),dispose:vi.fn(async()=>{throw Error('synthetic dispose failure');})};
 const executor=createHermesIdleExecutor({store:f.store,runtime:f.runtime,service:()=>({backgroundWork:{admitReviewFork:()=>({status:'ADMITTED',forkId:fork.forkId,fork})}})});
 await expect(executor(work(f.thread),new AbortController().signal)).resolves.toMatchObject({outcome:'FAILED',teardownConfirmed:false,error:expect.stringContaining('teardown remains unconfirmed')});
 expect(fork.dispose).toHaveBeenCalledOnce();
});
