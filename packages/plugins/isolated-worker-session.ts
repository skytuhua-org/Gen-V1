import {randomBytes} from 'node:crypto';
import {HarnessError} from '../contracts/index.ts';
import {
 WORKER_DRAIN_SETTLE_MS,WORKER_HANDSHAKE_DEADLINE_MS,WORKER_MAX_INFLIGHT_REQUESTS,WORKER_PROTOCOL_VERSION,WORKER_REQUEST_DEADLINE_MS,WORKER_RETIRED_REQUEST_BOUND,WORKER_SHUTDOWN_GRACE_MS,
 workerErrorPayloadSchema,workerHelloPayloadSchema,workerReadyPayloadSchema,workerResponsePayloadSchema,
 type WorkerReadyPayload,
} from '../contracts/plugin-worker.ts';
import type {WorkerExit,WorkerTransport} from './worker-transport.ts';

const cloneJson=(value:unknown,maxBytes:number):unknown=>{
 const text=JSON.stringify(value);
 if(text===undefined||Buffer.byteLength(text)>maxBytes)throw new HarnessError('INVALID_INPUT','The plug-in request is too large.');
 return JSON.parse(text);
};
const sessionError=(code:string,message:string)=>new HarnessError(code,message);

/* ------------------------------------------------------------------ */
/* IsolatedWorkerSession â€” one authenticated generation on one transport.*/
/* ------------------------------------------------------------------ */

interface PendingCall{operation:string;startedAt:string;signal?:AbortSignal;abort?:()=>void;timer?:NodeJS.Timeout;resolve:(value:unknown)=>void;reject:(error:unknown)=>void}
const GENERATION_ZERO=0;

/** One termination per owned transport: every layer (handshake failure,
 * protocol violation, shutdown, activation cleanup) shares the same attempt
 * and its confirmed/unconfirmed result, so cleanup is never duplicated and a
 * confirmed exit is never overwritten by a second attempt. */
const terminations=new WeakMap<WorkerTransport,Promise<boolean>>();
export function terminateOnce(transport:WorkerTransport):Promise<boolean>{
 let attempt=terminations.get(transport);
 if(!attempt){attempt=Promise.resolve().then(()=>transport.terminate()).catch(()=>false);terminations.set(transport,attempt);}
 return attempt;
}

/** One authenticated worker generation on one transport. Handles the
 * HELLOâ†’READY handshake, REQUEST/CANCEL/RESPONSE dispatch with at most
 * WORKER_MAX_INFLIGHT_REQUESTS in-flight calls, stale-generation filtering,
 * bounded drain and a SHUTDOWNâ†’graceâ†’kill stop. A protocol violation or
 * worker exit closes it permanently and rejects every pending call. */
export class IsolatedWorkerSession{
 private readonly pending=new Map<number,PendingCall>();
 /** Insertion-ordered bounded memory of request ids retired locally by an
  * abort or the request deadline. A late reply to one is exactly-once
  * terminal already, so it is dropped instead of ending unrelated requests
  * as an unknown-id violation; eviction past the bound re-raises it. */
 private readonly retired=new Set<number>();
 private nextRequestId=1;
 private open=true;
 private handshakeDone=false;
 private staleCount=0;
 private exited:WorkerExit|undefined;
 private readonly waiters=new Set<()=>void>();
 /** Host notification hook: fired when the session can no longer dispatch. */
 onClosed:((reason:'violation'|'exit')=>void)|undefined;
 private constructor(readonly generation:number,readonly pluginId:string,private readonly transport:WorkerTransport,private readonly requestDeadlineMs=WORKER_REQUEST_DEADLINE_MS){}

 /** HELLO -> READY on the private pipes: matching protocol, generation,
  * plugin/package digest and echoed nonce inside the handshake deadline. */
 static async connect(transport:WorkerTransport,hello:{pluginId:string;packageDigest:string;dataNamespace:string;generation:number},deadlineMs=WORKER_HANDSHAKE_DEADLINE_MS,requestDeadlineMs=WORKER_REQUEST_DEADLINE_MS):Promise<{session:IsolatedWorkerSession;ready:WorkerReadyPayload}>{
  const nonce=randomBytes(16).toString('hex');
  const session=new IsolatedWorkerSession(hello.generation,hello.pluginId,transport,requestDeadlineMs);
  const ready=await new Promise<WorkerReadyPayload>((resolve,reject)=>{
   const timer=setTimeout(()=>finish(()=>reject(sessionError('HANDSHAKE_FAILED','The isolated extension did not complete its handshake in time.'))),deadlineMs);
   let settled=false;
   const finish=(fn:()=>void)=>{if(settled)return;settled=true;clearTimeout(timer);fn();};
   transport.onExit(()=>finish(()=>reject(sessionError('WORKER_EXITED','The isolated extension exited before its handshake completed.'))));
   transport.onFrame(frame=>{
    if(frame.generation!==hello.generation){session.staleCount++;return;}
    if(frame.kind==='ERROR'){
     const detail=workerErrorPayloadSchema.safeParse(frame.payload);
     finish(()=>reject(sessionError('HANDSHAKE_FAILED',`The isolated extension refused the handshake.${detail.success?` ${detail.data.code}: ${detail.data.message}`:''}`)));
     return;
    }
    if(frame.kind!=='READY'){finish(()=>reject(sessionError('PROTOCOL_VIOLATION','The isolated extension sent an unexpected frame during the handshake.')));return;}
    const parsed=workerReadyPayloadSchema.safeParse(frame.payload);
    if(!parsed.success||parsed.data.nonce!==nonce||parsed.data.pluginId!==hello.pluginId||parsed.data.packageDigest!==hello.packageDigest){finish(()=>reject(sessionError('PROTOCOL_VIOLATION','The isolated extension handshake identity did not match.')));return;}
    finish(()=>resolve(parsed.data));
   });
   const payload=workerHelloPayloadSchema.parse({nonce,pluginId:hello.pluginId,packageDigest:hello.packageDigest,dataNamespace:hello.dataNamespace});
   try{transport.send({protocolVersion:WORKER_PROTOCOL_VERSION,requestId:GENERATION_ZERO,generation:hello.generation,kind:'HELLO',payload});}catch(cause){finish(()=>reject(cause));}
  }).catch(cause=>{void terminateOnce(transport);throw cause;});
  session.handshakeDone=true;
  session.bind();
  return {session,ready};
 }

 private bind():void{
  this.transport.onFrame(frame=>{
   if(frame.generation!==this.generation){this.staleCount++;return;}
   switch(frame.kind){
    case 'RESPONSE':{
     const call=this.pending.get(frame.requestId);
     if(!call){
      // Exactly-once terminal: an abort or deadline already ended this call
      // locally; its late reply is dropped, never re-dispatched. Genuinely
      // unknown or duplicate ids still fault the session.
      if(this.retired.has(frame.requestId))return;
      this.violate(sessionError('PROTOCOL_VIOLATION','The isolated extension replied with an unknown or duplicate request id.'));
      return;
     }
     this.pending.delete(frame.requestId);this.settleCall(call);
     const parsed=workerResponsePayloadSchema.safeParse(frame.payload);
     if(!parsed.success){call.reject(sessionError('PROTOCOL_VIOLATION','The isolated extension returned a malformed response.'));return;}
     if(parsed.data.ok)call.resolve(parsed.data.value);else call.reject(sessionError('OPERATION_FAILED',`The isolated extension operation could not complete.${parsed.data.error?` ${parsed.data.error}`:''}`));
     return;
    }
    case 'ERROR':{
     if(frame.requestId!==GENERATION_ZERO&&!this.pending.has(frame.requestId)&&this.retired.has(frame.requestId))return;
     const call=frame.requestId===GENERATION_ZERO?undefined:this.pending.get(frame.requestId);
     if(call){
      this.pending.delete(frame.requestId);this.settleCall(call);
      call.reject(sessionError('OPERATION_FAILED','The isolated extension operation could not complete.'));
      return;
     }
     const parsed=workerErrorPayloadSchema.safeParse(frame.payload);
     if(!parsed.success){this.violate(sessionError('PROTOCOL_VIOLATION','The isolated extension returned a malformed error frame.'));return;}
     this.onClosed?.('violation');
     return;
    }
    case 'BYE':this.closedByWorker();return;
    default:this.violate(sessionError('PROTOCOL_VIOLATION','The isolated extension sent a frame kind reserved for the host.'));
   }
  });
  this.transport.onExit(exit=>{this.exited=exit;this.closedByWorker();});
 }
 private settleCall(call:PendingCall):void{if(call.timer)clearTimeout(call.timer);if(call.signal&&call.abort)call.signal.removeEventListener('abort',call.abort);for(const waiter of this.waiters)waiter();}
 private retire(requestId:number):void{
  this.retired.add(requestId);
  if(this.retired.size>WORKER_RETIRED_REQUEST_BOUND)this.retired.delete(this.retired.values().next().value!);
 }
 private violate(error:unknown):void{
  if(!this.open)return;this.open=false;
  for(const call of this.pending.values()){this.settleCall(call);call.reject(error);}this.pending.clear();
  void terminateOnce(this.transport);this.onClosed?.('violation');
 }
 private closedByWorker():void{
  if(!this.open)return;this.open=false;
  for(const call of this.pending.values()){this.settleCall(call);call.reject(sessionError('WORKER_EXITED','The isolated extension exited.'));}this.pending.clear();
  this.onClosed?.('exit');
 }
 /** Whether this session can still dispatch: false after a violation, a
  * worker exit or a completed shutdown. */
 get isOpen():boolean{return this.open;}
 /** Frames dropped for carrying a stale generation number. */
 get staleReplies():number{return this.staleCount;}
 /** Snapshot of the currently in-flight calls. */
 get activeCalls():PendingCall[]{return [...this.pending.values()].map(call=>({...call}));}
 /** Confirm owned transport cleanup, whether the worker exited naturally,
  * violated the protocol or was asked to stop. */
 confirmCleanup():Promise<boolean>{return terminateOnce(this.transport);}

/** Dispatch one operation to the worker. `input` must clone to â‰¤256 KiB of
 * JSON; `signal` cancels with a best-effort CANCEL frame. Throws
 * WORKER_UNAVAILABLE before the handshake completes, PLUGIN_BUSY at 32
 * in-flight calls, CANCELLED when aborted, and rejects on worker failure,
 * OPERATION_FAILED replies and protocol violations. */
 async request(operation:string,input:unknown,signal?:AbortSignal):Promise<unknown>{
  if(!this.open||!this.handshakeDone)throw sessionError('WORKER_UNAVAILABLE','The isolated extension is unavailable.');
  if(this.pending.size>=WORKER_MAX_INFLIGHT_REQUESTS)throw sessionError('PLUGIN_BUSY','The isolated extension already has 32 in-flight requests.');
  if(signal?.aborted)throw sessionError('CANCELLED','The plug-in request was aborted.');
  const requestId=this.nextRequestId++%0xffffffff;
  const body=cloneJson(input,256*1024);
  const result=new Promise<unknown>((resolve,reject)=>{
   const call:PendingCall={operation,startedAt:new Date().toISOString(),signal,resolve,reject};
   const cancelBestEffort=()=>{try{if(this.open)this.transport.send({protocolVersion:WORKER_PROTOCOL_VERSION,requestId,generation:this.generation,kind:'CANCEL',payload:{requestId}});}catch{/* best effort */}};
   if(signal){
    const abort=()=>{if(this.pending.delete(requestId)){this.settleCall(call);this.retire(requestId);cancelBestEffort();reject(sessionError('CANCELLED','The plug-in request was aborted.'));}};
    call.abort=abort;signal.addEventListener('abort',abort,{once:true});
   }
   // An operation that never settles must not hold its in-flight slot or
   // listener forever: the deadline retires it exactly once, cancels
   // best-effort and rejects; the worker's late reply is then dropped.
   call.timer=setTimeout(()=>{
    if(this.pending.delete(requestId)){this.settleCall(call);this.retire(requestId);cancelBestEffort();reject(sessionError('REQUEST_DEADLINE','The isolated extension operation did not complete in time.'));}
   },this.requestDeadlineMs);
   call.timer.unref?.();
   this.pending.set(requestId,call);
  });
  try{this.transport.send({protocolVersion:WORKER_PROTOCOL_VERSION,requestId,generation:this.generation,kind:'REQUEST',payload:{operation,input:body}});}catch(cause){const failed=this.pending.get(requestId);if(failed)this.settleCall(failed);this.pending.delete(requestId);throw cause;}
  return result;
 }

 /** Stop admitting calls and wait a bounded window for in-flight work. */
 async drain(settleMs=WORKER_DRAIN_SETTLE_MS):Promise<'settled'|'unconfirmed'>{
  const deadline=Date.now()+settleMs;
  while(this.pending.size){
   const remaining=deadline-Date.now();if(remaining<=0)break;
   await new Promise<void>(resolve=>{
    const waiter=()=>{clearTimeout(timer);this.waiters.delete(waiter);resolve();};
    const timer=setTimeout(()=>{this.waiters.delete(waiter);resolve();},Math.min(remaining,50));
    this.waiters.add(waiter);
   });
  }
  return this.pending.size?'unconfirmed':'settled';
 }

 /** SHUTDOWN, bounded grace, then terminate the exact owned process tree.
  * 'stopped' only when exit or kill is confirmed; otherwise 'unconfirmed'. */
 async shutdown(graceMs=WORKER_SHUTDOWN_GRACE_MS):Promise<'stopped'|'unconfirmed'>{
  if(this.exited){
   // Process exit and owned-tree/container teardown are separate evidence.
   // Even a natural exit is STOPPED only after the transport confirms its
   // cleanup; backend transports may still be removing the container.
   const confirmed=await terminateOnce(this.transport);
   this.closedByWorker();
   return confirmed?'stopped':'unconfirmed';
  }
  if(this.open){try{this.transport.send({protocolVersion:WORKER_PROTOCOL_VERSION,requestId:GENERATION_ZERO,generation:this.generation,kind:'SHUTDOWN',payload:null});}catch{/* transport already gone */}}
  const exited=await new Promise<boolean>(resolve=>{
   if(this.exited)return resolve(true);
   const timer=setTimeout(()=>resolve(false),graceMs);
   this.transport.onExit(()=>{clearTimeout(timer);resolve(true);});
   if(this.exited){clearTimeout(timer);resolve(true);}
  });
  if(exited){
   this.exited??={code:0,signal:null};
   const confirmed=await terminateOnce(this.transport);
   this.closedByWorker();
   return confirmed?'stopped':'unconfirmed';
  }
  const confirmed=await terminateOnce(this.transport);
  this.closedByWorker();
  return confirmed?'stopped':'unconfirmed';
 }
}
