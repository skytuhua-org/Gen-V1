import {sha256Hex as hash} from '../packages/core/hash.ts';
import {describe,expect,it} from 'vitest';
import {WORKER_PROTOCOL_VERSION,type WorkerFrameV1} from '../packages/contracts/plugin-worker.ts';
import {IsolatedWorkerSession,type WorkerExit,type WorkerTransport} from '../packages/plugins/isolated-host.ts';

// #3698 (audit H9/L-PLUG2/L-PLUG6a): cancelling or timing out one operation
// must not end unrelated requests in its worker. A late reply to a retired
// request is exactly-once terminal already and drops; genuinely unknown ids
// still fault the session.

const frame=(over:Partial<WorkerFrameV1>={}):WorkerFrameV1=>({protocolVersion:WORKER_PROTOCOL_VERSION,requestId:1,generation:1,kind:'RESPONSE',payload:{ok:true,value:null},...over});

class FakeTransport implements WorkerTransport{
 sent:WorkerFrameV1[]=[];terminated=false;confirmTerminate=true;operations=['echo'];throwOnSend=false;
 private frameHandler?:((frame:WorkerFrameV1)=>void);private exitHandler?:((exit:WorkerExit)=>void);private exitInfo?:WorkerExit;
 send(frame:WorkerFrameV1){
  if(this.throwOnSend)throw Error('pipe broken');
  this.sent.push(frame);
  if(frame.kind==='HELLO'){const hello=frame.payload as {nonce:string;pluginId:string;packageDigest:string};queueMicrotask(()=>this.emit({protocolVersion:WORKER_PROTOCOL_VERSION,requestId:0,generation:frame.generation,kind:'READY',payload:{nonce:hello.nonce,pluginId:hello.pluginId,version:'1.0.0',packageDigest:hello.packageDigest,operations:this.operations}}));}
 }
 onFrame(handler:(frame:WorkerFrameV1)=>void){this.frameHandler=handler;}
 onExit(handler:(exit:WorkerExit)=>void){this.exitHandler=handler;if(this.exitInfo)handler(this.exitInfo);}
 async terminate(){this.terminated=true;if(this.confirmTerminate)this.exit({code:0,signal:'SIGKILL'});return this.confirmTerminate;}
 emit(frame:WorkerFrameV1){this.frameHandler?.(frame);}
 exit(info:WorkerExit){this.exitInfo=info;this.exitHandler?.(info);}
 requests(){return this.sent.filter(value=>value.kind==='REQUEST');}
 cancels(){return this.sent.filter(value=>value.kind==='CANCEL');}
}

const connect=async(transport:FakeTransport,requestDeadlineMs=10_000)=>{
 const result=await IsolatedWorkerSession.connect(transport,{pluginId:'sample-ext',packageDigest:hash('package'),dataNamespace:'sample-ext',generation:1},200,requestDeadlineMs);
 return result.session;
};
const respond=(transport:FakeTransport,requestId:number,value:unknown=null)=>transport.emit(frame({requestId,kind:'RESPONSE',payload:{ok:true,value}}));

describe('#3698 isolated RPC cancellation isolation',()=>{
 it('a cancelled operation finishing later does not end unrelated requests',async()=>{
  const transport=new FakeTransport(),session=await connect(transport);
  const controller=new AbortController();
  const cancelled=session.request('echo',{a:1},controller.signal);
  const unrelated=session.request('echo',{b:2});
  const [idA,idB]=transport.requests().map(value=>value.requestId);
  controller.abort();
  await expect(cancelled).rejects.toThrowError(expect.objectContaining({code:'CANCELLED'}));
  expect(transport.cancels().map(value=>value.requestId)).toEqual([idA]);
  // The cancellation was best-effort: the worker finishes A anyway and its
  // late reply must drop instead of faulting the session.
  respond(transport,idA!,{late:true});
  expect(session.isOpen).toBe(true);
  respond(transport,idB!,{b:true});
  await expect(unrelated).resolves.toEqual({b:true});
  expect(session.isOpen).toBe(true);
  // A duplicate late reply to the same retired id also drops.
  respond(transport,idA!,{late:true});
  expect(session.isOpen).toBe(true);
  await session.shutdown(50);
 });
 it('an operation exceeding the request deadline rejects, frees its slot and its late reply drops',async()=>{
  const transport=new FakeTransport(),session=await connect(transport,40);
  const expired=session.request('echo',null);
  const id=transport.requests()[0]!.requestId;
  await expect(expired).rejects.toThrowError(expect.objectContaining({code:'REQUEST_DEADLINE'}));
  expect(transport.cancels().map(value=>value.requestId)).toEqual([id]);
  expect(session.isOpen).toBe(true);
  // The slot is free and unrelated work settles after the deadline fired.
  const after=session.request('echo',null);
  respond(transport,transport.requests()[1]!.requestId,{after:true});
  await expect(after).resolves.toEqual({after:true});
  respond(transport,id,{tooLate:true});
  expect(session.isOpen).toBe(true);
  await session.shutdown(50);
 });
 it('abort and deadline retire exactly once: rejection is single and settlement is not revived',async()=>{
  const transport=new FakeTransport(),session=await connect(transport,40);
  const controller=new AbortController();
  const call=session.request('echo',null,controller.signal);
  const id=transport.requests()[0]!.requestId;
  controller.abort();
  await expect(call).rejects.toThrowError(expect.objectContaining({code:'CANCELLED'}));
  // The deadline timer must not fire a second rejection or re-retire.
  await new Promise(resolve=>setTimeout(resolve,90));
  respond(transport,id);
  expect(session.isOpen).toBe(true);
  await session.shutdown(50);
 });
 it('retirement is bounded: a reply evicted past the bound faults as genuinely unknown',async()=>{
  const transport=new FakeTransport(),session=await connect(transport);
  const controllers=Array.from({length:4},()=>new AbortController());
  const calls=controllers.map(controller=>session.request('echo',null,controller.signal));
  const ids=transport.requests().map(value=>value.requestId);
  for(const controller of controllers)controller.abort();
  await Promise.allSettled(calls);
  // Retire 128 more ids one at a time (respecting the 32 in-flight bound) so
  // the first wave is evicted from the bounded memory.
  for(let index=0;index<128;index+=1){
   const controller=new AbortController();
   const call=session.request('echo',null,controller.signal);
   controller.abort();
   await call.catch(()=>{});
  }
  respond(transport,ids[0]!);
  expect(session.isOpen).toBe(false);
 },15_000);
 it('an initial REQUEST send throw propagates and frees the slot completely',async()=>{
  const transport=new FakeTransport(),session=await connect(transport);
  transport.throwOnSend=true;
  await expect(session.request('echo',null)).rejects.toThrowError(expect.objectContaining({message:'pipe broken'}));
  // No dangling in-flight state: the slot is free, no listener or timer left.
  expect(session.activeCalls).toEqual([]);
  transport.throwOnSend=false;
  expect(session.isOpen).toBe(true);
  const after=session.request('echo',{control:true});
  respond(transport,transport.requests()[0]!.requestId,{ok:true});
  await expect(after).resolves.toEqual({ok:true});
  await session.shutdown(50);
 });
 it('a CANCEL send that throws still settles the aborted call locally',async()=>{
  const transport=new FakeTransport(),session=await connect(transport);
  const controller=new AbortController();
  const call=session.request('echo',null,controller.signal);
  transport.throwOnSend=true;
  controller.abort();
  await expect(call).rejects.toThrowError(expect.objectContaining({code:'CANCELLED'}));
  transport.throwOnSend=false;
  expect(session.isOpen).toBe(true);
  await session.shutdown(50);
 });
 it('a late ERROR frame for a retired id drops; a session-level ERROR still reports',async()=>{
  const transport=new FakeTransport(),session=await connect(transport);
  const controller=new AbortController();
  const call=session.request('echo',null,controller.signal);
  const id=transport.requests()[0]!.requestId;
  controller.abort();
  await expect(call).rejects.toThrowError(expect.objectContaining({code:'CANCELLED'}));
  let closed:string|undefined;session.onClosed=reason=>{closed=reason;};
  transport.emit(frame({requestId:id,kind:'ERROR',payload:{code:'X',message:'late failure'}}));
  expect(session.isOpen).toBe(true);
  expect(closed).toBeUndefined();
  transport.emit(frame({requestId:0,kind:'ERROR',payload:{code:'SESSION',message:'session fault'}}));
  expect(closed).toBe('violation');
  await session.shutdown(50);
 });
});

describe('#3698 preserved controls',()=>{
 it('genuinely unknown response ids still fault the session',async()=>{
  const transport=new FakeTransport(),session=await connect(transport);
  transport.emit(frame({requestId:77,kind:'RESPONSE',payload:{ok:true,value:null}}));
  expect(session.isOpen).toBe(false);
 });
 it('true disconnect rejects pending calls with WORKER_EXITED',async()=>{
  const transport=new FakeTransport(),session=await connect(transport);
  const pending=session.request('echo',null);
  transport.exit({code:1,signal:null});
  await expect(pending).rejects.toThrowError(expect.objectContaining({code:'WORKER_EXITED'}));
 });
 it('a normal cancel-free exchange is unchanged',async()=>{
  const transport=new FakeTransport(),session=await connect(transport);
  const pending=session.request('echo',{hello:'control'});
  respond(transport,transport.requests()[0]!.requestId,{echoed:true});
  await expect(pending).resolves.toEqual({echoed:true});
  await expect(session.shutdown(50)).resolves.toBe('stopped');
 });
});
