import {afterEach, expect, it} from 'vitest';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../packages/storage/store.ts';
import {BackgroundWorkCoordinator} from '../packages/core/background-work.ts';
import type {Thread} from '../packages/contracts/index.ts';

const cleanups:Array<()=>void|Promise<void>>=[];
afterEach(async()=>{
 let failure:unknown;
 while(cleanups.length){
  try{await cleanups.pop()!();}catch(error){failure??=error;}
 }
 if(failure)throw failure;
});

const command=(type:string,payload:Record<string,unknown>={},threadId?:string)=>({id:randomUUID(),type,payload,...(threadId?{threadId}:{})});
const idle={projectId:'project-1',profileId:'verify',intervalMs:60_000};

function fixture(existing?:Store){
 const root=existing?null:mkdtempSync(join(realpathSync(tmpdir()),'idle-restart-'));
 if(root)cleanups.push(()=>rmSync(root,{recursive:true,force:true,maxRetries:8,retryDelay:150}));
 const store=existing??new Store(join(root!,'state'));
 if(!existing)cleanups.push(()=>store.close());
 let clock=1_700_000_000_000;
 const coordinator=new BackgroundWorkCoordinator({store,now:()=>clock,isEnabled:()=>true,idleExecutor:async()=>({outcome:'SUCCEEDED',teardownConfirmed:true})});
 cleanups.push(()=>coordinator.dispose());
 const thread:Thread={id:'thread-1',title:'Owner',projectName:null,createdAt:new Date(clock).toISOString(),updatedAt:new Date(clock).toISOString(),status:'ready',epoch:0,runId:null,modelId:null,sessionPath:null};
 if(!existing)store.internal('fixture.thread',thread.id,()=>store.put('thread',thread.id,thread.id,thread));
 const owner={threadId:thread.id,runId:null,epoch:0,projectId:null,workspaceId:null,accountBinding:null};
 return{store,coordinator,owner,advance:(ms:number)=>{clock+=ms;}};
}

function admitIdle(f:ReturnType<typeof fixture>){
 f.coordinator.configureIdle(command('background.idle.configure'),{...idle,enabled:true});
 return f.coordinator.admit(command('background.work.admit'),{owner:f.owner,kind:'MAINTENANCE',title:'queued idle verification',idle});
}

async function waitFor(assertion:()=>boolean,timeoutMs=2_000){
 const deadline=performance.now()+timeoutMs;
 while(!assertion()){
  if(performance.now()>deadline)throw new Error('Timed out waiting for condition');
  await new Promise(resolve=>setTimeout(resolve,10));
 }
}

it('keeps never-started queued idle work durable across graceful shutdown recovery',async()=>{
 const first=fixture();
 const work=admitIdle(first);
 expect(work.state).toBe('QUEUED');
 const drain=await first.coordinator.drain(50);
 expect(drain).toMatchObject({cancelled:0,uncertain:0});
 expect(first.store.get('backgroundWork',work.workId)).toMatchObject({state:'QUEUED',outcome:null});
 first.coordinator.dispose();
 const second=fixture(first.store);
 second.coordinator.recover();
 expect(second.store.get('backgroundWork',work.workId)).toMatchObject({state:'QUEUED',outcome:null});
 expect(second.store.get('backgroundWakeup',`${work.workId}:idle`)).toMatchObject({state:'PENDING'});
 expect(await second.coordinator.scheduler.tick()).toHaveLength(1);
 await waitFor(()=>second.store.all<{state:string}>('backgroundOccurrence')[0]?.state==='DELIVERED');
 expect(second.store.get('backgroundWork',work.workId)).toMatchObject({state:'RUNNING',outcome:null});
 expect(second.store.all('backgroundOccurrence')).toMatchObject([{state:'DELIVERED',dispatch:'RECEIPT_CONFIRMED'}]);
});

it('still treats explicit cancellation as cancellation',()=>{
 const f=fixture();
 const work=admitIdle(f);
 const cancelled=f.coordinator.cancel(command('background.work.cancel',{workId:work.workId},f.owner.threadId),work.workId);
 expect(cancelled).toMatchObject({state:'SETTLED',outcome:'CANCELLED'});
 expect(f.store.get('backgroundWakeup',`${work.workId}:idle`)).toMatchObject({state:'CANCELLED'});
});

it('still cancels queued non-idle work during shutdown',async()=>{
 const f=fixture();
 const work=f.coordinator.admit(command('background.work.admit'),{owner:f.owner,kind:'MAINTENANCE',title:'queued foreground-requested maintenance'});
 expect(work.state).toBe('QUEUED');
 const drain=await f.coordinator.drain(50);
 expect(drain.cancelled).toBe(1);
 expect(f.store.get('backgroundWork',work.workId)).toMatchObject({state:'SETTLED',outcome:'CANCELLED'});
});
