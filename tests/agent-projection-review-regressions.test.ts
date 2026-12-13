import {afterEach,expect,it,vi} from 'vitest';
import {serviceTestFixture} from './fixtures/server-test-app.ts';
import {AgentProjection} from '../packages/agent-projection';
import type {RuntimeCallbacks} from '../packages/contracts';

const cleanups:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const clean of cleanups.splice(0).reverse())await clean();});
function setup(){
 let callbacks:RuntimeCallbacks|undefined;
 const runtime={configure:(value:RuntimeCallbacks)=>{callbacks=value;},models:async()=>[],start:async()=>{},followUp:async()=>{},cancel:async()=>{},compact:async()=>{},history:async()=>[],dispose:async()=>{}};
 const {store,service}=serviceTestFixture('agent-review-regression-',{runtime,removeRoot:true,removeRootRetries:5,guardRoot:true,cleanup:cleanups}),ctx={threadId:'parent',runId:'owned-run',epoch:1},stamp='2026-11-06T00:00:00.000Z';
 store.internal('fixture','parent',()=>store.put('thread','parent','parent',{...ctx,id:'parent',title:'Parent',kind:'main',projectName:null,status:'working',createdAt:stamp,updatedAt:stamp,modelId:'test/model',sessionPath:null}));
 callbacks!.onEvent({...ctx,type:'activity',messageId:'activity-before',content:'Previous activity'});callbacks!.onEvent({...ctx,type:'assistant.message',messageId:'history-long',content:'a'.repeat(10000)});
 const projection=new AgentProjection(store);cleanups.push(async()=>{projection.dispose();});
 return{projection,service,store,ctx,callbacks:callbacks!};
}
it('observes real executor progress in both current activity and visible transcript invalidation',()=>{
 const x=setup(),first=x.projection.inventory({});expect(first.items[0].currentAction).toBe('Previous activity');
 const context=Reflect.apply(Reflect.get(x.service,'context'),x.service,['parent',undefined,undefined,x.ctx]) as {progress(message:string,progress:{completed:number;total:number}):void};
 context.progress('Current executor progress',{completed:1,total:2});
 expect(x.projection.inventory({}).items[0].currentAction).toBe('Current executor progress');const updates=x.projection.updates({after:first.sequence,scopeKey:first.scopeKey,visibleAgentIds:['thread:parent']});
 expect(updates.upserts.map(item=>item.agentId)).toContain('thread:parent');expect(updates.transcripts).toEqual(expect.arrayContaining([expect.objectContaining({agentId:'thread:parent'})]));
});
it('continues an unchanged long historical message while another message streams',()=>{
 const x=setup(),first=x.projection.history({agentId:'thread:parent'}).messages.find(message=>message.id==='history-long')!;
 x.callbacks.onEvent({...x.ctx,type:'assistant.delta',messageId:'unrelated-stream',delta:'new streamed output'});
 const second=x.projection.content({agentId:'thread:parent',cursor:first.nextContentCursor!});expect(second.content).toBe('a'.repeat(4096));expect(second.contentOffset).toBe(4096);
});
it('rejects a continuation when its exact message is replaced with different content of the same length',()=>{
 const x=setup(),first=x.projection.history({agentId:'thread:parent'}).messages.find(message=>message.id==='history-long')!;
 x.callbacks.onEvent({...x.ctx,type:'assistant.message',messageId:'history-long',content:'b'.repeat(10000)});
 expect(()=>x.projection.content({agentId:'thread:parent',cursor:first.nextContentCursor!})).toThrow(/resync/i);
});

it('does not scan all roots to project a newly created conversation',async()=>{
 const x=setup(),first=x.projection.inventory({});
 const original=x.store.db.prepare.bind(x.store.db);
 let rootScans=0;
 const prepare=vi.spyOn(x.store.db,'prepare').mockImplementation(sql=>{
  if(sql.startsWith("SELECT id FROM entities WHERE kind='thread'"))rootScans++;
  return original(sql);
 });
 try{
  const created=await x.service.command({id:'projection-create',type:'thread.create',payload:{title:'New conversation'}});
  expect(x.projection.inventory({}).items.map(item=>item.agentId)).toEqual(first.items.map(item=>item.agentId));
  expect(rootScans).toBe(0);
  expect(created.result).toMatchObject({title:'New conversation'});
 }finally{prepare.mockRestore();}
});

it('caches hot projection SQL statements across incremental updates, history, and content reads',()=>{
 const x=setup();
 const prepare=vi.spyOn(x.store.db,'prepare');
 try{
  x.callbacks.onEvent({...x.ctx,type:'activity',messageId:'activity-cached',content:'Cached statement activity'});
  expect(x.projection.inventory({}).items[0].currentAction).toBe('Cached statement activity');
  const page=x.projection.history({agentId:'thread:parent'});
  const longMsg=page.messages.find(m=>m.id==='history-long')!;
  const slice=x.projection.content({agentId:'thread:parent',cursor:longMsg.nextContentCursor!});
  expect(slice.contentOffset).toBe(4096);
  expect(prepare).not.toHaveBeenCalled();
 }finally{prepare.mockRestore();}
});

it('evicts cached per-thread actions and empty groups when a thread is removed',()=>{
 const x=setup();
 expect(x.projection.inventory({}).items.map(i=>i.agentId)).toEqual(['thread:parent']);
 const actions=Reflect.get(x.projection,'actions') as Map<string,string|null>;
 const groups=Reflect.get(x.projection,'groups') as Map<string,unknown[]>;
 expect(actions.has('parent')).toBe(true);
 expect(groups.has('parent')).toBe(true);

 x.store.internal('thread.delete','parent',()=>x.store.remove('thread','parent'));
 expect(x.projection.inventory({}).items).toEqual([]);
 expect(actions.has('parent')).toBe(false);
 expect(groups.has('parent')).toBe(false);
});

it('preserves previous projection items, actions, and sequence when a recovery rebuild fails',()=>{
 const x=setup();
 const before=x.projection.inventory({});
 const actionsBefore=new Map(Reflect.get(x.projection,'actions') as Map<string,string|null>);
 expect(before.items).toHaveLength(1);
 expect(actionsBefore.get('parent')).toBe('Previous activity');

 // Inject a corrupt thread row directly, then trigger a workspace.recovered rebuild.
 x.store.db.prepare("INSERT INTO entities(kind,id,thread_id,body) VALUES('thread','corrupt','corrupt','{not-json')").run();
 x.store.internal('workspace.recovered',null,()=>{});

 // Rebuild failed: previous items, actions, and sequence must remain intact until fixed.
 expect((Reflect.get(x.projection,'items') as Map<string,unknown>).size).toBe(1);
 expect((Reflect.get(x.projection,'actions') as Map<string,string|null>).get('parent')).toBe('Previous activity');
 expect(Reflect.get(x.projection,'sequence')).toBe(before.sequence);
 expect(Reflect.get(x.projection,'rebuildRequired')).toBe(true);

 // Repair the corrupt row: next read recovers cleanly.
 x.store.db.prepare("DELETE FROM entities WHERE kind='thread' AND id='corrupt'").run();
 const after=x.projection.inventory({});
 expect(after.items).toHaveLength(1);
 expect(after.items[0].currentAction).toBe('Previous activity');
 expect(after.sequence).toBe(x.store.sequence);
 expect(Reflect.get(x.projection,'rebuildRequired')).toBe(false);
});
