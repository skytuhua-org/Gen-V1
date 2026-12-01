import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/storage/store.ts';
import type {RuntimeAdapter,RuntimeCallbacks,StartRun,Thread} from '../packages/contracts/index.ts';
import type {BackgroundWorkRecord} from '../packages/core/background-work.ts';
import {createHermesIdleExecutor} from '../apps/server/hermes-idle-executor.ts';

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
  start:async input=>{starts.push(input);callbacks.onEvent({...input,type:'assistant.message',content:'advisory text'});callbacks.onEvent({...input,type:'settled'});},
  followUp:async()=>{},cancel:async()=>{},compact:async()=>{},history:async()=>[],dispose:async()=>{},
 };
 const fork={forkId:'fork-test',deadlineMs:Date.now()+1000,runtime:child,get teardownConfirmed(){return confirmed;},cancel:vi.fn(async()=>{}),dispose:vi.fn(async()=>{confirmed=true;})};
 const admission=vi.fn(()=>({status:'ADMITTED' as const,forkId:fork.forkId,fork}));
 const executor=createHermesIdleExecutor({store:f.store,runtime:f.runtime,service:()=>({backgroundWork:{admitReviewFork:admission}})});
 const result=await executor(work(f.thread),new AbortController().signal);
 expect(result).toMatchObject({outcome:'SUCCEEDED',teardownConfirmed:true,advisory:{kind:'idle-review',forkId:'fork-test',parentThreadId:f.thread.id,sourceCutDigest:'a'.repeat(64),content:'advisory text',historical:false}});
 expect(admission).toHaveBeenCalledWith({sourceCutDigest:'a'.repeat(64),sourceCut:{sessionPath:f.thread.sessionPath,messages:f.messages},toolList:[],auxiliaryBudget:{maxCalls:2,maxTokens:16000},parentThreadId:f.thread.id});
 expect(starts).toHaveLength(1);
 expect(starts[0]).toMatchObject({threadId:'fork-test',sessionPath:f.thread.sessionPath,modelId:f.thread.modelId,resources:[]});
 expect(starts[0]!.prompt).toContain('immutable migrated conversation source cut');
 await expect(callbacks.onTool({name:'repository_files',args:{}},{threadId:'fork-test',runId:'run',epoch:1})).rejects.toMatchObject({code:'HERMES_TOOL_DENIED'});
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
