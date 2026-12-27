import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {HarnessError,type RunContext,type RuntimeAdapter,type RuntimeCallbacks,type StartRun} from '../contracts/index.ts';
import {createRuntime} from '../runtime/index.ts';
import type {HermesEngine,HermesEngineOptions,HermesRuntime,HermesRuntimeDependencies,HermesRuntimeOptions} from './index.ts';
import type {ReviewForkHandleV1,ReviewForkRequestV1} from '../contracts/background-work.ts';
import {buildToolRegistry} from '../core/tool-authority.ts';
import {RequestBudget} from '../runtime/request-scheduler.ts';
import {freezeSourceCut,hermesSourceCutDigest,pythonJsonDumps} from './source-cut.ts';
import {within} from '../runtime-official/manifest.ts';
import {MODEL_ONLY_MAX_WIRE_BYTES} from '../runtime/model-only.ts';

const readOnlyReviewTools=new Set(buildToolRegistry().filter(entry=>entry.risk==='READ').map(entry=>entry.id));

class ReviewForkRequestBudget extends RequestBudget {
 constructor(private readonly tokenLimit:number,maxCalls:number){super({maxCalls});}
 override admit(){super.admit();const spent=this.spent;if(spent.inputTokens+spent.outputTokens>=this.tokenLimit)throw new HarnessError('MODEL_BUDGET_EXCEEDED','The review fork exhausted its admitted token budget.');}
 override reconcile(usage:Parameters<RequestBudget['reconcile']>[0]){super.reconcile(usage);const spent=this.spent;if(spent.inputTokens+spent.outputTokens>this.tokenLimit)throw new HarnessError('MODEL_BUDGET_EXCEEDED','The review fork exhausted its admitted token budget.');}
}

function validateForkRequest(request:ReviewForkRequestV1,sessionRoot:string):readonly unknown[] {
 if(!/^[a-f0-9]{64}$/.test(request.sourceCutDigest)||!request.sourceCut||typeof request.sourceCut.sessionPath!=='string'||!request.sourceCut.sessionPath.trim()||!Array.isArray(request.sourceCut.messages))throw new HarnessError('INVALID_INPUT','A review fork requires its exact immutable source cut.');
 if(!within(sessionRoot,resolve(request.sourceCut.sessionPath)))throw new HarnessError('HERMES_SOURCE_DRIFT','A review fork source cut must come from the owned Hermes session store.');
 const serialized=pythonJsonDumps(request.sourceCut.messages);
 if(Buffer.byteLength(serialized)>MODEL_ONLY_MAX_WIRE_BYTES)throw new HarnessError('INVALID_INPUT','The review fork source cut exceeds its bounded input limit.');
 if(hermesSourceCutDigest(request.sourceCut.messages)!==request.sourceCutDigest)throw new HarnessError('HERMES_SOURCE_DRIFT','The review fork source cut no longer matches its admitted digest.');
 if(request.toolList.some((name,index)=>typeof name!=='string'||!readOnlyReviewTools.has(name)||request.toolList.indexOf(name)!==index))throw new HarnessError('HERMES_TOOL_DENIED','A review fork may use only distinct registered read-only tools.');
 if(!Number.isSafeInteger(request.auxiliaryBudget.maxCalls)||request.auxiliaryBudget.maxCalls<1||request.auxiliaryBudget.maxCalls>4||!Number.isSafeInteger(request.auxiliaryBudget.maxTokens)||request.auxiliaryBudget.maxTokens<1)throw new HarnessError('INVALID_INPUT','A review fork requires a bounded auxiliary model budget.');
 return freezeSourceCut(request.sourceCut.messages);
}

const LOCAL_HISTORY_CHARACTERS=24_000;
/** A local endpoint keeps no conversation, so each request carries the newest messages that fit. */
function withEarlierMessages(history:unknown[],prompt:string):string {
 const lines:string[]=[];let size=0;
 for(const message of [...history].reverse() as {role?:unknown;content?:unknown}[]){
  if(typeof message.content!=='string')continue;
  const line=(message.role==='user'?'User: ':'Assistant: ')+message.content;size+=line.length;
  if(size>LOCAL_HISTORY_CHARACTERS)break;
  lines.unshift(line);
 }
 return lines.length?'Earlier in this conversation:\n\n'+lines.join('\n\n')+'\n\nNow answer this message:\n\n'+prompt:prompt;
}

/** The canonical worker keeps legacy source sessions and one serialized original skill library. */
export function createHermesTaskPool(options:HermesRuntimeOptions,dependencies:HermesRuntimeDependencies,createEngine:(options:HermesEngineOptions,dependencies:HermesRuntimeDependencies)=>HermesEngine):HermesRuntime{
 const nativeFactory=dependencies.createNativeRuntime??createRuntime;
 const catalog=options.nativeCatalog??nativeFactory({dataDir:options.dataDir,accounts:options.accounts,modelOnly:true});
 const borrowed:RuntimeAdapter={configure(){},models:query=>catalog.models(query),async invalidateModels(query){await catalog.invalidateModels?.(query);},start:async()=>{throw new HarnessError('HERMES_INTERNAL','The catalog cannot execute tasks.');},followUp:async()=>{},cancel:async()=>{},compact:async()=>{},history:(path,account)=>catalog.history(path,account),dispose:async()=>{}};
 const canonical=createEngine({...options,nativeCatalog:borrowed},dependencies),engines=new Set<HermesEngine>([canonical]),main=new Map<string,HermesEngine>();
 let callbacks:RuntimeCallbacks|undefined,primaryThread:string|undefined,disposed=false,catalogPending=true,disposing:Promise<void>|undefined;
 const localRuns=new Map<string,{runId:string;epoch:number}>(),localDirect=(modelId:string)=>modelId.split('/')[0]==='local-openai';
 const withHistory=async(input:StartRun)=>({...input,prompt:withEarlierMessages(await options.initialHistory?.(input)??[],input.prompt)});
 const exactLocal=(ctx:RunContext)=>{const owned=localRuns.get(ctx.threadId);return owned?.runId===ctx.runId&&owned.epoch===ctx.epoch;};
 const releaseLocal=(ctx:RunContext)=>{if(exactLocal(ctx))localRuns.delete(ctx.threadId);};
 const catalogCallbacks=(value:RuntimeCallbacks):RuntimeCallbacks=>({...value,onEvent:event=>{if(event.type==='settled')releaseLocal(event);value.onEvent(event);}});
 const check=()=>{if(disposed)throw new HarnessError('HERMES_DISPOSED','The Hermes runtime has closed.');};
 const secondary=(readOnly=false,extra:Partial<HermesEngineOptions>={})=>{const engine=createEngine({...options,...extra,nativeCatalog:borrowed,readOnly,sharedLibrary:(params,authority)=>canonical.sourceTool(params,authority),onSourceEvent:event=>{if(event.event==='settled'&&event.ctx)void canonical.sourceTool({releaseOwner:true,ctx:event.ctx}).catch(()=>{});options.onSourceEvent?.(event);}},dependencies);engines.add(engine);return engine;};
 const task=(threadId:string)=>{check();let engine=main.get(threadId);if(engine)return engine;if([...main.values()].filter(value=>value.sourceBusy||value.reviewBusy).length>=3)throw new HarnessError('HERMES_SOURCE_BUSY','Three personal main agents already own source workers.');if(primaryThread===undefined){primaryThread=threadId;engine=canonical;}else{
   const idle=main.size>=3?[...main].find(([,value])=>!value.sourceBusy&&!value.reviewBusy):undefined;
   if(idle){main.delete(idle[0]);engine=idle[1];}else engine=secondary();
  }if(callbacks)engine.configure(callbacks);main.set(threadId,engine);return engine;};
 const newTaskRuntime=()=>{check();const engine=secondary(true),dispose=engine.dispose.bind(engine);engine.dispose=async()=>{await dispose();engines.delete(engine);};return engine;};
 return{
  configure(value){check();callbacks=value;catalog.configure(catalogCallbacks(value));for(const engine of main.values())engine.configure(value);canonical.configure(value);},
  models(query){check();return catalog.models(query);},
  async invalidateModels(query){check();await catalog.invalidateModels?.(query);},
  get sourceBusy(){return [...engines].some(engine=>engine.sourceBusy);},get reviewBusy(){return [...engines].some(engine=>engine.reviewBusy);},
  async start(input){check();if(localDirect(input.modelId)){const moved=input.sessionPath!==null&&within(resolve(options.dataDir,'hermes','sessions'),resolve(input.sessionPath)),result=await catalog.start({...await withHistory(input),...(moved?{sessionPath:null}:{})});localRuns.set(input.threadId,{runId:input.runId,epoch:input.epoch});return result;}return task(input.threadId).start(input);},async followUp(input){check();if(exactLocal(input))return catalog.followUp(await withHistory(input));const engine=main.get(input.threadId);if(!engine)throw new HarnessError('HERMES_STALE_RUN','This thread has no source owner.');return engine.followUp(input);},
  async cancel(ctx){if(exactLocal(ctx)){await catalog.cancel(ctx);releaseLocal(ctx);return;}return main.get(ctx.threadId)?.cancel(ctx)??Promise.resolve();},
  async compact(ctx,path,modelId,accountId,memoryCheckpoint,expectedHistorySha256){check();if(localDirect(modelId))return catalog.compact(ctx,path,modelId,accountId,memoryCheckpoint,expectedHistorySha256);const engine=main.get(ctx.threadId);if(!engine)throw new HarnessError('HERMES_SESSION_INVALID','Compaction requires the retained source task.');return engine.compact(ctx,path,modelId,accountId,memoryCheckpoint,expectedHistorySha256);},
  async compactProtected(ctx,path,modelId,accountId,protection,memoryCheckpoint){check();const engine=main.get(ctx.threadId);if(!engine?.compactProtected)throw new HarnessError('HERMES_COMPACTION_UNSUPPORTED','Protected compaction requires a retained capable source task.');return engine.compactProtected(ctx,path,modelId,accountId,protection,memoryCheckpoint);},
  nativeHistoryDigest(ctx,path,accountId){check();const engine=main.get(ctx.threadId);if(!engine?.nativeHistoryDigest)return Promise.resolve(null);return engine.nativeHistoryDigest(ctx,path,accountId);},
  history(path,account){check();return canonical.history(path,account);},
  sourceRequest(method,params){check();return canonical.sourceRequest(method,params);},sourceTool(params,authority){check();return canonical.sourceTool(params,authority);},
  async cancelBackground(){await Promise.all([...engines].map(engine=>engine.cancelBackground()));},
  async refreshIntegrations(disabledIds){check();await Promise.all([...engines].map(engine=>engine.refreshIntegrations(disabledIds)));},
  createTaskRuntime(){return newTaskRuntime();},
  // S07: a review/idle fork is an isolated read-only engine driven by the host.
  // The source cut is immutable migration input, tools are an exact registered
  // read-only allowlist, the broker enforces model calls/tokens, and disposal is
  // confirmed only after the engine's owned model/native teardown drains.
  fork(request){
   check();
   const messages=validateForkRequest(request,resolve(options.dataDir,'hermes','sessions')),forkId=`fork-${request.sourceCutDigest.slice(0,12)}-${randomUUID()}`,deadlineMs=Date.now()+60_000;
   const engine=secondary(true,{
    toolAllowlist:Object.freeze([...request.toolList]),
    requestBudget:new ReviewForkRequestBudget(request.auxiliaryBudget.maxTokens,request.auxiliaryBudget.maxCalls),
    initialHistory:async()=>structuredClone([...messages]),
    admittedSourceMigration:true,
    admittedReviewFork:true,
   });
   let active:RunContext|undefined,started=false,confirmed=false,disposingFork:Promise<void>|undefined;
   const dispose=()=>disposingFork??=(async()=>{
    clearTimeout(timer);
    await engine.dispose();
    confirmed=true;
    engines.delete(engine);
   })();
   const timer=setTimeout(()=>{void dispose().catch(()=>{});},60_000);
   timer.unref?.();
   const runtime:RuntimeAdapter={
    configure(callbacks){engine.configure(callbacks);},
    models(query){return engine.models(query);},
    invalidateModels(query){return engine.invalidateModels?.(query)??Promise.resolve();},
    async start(input:StartRun){
     if(disposingFork||Date.now()>=deadlineMs)throw new HarnessError('REVIEW_FORK_DEADLINE','The review fork exceeded its admitted deadline.');
     if(started)throw new HarnessError('DUPLICATE_COMMAND','A review fork admits one immutable source run.');
     if(input.threadId!==forkId)throw new HarnessError('HERMES_FORK_OWNER','A review fork cannot write the parent conversation.');
     if(resolve(input.sessionPath??'')!==resolve(request.sourceCut.sessionPath))throw new HarnessError('HERMES_SOURCE_DRIFT','A review fork requires the exact admitted source session path.');
     started=true;active={threadId:input.threadId,runId:input.runId,epoch:input.epoch};
     await engine.start({...input,executionPhase:'background_review'});
    },
    async followUp(input){
     if(!active||input.threadId!==active.threadId||input.runId!==active.runId||input.epoch!==active.epoch)throw new HarnessError('HERMES_FORK_OWNER','A review fork cannot leave its admitted run.');
     if(disposingFork||Date.now()>=deadlineMs)throw new HarnessError('REVIEW_FORK_DEADLINE','The review fork exceeded its admitted deadline.');
     await engine.followUp(input);
    },
    cancel(ctx){return engine.cancel(ctx);},
    async compact(){throw new HarnessError('HERMES_TOOL_DENIED','A read-only review fork cannot compact source history.');},
    history(){throw new HarnessError('HERMES_TOOL_DENIED','A review fork cannot read arbitrary native sessions.');},
    async dispose(){await dispose();},
   };
   const handle:ReviewForkHandleV1&{runtime:RuntimeAdapter}={
    forkId,deadlineMs,runtime,
    get teardownConfirmed(){return confirmed;},
    async cancel(){if(active)await engine.cancel(active);},
    async dispose(){await dispose();},
   };
   return handle;
  },
  dispose(){return disposing??=(async()=>{
   disposed=true;
   const cleanup=[...engines].map(async engine=>{await engine.dispose();engines.delete(engine);});
   if(catalogPending)cleanup.push((async()=>{await catalog.dispose();catalogPending=false;})());
   const outcomes=await Promise.allSettled(cleanup),failures=outcomes.flatMap(result=>result.status==='rejected'?[result.reason]:[]);
   if(failures.length)throw new AggregateError(failures,'Hermes task pool cleanup could not be confirmed.');
  })().catch(error=>{disposing=undefined;throw error;});},
 };
}
