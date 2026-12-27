import {createServer,type ServerResponse} from 'node:http';
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {sha256Hex,sha256Json} from '../core/hash.ts';
import {EMPTY_USAGE,HarnessError,type RuntimeAdapter,type RuntimeEvent,type RuntimeUsage,type StartRun,type NativeAttemptUsageV1,type RunContext} from '../contracts/index.ts';
import type {ModelRequestObservationV1,ModelRequestUsageV1} from '../contracts/model-request.ts';
import {MODEL_ONLY_MAX_PROMPT_BYTES,MODEL_ONLY_MAX_WIRE_BYTES} from '../runtime/model-only.ts';
import type {ModelCapacity} from '../runtime/model-capacity.ts';
import {hermesRequestScheduler,requestClassFor,type RequestBudget,type RequestScheduler,type TeardownHold} from '../runtime/request-scheduler.ts';
import type {ModelRequestStage} from '../runtime/request-metrics.ts';
import {modelAttemptDigest,RequestMetrics} from '../runtime/request-metrics.ts';
import {attemptUsageInputV1Schema,type AttemptUsageInputV1} from '../contracts/token-efficiency.ts';
import {aggregateAttemptUsage,upsertAttemptUsage,type AttemptUsageLedger} from '../runtime/token-usage-normalization.ts';
import type {NativeContextCompilation} from './context.ts';
import {INPUT_BATCH_LIMIT,type ContextInferenceBudgetV1} from '../contracts/request-context.ts';
import {providerFailure} from '../contracts/provider-failure.ts';
import {createInferenceBudgetLedger,type InferenceBudgetAnchor} from './context-budget.ts';

export interface ModelRequest {sequence:number;inputIds:string[];phase:'foreground'|'background_review';nativeContext?:NativeContextCompilation;nativeSourcesUnavailable?:'UNSUPPORTED_ADAPTER'}
export interface HermesBrokerOptions {
 input:StartRun;createRuntime:()=>RuntimeAdapter;
 onInput?:(ids:string[])=>void|Promise<void>;
 onUsage?:(usage:RuntimeUsage,request:ModelRequest)=>void;
 beforeInference?:(request:ModelRequest&{promptBytes:number})=>void|Promise<void>;
 contextBudget?:{scope:string|null;previous?:InferenceBudgetAnchor};
 onContextBudget?:(budget:ContextInferenceBudgetV1)=>void;
 onBudgetAnchor?:(anchor:InferenceBudgetAnchor|undefined)=>void;
 onContextRequest?:(summary:{sequence:number;promptBytes:number;knownInputs:number;nativeContext?:NativeContextCompilation;nativeSourcesUnavailable?:'UNSUPPORTED_ADAPTER'})=>void;
 onStage?:(stage:ModelRequestStage|'queued',request:ModelRequest)=>void;
 onObservation?:(observation:ModelRequestObservationV1,request:ModelRequest)=>void;
 onAttemptUsage?:(receipt:AttemptUsageInputV1)=>void;
 attemptPhase?:AttemptUsageInputV1['phase'];
 capacity?:ModelCapacity;
 scheduler?:RequestScheduler;
 budget?:RequestBudget;
}
export interface HermesBroker {
 readonly url:string;readonly key:string;
 expect(request:ModelRequest):void;
 usage(sequence:number):RuntimeUsage|null;
 observation(sequence:number):ModelRequestObservationV1|null;
 /** Why the last foreground request got no answer, in words for the person. */
 failure():string|undefined;
 close():Promise<void>;
}
const invalid=()=>new HarnessError('HERMES_BROKER_PROTOCOL','The owned model request is invalid.');
const STREAM_ERROR_RESERVE_BYTES=256;
const SAFE_ERROR_CODE=/^[A-Z0-9_]{1,100}$/;
const terminalErrorFrame=(cause:unknown)=>JSON.stringify({type:'error',code:cause instanceof HarnessError&&SAFE_ERROR_CODE.test(cause.code)?cause.code:'HERMES_BROKER_PROTOCOL',error:'The owned model request could not finish.'})+'\n';
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
function measured(value:unknown):RuntimeUsage {
 const usage={...EMPTY_USAGE};if(!record(value))return usage;
 for(const field of ['contextTokens','contextWindow','inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','cost','sessionPercent','weeklyPercent'] as const){const amount=value[field];usage[field]=typeof amount==='number'&&Number.isFinite(amount)&&amount>=0?amount:null;}
 return usage;
}
const usageV1=(usage:RuntimeUsage|null):ModelRequestUsageV1|null=>usage?{inputTokens:usage.inputTokens,outputTokens:usage.outputTokens,cacheReadTokens:usage.cacheReadTokens??null,cacheWriteTokens:usage.cacheWriteTokens??null,cost:usage.cost}:null;
function deferred<T>(){let resolve!:(value:T)=>void,reject!:(error:unknown)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};}

/** Each URL/key owns one source run; the body can never select another account or context. */
export async function createHermesBroker(options:HermesBrokerOptions):Promise<HermesBroker>{
 const input=structuredClone(options.input),key=randomBytes(32).toString('base64url'),authorization=Buffer.from('Bearer '+key);
 let lastFailure:string|undefined;
 let closed=false,pending:ModelRequest|undefined,lastSequence=0,closing:Promise<void>|undefined,cleanupError:unknown,shutdown:Promise<void>|undefined;
 let unconfirmedTeardown:{runtime:RuntimeAdapter;error:unknown;hold?:TeardownHold}|undefined;
 let active:{runtime?:RuntimeAdapter;ctx:StartRun;controller:AbortController;cancelled:boolean;completion:ReturnType<typeof deferred<void>>;operation:Promise<unknown>;cancel?:Promise<void>}|undefined;
 const usages=new Map<number,RuntimeUsage>(),observations=new Map<number,ModelRequestObservationV1>();
 const contextBudget=options.contextBudget?createInferenceBudgetLedger(options.contextBudget.scope,options.contextBudget.previous):undefined;
 const scheduler=options.scheduler??(options.capacity?undefined:hermesRequestScheduler);
 const attemptSink=options.onAttemptUsage;
 const configDigest=attemptSink?modelAttemptDigest(JSON.stringify([input.modelId,input.thinkingLevel??null,options.contextBudget?.scope??null])):null;
 const cancel=()=>{const owner=active;if(!owner)return Promise.resolve();return owner.cancel??=(async()=>{owner.cancelled=true;owner.controller.abort();try{await owner.runtime?.cancel(owner.ctx);owner.completion.reject(new HarnessError('HERMES_MODEL_CANCELLED','The owned model request was cancelled.'));}catch(error){cleanupError=error;owner.completion.reject(error);throw error;}})();};
 const send=(response:ServerResponse,status:number,value:unknown)=>{if(response.destroyed)return;const text=JSON.stringify(value);if(Buffer.byteLength(text)>MODEL_ONLY_MAX_WIRE_BYTES)throw invalid();response.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});response.end(text);};
 const server=createServer((request,response)=>{
  const supplied=Buffer.from(typeof request.headers.authorization==='string'?request.headers.authorization:'');
  if(closed||request.method!=='POST'||request.url!=='/model'||supplied.length!==authorization.length||!timingSafeEqual(supplied,authorization)){request.resume();response.writeHead(403).end();return;}
  let owner:typeof active,streamBytes=0;response.once('close',()=>{if(!response.writableEnded&&owner&&active===owner)void cancel().catch(()=>{});});
  void(async()=>{
   const chunks:Buffer[]=[];let size=0;
   for await(const chunk of request){size+=Buffer.byteLength(chunk);if(size>MODEL_ONLY_MAX_WIRE_BYTES){response.writeHead(413).end();return;}chunks.push(Buffer.from(chunk));}
   const body:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if(!record(body)||Object.keys(body).some(name=>!['sessionId','modelId','prompt','stream'].includes(name))||typeof body.sessionId!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(body.sessionId)||body.modelId!==input.modelId||typeof body.prompt!=='string'||body.stream!==undefined&&body.stream!==true)throw invalid();
   if(closed||response.destroyed||active||!pending)throw invalid();
   const metadata=pending,streaming=body.stream===true;pending=undefined;
   const ensureStreamHeaders=()=>{if(streaming&&!response.headersSent&&!response.destroyed)response.writeHead(200,{'content-type':'application/x-ndjson','cache-control':'no-store'});};
   // ACP model sessions are short-lived per inference. Custody stays per outer
   // thread, while OpenAI cache affinity uses the stable static transport scope:
   // exact-prefix matching still prevents cross-task content substitution, and
   // a shared scope lets fresh sessions reuse the unchanged transport prefix.
   const id=randomUUID(),transportDigest=sha256Hex(input.threadId),cacheDigest=sha256Json([input.modelId,input.accountId??null,input.thinkingLevel??null]),cacheScope=input.modelId.startsWith('openai/')?'hermes-transport-'+cacheDigest.slice(0,40):'hermes-'+transportDigest.slice(0,56),nativeInput:StartRun={threadId:'hermes-model-'+transportDigest,runId:id,epoch:1,inputId:id,modelId:input.modelId,accountId:input.accountId??null,thinkingLevel:input.thinkingLevel,sessionPath:null,prompt:body.prompt,resources:[],transportSessionId:cacheScope};
   const providerId=input.modelId.split('/')[0];
   const metrics=new RequestMetrics({version:1,requestId:id,owner:{threadId:input.threadId,runId:input.runId,epoch:input.epoch,sequence:metadata.sequence,inputIds:[...metadata.inputIds],phase:metadata.phase==='foreground'?'foreground':'background'},binding:{providerId,modelId:input.modelId,accountId:input.accountId??null},measurementSource:'hermes-broker'});
   const stage=(name:ModelRequestStage,observedAt?:number)=>{if(metrics.mark(name,observedAt)!==null){try{options.onStage?.(name,metadata);}catch{/* Stage observers cannot release a live request. */}}};
   const completion=deferred<void>();void completion.promise.catch(()=>{});let content='',streamedContent='',usage:RuntimeUsage|null=null,failure:unknown,entered=false,writes=Promise.resolve(),deltaSequence=0;
   const emitStream=(frame:Record<string,unknown>)=>{
    if(!streaming||response.destroyed||response.writableEnded)return true;
    const text=JSON.stringify(frame)+'\n',bytes=Buffer.byteLength(text);
    if(streamBytes+bytes>MODEL_ONLY_MAX_WIRE_BYTES-STREAM_ERROR_RESERVE_BYTES){
     failure??=new HarnessError('HERMES_WIRE_BYTE_LIMIT','The model response exceeded its bounded wire limit.');
     completion.reject(failure);
     return false;
    }
    streamBytes+=bytes;
    ensureStreamHeaders();
    response.write(text);
    return true;
   };
   owner=active={ctx:nativeInput,controller:new AbortController(),cancelled:false,completion,operation:Promise.resolve()};
   const owned=owner;
   const requestPhase=options.attemptPhase??(metadata.phase==='foreground'?'foreground':'learning');
   let attemptLedger:AttemptUsageLedger=new Map(), unknownCoverage=false, exactCoverage=false;
   const appendAttempt=(receipt:NativeAttemptUsageV1)=>{
    if(!attemptSink||configDigest===null)return;
    const candidate=attemptUsageInputV1Schema.safeParse({
     ...receipt,version:1,taskKey:input.threadId,requestId:id,parentAttemptId:null,
     owner:{threadId:input.threadId,runId:input.runId,epoch:input.epoch},
     binding:{providerId,modelId:input.modelId,accountId:input.accountId??null,configDigest},
     phase:receipt.phase==='foreground'||receipt.phase==='unknown'?requestPhase:receipt.phase,
     reportedCurrency:null,pricing:receipt.pricing??null,estimate:null,
    });
    if(!candidate.success)return;
    const update=upsertAttemptUsage(attemptLedger,candidate.data);
    if(update.status!=='inserted'&&update.status!=='updated')return;
    attemptLedger=update.ledger;
    if(receipt.attemptScope==='unresolved')unknownCoverage=true;
    if(receipt.measurementCoverage==='exact')exactCoverage=true;
    try{attemptSink(candidate.data);}catch{/* Evidence cannot prevent delivery or teardown. */}
   };
   const capture=(ctx:RunContext,receipt:NativeAttemptUsageV1)=>{
    if(active!==owned||ctx.threadId!==nativeInput.threadId||ctx.runId!==nativeInput.runId||ctx.epoch!==nativeInput.epoch)return;
    if(attemptLedger.size>=256&&!attemptLedger.has(receipt.attemptId))return;
    appendAttempt(receipt);
   };
   owned.operation=(async()=>{
    let release:(()=>void)|undefined,releaseUnconfirmedTeardown:(()=>TeardownHold)|undefined,enteredStart=false,dispatched=false,failed=false,firstDeltaAt:number|undefined;
    const firstDelta=()=>{
     if(firstDeltaAt!==undefined)return;
     firstDeltaAt=performance.now();
     if(dispatched)stage('firstProviderDelta',firstDeltaAt);
    };
    try{
     try{options.onStage?.('queued',metadata);}catch{/* Stage observers cannot release a live request. */}
     options.budget?.admit();
     if(scheduler){const permit=await scheduler.acquire(providerId,input.accountId??null,owned.controller.signal,{requestClass:requestClassFor(metadata.phase==='foreground'?'foreground':'background')});release=permit.release;releaseUnconfirmedTeardown=permit.releaseUnconfirmedTeardown;}
     else release=await options.capacity!.acquire(providerId,input.accountId??null,owned.controller.signal);
     stage('acquired');
     if(closed||owned.cancelled)throw new HarnessError('HERMES_MODEL_CANCELLED','The owned model request was cancelled.');
     if(metadata.phase==='foreground')await options.beforeInference?.({...metadata,promptBytes:Buffer.byteLength(nativeInput.prompt)});
     if(closed||owned.cancelled)throw new HarnessError('HERMES_MODEL_CANCELLED','The owned model request was cancelled.');
     const promptBytes=Buffer.byteLength(nativeInput.prompt);
     if(metadata.phase==='foreground'&&contextBudget){const budget=contextBudget.preview(metadata,promptBytes);try{options.onContextBudget?.(budget);}catch{/* Budget projection cannot change the independently enforced byte bound. */}}
     if(promptBytes>MODEL_ONLY_MAX_PROMPT_BYTES)throw new HarnessError('HERMES_CONTEXT_BYTE_LIMIT','The next inference exceeds the admitted prompt byte limit.');
     ensureStreamHeaders();
     const runtime=owned.runtime=options.createRuntime();
     runtime.configure({...attemptSink&&{onNativeAttemptUsage:capture},onTool:async()=>{throw new HarnessError('MODEL_ONLY_TOOL_DENIED','The model transport cannot execute host tools.');},onEvent(event:RuntimeEvent){
    if(active!==owned||owned.cancelled||event.threadId!==nativeInput.threadId||event.runId!==nativeInput.runId||event.epoch!==nativeInput.epoch)return;
    if(event.type==='input.processing'&&!entered&&Array.isArray(event.inputIds)&&event.inputIds.includes(id)){entered=true;if(metadata.phase==='foreground')writes=writes.then(()=>options.onInput?.([...metadata.inputIds]));}
    if(event.type==='assistant.delta'&&typeof event.delta==='string'&&event.delta&&!failure){
     firstDelta();
     if(Buffer.byteLength(streamedContent)+Buffer.byteLength(event.delta)>MODEL_ONLY_MAX_WIRE_BYTES-STREAM_ERROR_RESERVE_BYTES){failure=new HarnessError('HERMES_WIRE_BYTE_LIMIT','The model response exceeded its bounded wire limit.');completion.reject(failure);}
     else{streamedContent+=event.delta;emitStream({type:'delta',sequence:++deltaSequence,text:event.delta});}
    }
    if(event.type==='assistant.message'&&typeof event.content==='string'&&!failure){firstDelta();if(Buffer.byteLength(event.content)>MODEL_ONLY_MAX_WIRE_BYTES){failure=new HarnessError('HERMES_WIRE_BYTE_LIMIT','The model response exceeded its bounded wire limit.');completion.reject(failure);}else content=event.content;}
    if(event.type==='usage')usage=measured(event.usage);
    if(event.type==='error')failure=new HarnessError('HERMES_NATIVE_FAILED',providerFailure(String(event.message??''),providerId));
    if(event.type==='settled'){if(event.aborted===true)failure=new HarnessError('HERMES_MODEL_CANCELLED','The selected native model was cancelled.');completion.resolve();}
     }});
     stage('runtimeReady');
     if(metadata.phase==='foreground')try{options.onContextRequest?.({sequence:metadata.sequence,promptBytes:Buffer.byteLength(nativeInput.prompt),knownInputs:new Set(metadata.inputIds).size,...(metadata.nativeContext?{nativeContext:metadata.nativeContext}:{}),...(metadata.nativeSourcesUnavailable?{nativeSourcesUnavailable:metadata.nativeSourcesUnavailable}:{})});}catch{/* Observations do not affect admission or teardown. */}
     // The adapter can deliver output before its start promise resolves.
     // Confirm dispatch on resolution, retaining the actual event timestamps.
     const sentAt=performance.now();enteredStart=true;await runtime.start(nativeInput);dispatched=true;stage('requestSent',sentAt);
     if(firstDeltaAt!==undefined)stage('firstProviderDelta',firstDeltaAt);
     await completion.promise;stage('settled');await writes;if(owned.cancelled||failure)throw failure??invalid();
     if(streaming){
      // The final native message is authoritative. Public streamed bytes must be
      // an exact prefix; any missing suffix is transported once as another delta,
      // so the terminal frame can carry metadata instead of duplicating content.
      if(!content.startsWith(streamedContent))throw invalid();
      const remainder=content.slice(streamedContent.length);
      if(remainder&&!emitStream({type:'delta',sequence:++deltaSequence,text:remainder}))throw failure??invalid();
     }
     if(metadata.phase==='foreground')lastFailure=undefined;
     return{content,usage:usage??{...EMPTY_USAGE}};
    }catch(error){
     failed=true;
     if(metadata.phase==='foreground'&&!owned.cancelled&&!closed)lastFailure=error instanceof HarnessError&&error.code==='HERMES_NATIVE_FAILED'?error.message:providerFailure(error instanceof HarnessError?error.code+' '+error.message:String(error),providerId);
     throw error;
    }finally{
     if(owned.runtime){const actual=usage??{...EMPTY_USAGE};usages.set(metadata.sequence,actual);if(usages.size>256)usages.delete(usages.keys().next().value!);try{options.onUsage?.(actual,metadata);}catch{/* Usage projection cannot prevent native teardown. */}}
     let disposeFailure:unknown,releaseFailure:unknown,disposeFailed=false,releaseFailed=false;
     try{await owned.runtime?.dispose();if(owned.runtime)stage('teardownConfirmed');}catch(error){disposeFailed=true;disposeFailure=error;}
     if(disposeFailed&&owned.runtime&&releaseUnconfirmedTeardown){
      try{unconfirmedTeardown={runtime:owned.runtime,error:disposeFailure,hold:releaseUnconfirmedTeardown()};}catch(error){releaseFailed=true;releaseFailure=error;}
     }else{
      try{release?.();}catch(error){releaseFailed=true;releaseFailure=error;}
     }
     const cleanupFailure=disposeFailed&&releaseFailed?new AggregateError([disposeFailure,releaseFailure],'The owned model request could not confirm native cleanup and capacity release.'):disposeFailed?disposeFailure:releaseFailure;
     if(disposeFailed||releaseFailed){cleanupError=cleanupFailure;failed=true;}
     await Promise.allSettled([writes]);
     {
      const outcome=owned.cancelled?'cancelled':failed?'failed':'completed';
      if(contextBudget){contextBudget.record(metadata,id,usage,outcome);try{options.onBudgetAnchor?.(contextBudget.anchor());}catch{/* Future measurement reuse cannot prevent teardown. */}}
      // Adapter errors can contain source text or credentials. This telemetry
      // lives outside memory Forget custody, so publish only a fixed diagnosis.
      const diagnostic=outcome==='failed'?'The owned model request failed.':outcome==='cancelled'?'The owned model request was cancelled.':undefined;
      const observation=metrics.finish(outcome,usageV1(usage),diagnostic);
      observations.set(metadata.sequence,observation);if(observations.size>256)observations.delete(observations.keys().next().value!);
      try{options.onObservation?.(observation,metadata);}catch{/* Observation cannot prevent native teardown. */}
      // Every dispatched request spends a call, usage report or not; missing
      // usage never means zero spend. A request cancelled before dispatch
      // consumed no model call.
      if(attemptSink&&(!enteredStart||(!unknownCoverage&&!exactCoverage))){
       // A broker call never proves how many physical attempts an SDK made.
       // A failure inside start can be post-dispatch, even without an ack.
       appendAttempt({
        attemptId:id,phase:requestPhase,attemptScope:enteredStart?'unresolved':'physical_attempt',
        dispatch:enteredStart?'dispatch_uncertain':'not_dispatched',outcome,
        source:'unavailable',format:'unknown',
        raw:{input:null,output:null,cacheRead:null,cacheWrite:null,reasoning:null,reportedCost:null},
        measurementRef:'hermes-broker:unobserved-attempt-coverage',
       });
      }
      try{
       if(attemptSink)options.budget?.reconcileEvidence(aggregateAttemptUsage(attemptLedger));
       else if(dispatched)options.budget?.reconcile(usage);
      }catch{/* Budget conflicts surface through the next admission. */}
      if(active===owned)active=undefined;
      if(disposeFailed||releaseFailed)throw cleanupFailure;
     }
    }
   })();
   // The native router emits settled only after its owned SDK/account teardown.
   const result=await owned.operation;
   if(!owned.cancelled){
    if(streaming){
     const finalFrame={type:'final',contentBytes:Buffer.byteLength(content),contentSha256:sha256Hex(content),usage:(result as {usage:RuntimeUsage}).usage};
     if(!emitStream(finalFrame))throw failure??invalid();
     response.end();
    }
    else{
     // The buffered transport's first public output is the completed response
     // committing to the wire — after teardown, never earlier.
     send(response,200,result);
     if(content){metrics.mark('firstPublicDelta');const published=metrics.result;if(published){observations.set(metadata.sequence,published);try{options.onObservation?.(published,metadata);}catch{/* Observation cannot prevent native teardown. */}}}
    }
   }
  })().catch(cause=>{
   if(!response.headersSent)send(response,cause instanceof HarnessError&&cause.code==='HERMES_CONTEXT_BYTE_LIMIT'?413:400,{error:'The owned model request could not finish.',...(cause instanceof HarnessError&&cause.code==='HERMES_CONTEXT_BYTE_LIMIT'?{code:'HERMES_CONTEXT_BYTE_LIMIT'}:{})});
   else if(!response.writableEnded){
    const frame=terminalErrorFrame(cause),bytes=Buffer.byteLength(frame);
    if(streamBytes+bytes<=MODEL_ONLY_MAX_WIRE_BYTES){streamBytes+=bytes;response.end(frame);}
    else response.end();
   }
   else response.destroy();
  });
 });
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
 const address=server.address();if(!address||typeof address==='string')throw invalid();
 return{
  url:`http://127.0.0.1:${address.port}/model`,key,
  expect(request){if(closed||active||pending||!Number.isSafeInteger(request.sequence)||request.sequence<=lastSequence||!Array.isArray(request.inputIds)||request.inputIds.length>INPUT_BATCH_LIMIT||request.inputIds.some(id=>typeof id!=='string'||!id)||!['foreground','background_review'].includes(request.phase))throw invalid();lastSequence=request.sequence;pending=structuredClone(request);},
  usage(sequence){const value=usages.get(sequence);return value?structuredClone(value):null;},
  observation(sequence){const value=observations.get(sequence);return value?structuredClone(value):null;},
  failure:()=>lastFailure,
  close(){
   if(!closing)closing=(async()=>{
    shutdown??=(async()=>{closed=true;pending=undefined;const operation=active?.operation;await cancel().catch(()=>{});await Promise.allSettled(operation?[operation]:[]);await new Promise<void>(done=>{server.close(()=>done());server.closeAllConnections();});})();
    await shutdown;
    if(unconfirmedTeardown){
     const held=unconfirmedTeardown;
     try{await held.runtime.dispose();held.hold?.confirm();unconfirmedTeardown=undefined;if(cleanupError===held.error)cleanupError=undefined;}
     catch(error){held.error=error;cleanupError=error;throw error;}
    }
    if(cleanupError)throw cleanupError;
   })().catch(error=>{closing=undefined;throw error;});
   return closing;
  },
 };
}
