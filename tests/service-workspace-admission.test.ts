import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Service,type ServiceOptions} from '../packages/core/service.ts';
import {AgentWorkCoordinator} from '../packages/core/agent-work.ts';
import {Store} from '../packages/storage/store.ts';
import type {RunContext,RuntimeAdapter,StartRun,Thread} from '../packages/contracts/index.ts';

const cleanups:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanups.splice(0))await close();});
function fixture(options:(store:Store)=>ServiceOptions=()=>({})){
 const directory=mkdtempSync(join(tmpdir(),'workspace-admission-')),store=new Store(directory),starts:StartRun[]=[];
 const runtime:RuntimeAdapter={configure(){},models:async()=>[{id:'test/model',provider:'test',name:'Test'}],start:vi.fn(async input=>{starts.push(input);}),followUp:vi.fn(async()=>{}),cancel:vi.fn(async()=>{}),compact:async()=>{},history:async()=>[],dispose:async()=>{}};
 const service=new Service(store,runtime,options(store));let closed=false;const close=async()=>{if(closed)return;closed=true;try{await service.dispose();}finally{store.close();rmSync(directory,{recursive:true,force:true});}};cleanups.push(close);
 const send=(type:string,payload:Record<string,unknown>={},threadId?:string)=>service.command({id:crypto.randomUUID(),type,payload,threadId});
 const create=async(payload:Record<string,unknown>={})=>(await send('thread.create',payload)).result as Thread;
 const message=(threadId:string,content='Assigned work')=>send('message.send',{content,modelId:'test/model'},threadId);
 return{store,runtime,service,starts,send,create,message,close};
}

function reader(cancel:RuntimeAdapter['cancel'],dispose:RuntimeAdapter['dispose']=async()=>{}){
 const starts:StartRun[]=[],runtime:RuntimeAdapter={configure(){},models:async()=>[],start:async input=>{starts.push(input);},followUp:async()=>{},cancel,compact:async()=>{},history:async()=>[],dispose};
 return{starts,runtime};
}
const delegatedTask={id:'reader',name:'Reader',task:'Inspect the saved evidence',prompt:'Read only and report evidence.',requirements:[{id:'read',label:'Read evidence'}]};

it.each(['run.stop','Stop All'])('%s drains the abort-started delegated cancellation and disposal before acknowledging',async mode=>{
 let releaseCancel!:()=>void,releaseDispose!:()=>void;const cancelGate=new Promise<void>(done=>{releaseCancel=done;}),disposeGate=new Promise<void>(done=>{releaseDispose=done;}),cancel=vi.fn(async(_ctx:RunContext)=>{await cancelGate;}),dispose=vi.fn(async()=>{await disposeGate;}),child=reader(cancel,dispose);
 const f=fixture(()=>({planningRuntimeFactory:()=>child.runtime})),thread=await f.create();await f.message(thread.id);
 const delegated=f.service.tool({name:'task_delegate',args:{commandId:'delegate-stop-'+mode.replace(/\W/g,'-'),tasks:[delegatedTask]}},f.starts[0]);await vi.waitFor(()=>expect(child.starts).toHaveLength(1));
 let acknowledged=false;const stopping=(mode==='run.stop'?f.send('run.stop',{},thread.id):f.service.stopAll()).then(value=>{acknowledged=true;return value;});
 try{
  await vi.waitFor(()=>expect(cancel).toHaveBeenCalledOnce());// Negative causal settlement: the cancellation is suspended on the test-controlled gate and the acknowledgement continuation is in-process microtask work, so draining past a macrotask boundary is the exact settle point.
  await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));expect(acknowledged).toBe(false);expect(f.store.get<Thread>('thread',thread.id)).toMatchObject({status:'stopped',runId:null});
  await expect(f.send('run.resume',{},thread.id)).rejects.toMatchObject({code:'RUN_BUSY'});
  releaseCancel();await vi.waitFor(()=>expect(dispose).toHaveBeenCalledOnce());expect(acknowledged).toBe(false);
  releaseDispose();await stopping;await delegated;expect(cancel).toHaveBeenCalledWith({threadId:child.starts[0].threadId,runId:child.starts[0].runId,epoch:child.starts[0].epoch});
  await f.send('run.resume',{},thread.id);expect(f.starts).toHaveLength(2);
 }finally{releaseCancel();releaseDispose();await Promise.allSettled([stopping,delegated]);}
});

it.each(['run.stop','Stop All'])('%s reports a delegated cancellation failure only after the parent cancellation drains',async mode=>{
 let releaseParent!:()=>void;const parentGate=new Promise<void>(done=>{releaseParent=done;}),cancel=vi.fn(async()=>{throw Error('Reader cancellation was not confirmed.');}),child=reader(cancel),f=fixture(()=>({planningRuntimeFactory:()=>child.runtime})),thread=await f.create();
 await f.message(thread.id);vi.mocked(f.runtime.cancel).mockImplementation(()=>parentGate);
 const delegated=f.service.tool({name:'task_delegate',args:{commandId:'delegate-failed-stop-'+mode.replace(/\W/g,'-'),tasks:[delegatedTask]}},f.starts[0]);await vi.waitFor(()=>expect(child.starts).toHaveLength(1));
 let acknowledged=false;const stopping=(mode==='run.stop'?f.send('run.stop',{},thread.id):f.service.stopAll()).then(value=>{acknowledged=true;return{value};},error=>{acknowledged=true;return{error};});
 try{
  await vi.waitFor(()=>expect(cancel).toHaveBeenCalledOnce());await vi.waitFor(()=>expect(f.runtime.cancel).toHaveBeenCalledOnce());// Negative causal settlement: both cancellations are suspended on test-controlled gates and the acknowledgement continuation is in-process microtask work, so draining past a macrotask boundary is the exact settle point.
  await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));expect(acknowledged).toBe(false);
  releaseParent();const result=await stopping;
  if(mode==='run.stop')expect(result).toMatchObject({error:expect.objectContaining({message:expect.stringContaining('Reader cancellation was not confirmed')})});
  else expect(result).toMatchObject({value:{stopped:1,errors:[expect.stringContaining('Reader cancellation was not confirmed')]}});
  await delegated;await expect(f.send('run.resume',{},thread.id)).rejects.toMatchObject({code:'RUN_BUSY'});await expect(f.close()).rejects.toThrow('Could not close every workspace runtime');
 }finally{releaseParent();await Promise.allSettled([stopping,delegated]);await f.close().catch(()=>{});}
});

it('reserves three main admissions before asynchronous workspace preparation and captures granted resources once',async()=>{
 let release!:()=>void;const gate=new Promise<void>(done=>{release=done;}),prepare=vi.fn();
 const f=fixture(store=>({prepareWorkspace:async thread=>{prepare(thread.id);await gate;store.internal('fixture.grant',thread.id,()=>store.put('resource','grant-'+thread.id,thread.id,{id:'grant-'+thread.id,threadId:thread.id,kind:'project',path:store.dataDir,label:'Owned project',writable:true,createdAt:'now'}));}}));
 const threads=await Promise.all(Array.from({length:4},()=>f.create()));
 try{
  await Promise.all(threads.slice(0,3).map(thread=>f.message(thread.id)));expect(prepare).toHaveBeenCalledTimes(3);expect(f.starts).toEqual([]);
  await expect(f.message(threads[3].id,'Keep this draft')).rejects.toMatchObject({code:'RUN_BUSY'});expect(f.store.all('outbox',threads[3].id)).toEqual([]);
  await f.message(threads[0].id,'A second assignment while preparing');release();
  await vi.waitFor(()=>expect(f.starts).toHaveLength(3));expect(prepare).toHaveBeenCalledTimes(3);
  const first=f.starts.find(input=>input.threadId===threads[0].id)!;expect(first.resources).toHaveLength(1);expect(first.prompt).toContain('A second assignment while preparing');expect(f.runtime.followUp).not.toHaveBeenCalled();
 }finally{release();}
});

it('keeps accepted input saved and reports workspace preparation failure without starting a model',async()=>{
 const f=fixture(()=>({prepareWorkspace:async()=>{throw Error('Workspace cannot be prepared');}})),thread=await f.create();await f.message(thread.id);
 await vi.waitFor(()=>expect(f.store.get<Thread>('thread',thread.id)).toMatchObject({status:'interrupted',error:'Workspace cannot be prepared'}));
 expect(f.store.all('outbox',thread.id)).toEqual([expect.objectContaining({status:'persisted',content:'Assigned work'})]);expect(f.runtime.start).not.toHaveBeenCalled();
});

it.each(['models','history'] as const)('rechecks resume admission after asynchronous %s preparation',async phase=>{
 const f=fixture(),target=await f.create();await f.message(target.id);await f.send('run.stop',{},target.id);
 let release!:()=>void,enter!:()=>void;
 const gate=new Promise<void>(done=>{release=done;}),entered=new Promise<void>(done=>{enter=done;});
 if(phase==='models')vi.spyOn(f.runtime,'models').mockImplementationOnce(async()=>{enter();await gate;return[{id:'test/model',provider:'test',name:'Test'}];});
 else{
  f.store.internal('fixture.session',target.id,()=>f.store.put('thread',target.id,target.id,{...f.store.get<Thread>('thread',target.id)!,sessionPath:join(f.store.dataDir,'session.jsonl')}));
  vi.spyOn(f.runtime,'history').mockImplementationOnce(async()=>{enter();await gate;return[];});
 }
 const resuming=f.send('run.resume',{},target.id).then(value=>({value}),error=>({error}));
 try{
  await entered;const active:Thread[]=[];
  for(let i=0;i<3;i++){const thread=await f.create();active.push(thread);await f.message(thread.id);}
  expect(f.store.all<Thread>('thread').filter(thread=>thread.runId)).toHaveLength(3);
  release();expect(await resuming).toMatchObject({error:{code:'RUN_BUSY'}});
  expect(f.store.get<Thread>('thread',target.id)?.status).toBe('stopped');
  expect(f.starts).toHaveLength(4);
  await f.send('run.stop',{},active[0].id);await f.send('run.resume',{},target.id);
  expect(f.starts).toHaveLength(5);expect(f.starts.at(-1)?.threadId).toBe(target.id);
 }finally{release();await resuming;}
});

it('does not start a workspace-prepared run after Stop revokes its epoch',async()=>{
 let release!:()=>void;const gate=new Promise<void>(done=>{release=done;}),f=fixture(()=>({prepareWorkspace:()=>gate})),thread=await f.create();
 try{await f.message(thread.id);await f.send('run.stop',{},thread.id);release();await f.service.deliverOutbox(thread.id);expect(f.runtime.start).not.toHaveBeenCalled();expect(f.store.get<Thread>('thread',thread.id)?.status).toBe('stopped');}finally{release();}
});

it('binds new threads only to registered local project identities',async()=>{
 const f=fixture();f.store.internal('fixture.projects',null,()=>{for(const [id,kind]of [['local','local'],['company','company']])f.store.put('workspaceProject',id,null,{id,name:'Registered '+id,authority:{kind}});});
 expect(await f.create({projectId:'local',projectName:'Forged label'})).toMatchObject({projectId:'local',projectName:'Registered local',kind:'main'});
 for(const projectId of ['company','missing'])await expect(f.create({projectId})).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
});

it('routes only named managed integration tools and rejects results after the task loses ownership',async()=>{
 let release!:()=>void;const gate=new Promise<void>(done=>{release=done;}),hook=vi.fn(async()=>{await gate;return{answer:'Scoped result'};}),f=fixture(()=>({additionalTool:hook})),thread=await f.create();
 try{
  await f.message(thread.id);const ctx=f.starts[0],pending=f.service.tool({name:'integration_call',args:{id:'graphify'}},ctx);
  expect(hook).toHaveBeenCalledOnce();await f.send('run.stop',{},thread.id);release();await expect(pending).rejects.toMatchObject({code:'CANCELLED_RUN'});
  expect(hook).toHaveBeenCalledWith({name:'integration_call',args:{id:'graphify'}},expect.objectContaining({threadId:thread.id,runId:ctx.runId,epoch:ctx.epoch}),expect.objectContaining({authenticatedApprovals:false,prepareOperation:expect.any(Function)}));
 }finally{release();}
});

it('Stop All waits for actual native cancellation and keeps the host available',async()=>{
 const f=fixture(),first=await f.create(),second=await f.create();await f.message(first.id);await f.message(second.id);
 let release!:()=>void;const gate=new Promise<void>(done=>{release=done;});vi.mocked(f.runtime.cancel).mockImplementation(()=>gate);
 let finished=false;const stopping=f.service.stopAll().then(result=>{finished=true;return result;});
 try{
  await vi.waitFor(()=>expect(f.runtime.cancel).toHaveBeenCalledTimes(2));expect(finished).toBe(false);
  expect(f.store.get<Thread>('thread',first.id)?.status).toBe('stopped');release();expect(await stopping).toEqual({stopped:2});
  const third=await f.create();await f.message(third.id);expect(f.starts).toHaveLength(3);
 }finally{release();await stopping;}
});
it('replaying Stop waits for the same native teardown instead of acknowledging it early',async()=>{
 const f=fixture(),thread=await f.create();await f.message(thread.id);let release!:()=>void;const gate=new Promise<void>(done=>{release=done;});vi.mocked(f.runtime.cancel).mockImplementation(()=>gate);
 const command={id:'stop-replay',type:'run.stop',threadId:thread.id,payload:{}};let replayed=false;
 let second!:ReturnType<Service['command']>;
 const unsubscribe=f.store.subscribe(event=>{
  if(event.type==='run.stop'){
   unsubscribe();
   second=f.service.command(command).then(result=>{replayed=true;return result;});
  }
 });
 const first=f.service.command(command);
 try{
  await vi.waitFor(()=>expect(f.runtime.cancel).toHaveBeenCalledOnce());
  expect(second).toBeDefined();expect(replayed).toBe(false);
  release();expect(await second).toEqual(await first);
 }finally{unsubscribe();release();await Promise.allSettled([first,second]);}
});
it('coalesces a failed Stop retry for the exact run and leaves the replacement running',async()=>{
 const f=fixture(),thread=await f.create();
 await f.message(thread.id);
 const {threadId,runId,epoch}=f.starts[0],ctx={threadId,runId,epoch};
 const command={id:'failed-stop-replay',type:'run.stop',threadId,payload:{}};
 const failure=Error('Synthetic teardown remains unconfirmed');
 const cancel=vi.mocked(f.runtime.cancel);
 cancel.mockRejectedValueOnce(failure);
 await expect(f.service.command(command)).rejects.toBe(failure);
 const receipt=f.store.receipt(command);
 expect(receipt).toMatchObject({result:{stopped:true,nativeOwner:ctx}});
 await expect(f.send('run.resume',{},threadId)).rejects.toMatchObject({code:'RUN_BUSY'});
 const retryFailure=Error('Synthetic retry could not confirm teardown');
 cancel.mockRejectedValueOnce(retryFailure);
 const rejected={status:'rejected',reason:retryFailure};
 expect(await Promise.allSettled([f.service.command(command),f.service.command(command)])).toEqual([rejected,rejected]);
 expect(cancel.mock.calls).toEqual([[ctx],[ctx]]);
 await expect(f.send('run.resume',{},threadId)).rejects.toMatchObject({code:'RUN_BUSY'});
 let confirm!:()=>void;
 const gate=new Promise<void>(resolve=>{confirm=resolve;});
 cancel.mockImplementationOnce(()=>gate);
 const completed=vi.fn();
 const replay=f.service.command(command).then(result=>{completed();return result;});
 const newStop=f.send('run.stop',{},threadId).then(result=>{completed();return result;});
 const join=Promise.all([replay,newStop]);
 void join.catch(()=>{});
 try{
  await vi.waitFor(()=>expect(cancel).toHaveBeenCalledTimes(3));
  expect(cancel.mock.calls).toEqual([[ctx],[ctx],[ctx]]);
  expect(completed).not.toHaveBeenCalled();
  await expect(f.send('run.resume',{},threadId)).rejects.toMatchObject({code:'RUN_BUSY'});
  confirm();
  const [replayed,second]=await join;
  expect(replayed).toEqual(receipt);
  expect(second.result).toEqual(receipt?.result);
  await f.send('run.resume',{},threadId);
  const replacement=f.starts[1];
  expect(replacement.epoch).toBeGreaterThan(epoch);
  await expect(f.service.command(command)).resolves.toEqual(receipt);
  expect(f.service.thread(threadId)).toMatchObject({runId:replacement.runId,epoch:replacement.epoch,status:'working'});
  expect(cancel).toHaveBeenCalledTimes(3);
 }finally{confirm();await Promise.allSettled([replay,newStop]);}
});
it('coalesces a fresh Stop ID published by a synchronous receipt subscriber',async()=>{
 const f=fixture(),thread=await f.create();
 await f.message(thread.id);
 const {threadId,runId,epoch}=f.starts[0],ctx={threadId,runId,epoch};
 const command={id:'first-reentrant-stop',type:'run.stop',threadId,payload:{}};
 const secondCommand={...command,id:'second-reentrant-stop'};
 let reject!: (error:Error)=>void;
 const gate=new Promise<void>((_resolve,fail)=>{reject=fail;});
 const cancel=vi.mocked(f.runtime.cancel);
 cancel.mockImplementationOnce(()=>gate);
 let second!:ReturnType<Service['command']>;
 const completed=vi.fn();
 const unsubscribe=f.store.subscribe(event=>{
  if(event.type!=='run.stop')return;
  unsubscribe();
  second=f.service.command(secondCommand).then(result=>{completed();return result;});
  void second.catch(()=>{});
 });
 const first=f.service.command(command).then(result=>{completed();return result;});
 void first.catch(()=>{});
 const failure=Error('Synthetic unconfirmed native exit');
 try{
  await new Promise<void>(resolve=>setImmediate(resolve));
  expect(f.store.receipt(command)?.result).toEqual({stopped:true,nativeOwner:ctx});
  expect(f.store.receipt(secondCommand)?.result).toEqual({stopped:true,nativeOwner:ctx});
  expect(f.service.thread(threadId)).toMatchObject({epoch:epoch+1,runId:null,status:'stopped'});
  expect(cancel.mock.calls).toEqual([[ctx]]);
  expect(completed).not.toHaveBeenCalled();
  reject(failure);
  const rejected={status:'rejected',reason:failure};
  expect(await Promise.allSettled([first,second])).toEqual([rejected,rejected]);
  await expect(f.send('run.stop',{},threadId)).resolves.toMatchObject({result:{nativeOwner:ctx}});
  expect(cancel.mock.calls).toEqual([[ctx],[ctx]]);
  expect(f.service.thread(threadId).epoch).toBe(epoch+1);
 }finally{unsubscribe();reject(failure);await Promise.allSettled([first,second]);}
});
it('waits for child revocation before returning a native Stop failure',async()=>{
 const f=fixture(),thread=await f.create();
 await f.message(thread.id);
 const failure=Error('Synthetic native Stop failure');
 vi.mocked(f.runtime.cancel).mockRejectedValueOnce(failure);
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const revoke=vi.spyOn(AgentWorkCoordinator.prototype,'revokeForParent').mockImplementationOnce(()=>gate);
 const rejected=vi.fn();
 const stop=f.send('run.stop',{},thread.id).catch(rejected);
 try{
  await new Promise<void>(resolve=>setImmediate(resolve));
  expect(revoke).toHaveBeenCalledWith(thread.id);
  expect(rejected).not.toHaveBeenCalled();
  release();
  await stop;
  expect(rejected).toHaveBeenCalledWith(failure);
 }finally{release();await stop;revoke.mockRestore();}
});
it('replaying a failed Stop retains its unconfirmed teardown outcome',async()=>{
 const f=fixture(),thread=await f.create();await f.message(thread.id);vi.mocked(f.runtime.cancel).mockRejectedValue(Error('Native cancellation was not confirmed.'));const command={id:'failed-stop-replay',type:'run.stop',threadId:thread.id,payload:{}};
 await expect(f.service.command(command)).rejects.toThrow(/not confirmed/);await expect(f.service.command(command)).rejects.toThrow(/not confirmed/);
 await expect(f.message(thread.id)).rejects.toMatchObject({code:'RUN_BUSY'});
});
