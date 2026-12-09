import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/storage/store.ts';
import {AttentionRepository} from '../packages/core/attention.ts';

// #3738 — ordinary inbox operations must not scale durable reads with the
// number of threads, failures or items: one projection pass bulk-loads each
// kind of evidence once, and delivery claims reuse those rows.

const cleanups:(()=>void)[]=[];
afterEach(()=>{for(const close of cleanups.splice(0))close()});

function setup(){
 const base=mkdtempSync(join(tmpdir(),'harness-attention-batch-'));
 const store=new Store(join(base,'state'));
 cleanups.push(()=>{store.close();rmSync(base,{recursive:true,force:true})});
 return{store};
}

function countQueries(store:Store,run:()=>void):number{
 const db=store.db as unknown as {prepare:(...args:unknown[])=>unknown};
 const original=db.prepare.bind(db);
 let count=0;
 db.prepare=(...args:unknown[])=>{count++;return original(...args)};
 try{run();}finally{db.prepare=original;}
 return count;
}

function seedFailures(store:Store,threads:number,failuresPerThread:number){
 store.internal('test.seed',null,()=>{
  for(let t=0;t<threads;t++){
   const threadId='thread-'+t;
   store.put('thread',threadId,threadId,{id:threadId,title:'Task '+t,status:'failed',epoch:failuresPerThread,runId:null,projectId:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
   for(let f=0;f<failuresPerThread;f++){
    const runId='run-'+t+'-'+f;
    store.put('runFailure',runId,threadId,{threadId,runId,epoch:f,projectId:null,occurredAt:new Date().toISOString()});
   }
  }
  return null;
 });
}

it('projection query count stays constant as failure evidence grows',()=>{
 const{store}=setup();
 seedFailures(store,4,2);
 const small=countQueries(store,()=>new AttentionRepository(store).read());
 seedFailures(store,16,8);
 const large=countQueries(store,()=>new AttentionRepository(store).read());
 // Before batching, every thread cost a runFailure query and every failure a
 // runtimeIntent query, so the count grew linearly with the seeded evidence.
 expect(large).toBeLessThanOrEqual(small+2);
 expect(large).toBeLessThan(30);
});

it('delivery claims reuse the projection rows without per-item durable reads',()=>{
 const{store}=setup();
 seedFailures(store,6,3);
 const attention=new AttentionRepository(store);
 attention.read();
 const duringClaim=countQueries(store,()=>{attention.claimDelivery();});
 // One projection pass total: attention items, failures, intents and thread
 // reads are constant regardless of the 18 failure rows seeded above.
 expect(duringClaim).toBeLessThan(30);
});

it('treats malformed runtime-intent evidence as absent rather than fatal',()=>{
 const{store}=setup();
 seedFailures(store,2,1);
 // One corrupt runtimeIntent body anywhere in durable state must never make
 // the inbox unreadable: suppression evidence that cannot be trusted is absent.
 store.db.prepare("INSERT INTO entities (kind,id,thread_id,body) VALUES ('runtimeIntent','run-0-0','thread-0','{not json')").run();
 const attention=new AttentionRepository(store);
 const items=attention.read().items;
 expect(items.filter(item=>item.kind==='thread-failed').length).toBeGreaterThanOrEqual(2);
 expect(()=>attention.claimDelivery()).not.toThrow();
});

it('isolates malformed run-failure rows owned by threads outside the projection',()=>{
 const{store}=setup();
 seedFailures(store,2,1);
 // Pre-batch semantics: a corrupt row whose owning thread is not in this
 // projection was never parsed, so it cannot make ordinary inbox reads fatal.
 store.db.prepare("INSERT INTO entities (kind,id,thread_id,body) VALUES ('runFailure','orphan-row','missing-thread','{not json')").run();
 const attention=new AttentionRepository(store);
 const items=attention.read().items;
 expect(items.filter(item=>item.kind==='thread-failed').length).toBeGreaterThanOrEqual(2);
 expect(()=>attention.claimDelivery()).not.toThrow();
});

it('keeps genuinely invalid run-failure evidence fail-closed',()=>{
 const{store}=setup();
 seedFailures(store,2,1);
 store.db.prepare("INSERT INTO entities (kind,id,thread_id,body) VALUES ('runFailure','broken','thread-0','{not json')").run();
 expect(()=>new AttentionRepository(store).read()).toThrowError(/attention state is invalid/i);
});

it('still publishes genuine failures through the batched path',()=>{
 const{store}=setup();
 seedFailures(store,2,1);
 const items=new AttentionRepository(store).read().items;
 expect(new Set(items.filter(item=>item.kind==='thread-failed').map(item=>item.threadId))).toEqual(new Set(['thread-0','thread-1']));
});
