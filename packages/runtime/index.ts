import {requiresMemoryCheckpoint,routeMemoryCheckpoint,sameMemoryCheckpointRequirement} from './memory-checkpoint.ts';
import {isAbsolute,relative,resolve,sep} from 'node:path';
import {HarnessError,type NativeAttemptUsageV1,type RuntimeAdapter,type RuntimeCallbacks,type RunContext,type StartRun} from '../contracts/index.ts';
import {createPiRuntime} from '../runtime-pi/index.ts';
import {createOfficialRuntime} from '../runtime-official/index.ts';
import {isConnectionProviderId,isOfficialRuntimeProviderId,SUBSCRIPTION_PROVIDER_IDS,OFFICIAL_RUNTIME_PROVIDER_IDS,type ConnectionProviderId,type OfficialRuntimeProviderId} from '../contracts/connections.ts';
import type {AccountUseLease,ConnectionAccount,RuntimeAccountResolver} from '../contracts/accounts.ts';
import {accountProfileRoot,withAccountProfile} from './account-profile.ts';
import {assertModelOnlyInput,CONTEXT_AUXILIARY_MAX_OUTPUT_BYTES,ENHANCE_MAX_OUTPUT_BYTES,PREDICTION_MAX_OUTPUT_BYTES,type ModelPurpose} from './model-only.ts';

type Provider='pi'|OfficialRuntimeProviderId;
type Factories={pi:(options:{dataDir:string;modelOnly?:boolean;purpose?:ModelPurpose;projectSemanticInput?:boolean;retryDisabled?:boolean;progressiveSchemaCandidate?:boolean})=>RuntimeAdapter;official:(options:{dataDir:string;modelOnly?:boolean;purpose?:ModelPurpose})=>RuntimeAdapter};
type Pair={root:string;pi?:RuntimeAdapter;official?:RuntimeAdapter};
type Selection={provider:Provider;adapter:RuntimeAdapter;modelId:string;accountId:string|null};
type Owner=Selection&{ctx:RunContext;closed:boolean;closing?:Promise<void>;lease?:AccountUseLease;outputBytes?:number;memoryCheckpoint?:StartRun['memoryCheckpoint']};
const key=(ctx:RunContext)=>JSON.stringify([ctx.threadId,ctx.runId,ctx.epoch]);
const providerForModel=(modelId:string):Provider=>{const provider=modelId.split('/')[0];return isOfficialRuntimeProviderId(provider)?provider:'pi';};

/** Routes execution; each adapter retains its own protocol, auth and session validation. */
export function createRuntime(options:{dataDir:string;accounts?:RuntimeAccountResolver;modelOnly?:boolean;purpose?:ModelPurpose;projectSemanticInput?:boolean;retryDisabled?:boolean;progressiveSchemaCandidate?:boolean},factories:Factories={pi:createPiRuntime,official:createOfficialRuntime}):RuntimeAdapter{
 const modelOnly=options.modelOnly||options.purpose==='prediction'||options.purpose==='memory-extraction'||options.purpose==='context-auxiliary'||options.purpose==='composer-enhance';
 const root=resolve(options.dataDir),pairs=new Map<string|null,Pair>(),owners=new Map<string,Owner>(),adapters=new Set<RuntimeAdapter>(),probes=new Map<string,{adapter:RuntimeAdapter;lease:AccountUseLease}>(),retirements=new Map<RuntimeAdapter,Promise<boolean>>();
 let callbacks:RuntimeCallbacks|undefined,disposed=false,disposing:Promise<void>|undefined;
 const active=()=>{if(disposed)throw new HarnessError('RUNTIME_DISPOSED','The runtime has closed.');};
 const owner=(ctx:RunContext,adapter:RuntimeAdapter)=>{const current=owners.get(key(ctx));if(disposed||current?.adapter!==adapter||current.closed)throw new HarnessError('STALE_RUN','This runtime run no longer has authority.');return current;};
 function releaseOwner(current:Owner):void {
  if(current.lease)options.accounts?.releaseUse?.(current.lease);
  current.lease=undefined;if(owners.get(key(current.ctx))===current)owners.delete(key(current.ctx));
 }
 function close(current:Owner):Promise<void> {
  current.closed=true;
  return current.closing??=(async()=>{
   await current.adapter.cancel(current.ctx);
   releaseOwner(current);
  })().catch(error=>{current.closing=undefined;throw error;});
 }
 function createAdapter(kind:'pi'|'official',dataDir:string):RuntimeAdapter {
  const adapterOptions=modelOnly?{dataDir,modelOnly:true,...(options.purpose&&(kind==='pi'||options.purpose!=='context-auxiliary')?{purpose:options.purpose}:{})}:{dataDir};
  const adapter=kind==='pi'?factories.pi({...adapterOptions,...(options.projectSemanticInput===true?{projectSemanticInput:true}:{}),...(options.retryDisabled===true?{retryDisabled:true}:{}),...(options.progressiveSchemaCandidate===true?{progressiveSchemaCandidate:true}:{})}):factories.official(adapterOptions);
  const reportNativeUsage=(ctx:RunContext,receipt:NativeAttemptUsageV1)=>{
   try{
    const {threadId,runId,epoch}=owner(ctx,adapter).ctx;
    void Promise.resolve(callbacks?.onNativeAttemptUsage?.({threadId,runId,epoch},receipt)).catch(()=>{});
   }catch{/* Stale owners and observer failures cannot affect the native run. */}
  };
  adapter.configure({
   onEvent(event){
    let current:Owner;try{current=owner(event,adapter);}catch{return;}
    if((options.purpose==='prediction'||options.purpose==='composer-enhance'||options.purpose==='context-auxiliary')&&(event.type==='assistant.delta'||event.type==='assistant.message')){
     const outputLimit=options.purpose==='prediction'?PREDICTION_MAX_OUTPUT_BYTES:options.purpose==='composer-enhance'?ENHANCE_MAX_OUTPUT_BYTES:CONTEXT_AUXILIARY_MAX_OUTPUT_BYTES;
     const bytes=Buffer.byteLength(String(event.type==='assistant.delta'?event.delta??'':event.content??''));
     if(event.type==='assistant.delta')current.outputBytes=(current.outputBytes??0)+bytes;
     if(bytes>outputLimit||(current.outputBytes??0)>outputLimit){
      void close(current).catch(()=>{});
      callbacks?.onEvent(options.purpose==='prediction'?{...current.ctx,type:'error',code:'PREDICTION_OUTPUT_LIMIT',message:'The prediction exceeded its output limit.'}:options.purpose==='composer-enhance'?{...current.ctx,type:'error',code:'ENHANCE_OUTPUT_LIMIT',message:'The enhancement exceeded its output limit.'}:{...current.ctx,type:'error',code:'CONTEXT_AUXILIARY_OUTPUT_LIMIT',message:'The context auxiliary output exceeded its output limit.'});
      return;
     }
    }
    if(event.type==='settled'){
     void close(current).then(()=>{if(!disposed)callbacks?.onEvent(event);},()=>{if(!disposed)callbacks?.onEvent({...current.ctx,type:'error',message:'The native runtime could not close. Account sign-in remains blocked.'});});return;
    }
    callbacks?.onEvent(event);
   },
   async onTool(call,ctx){owner(ctx,adapter);if(modelOnly)throw new HarnessError('MODEL_ONLY_TOOL_DENIED','Native tools are unavailable to the model transport.');if(!callbacks)throw new HarnessError('RUNTIME_NOT_CONFIGURED','The runtime is not configured.');const result=await callbacks.onTool(call,ctx);owner(ctx,adapter);return result;},
   // Adapters are created before the host configures its optional collector.
   get onNativeAttemptUsage(){return callbacks?.onNativeAttemptUsage ? reportNativeUsage : undefined;},
   async onMemoryCheckpoint(request){
    const current=owner(request.ctx,adapter);
    const check=()=>{const actual=owner(request.ctx,adapter);if(actual!==current||modelOnly||(current.provider!=='pi'&&current.provider!=='local-openai')||!requiresMemoryCheckpoint(current.memoryCheckpoint))throw new HarnessError('MEMORY_CHECKPOINT_OWNER','The native checkpoint has no current conversation owner.');choose(current.modelId,request.sessionPath,current.accountId);};
    return routeMemoryCheckpoint(request,{adapterId:current.provider==='local-openai'?'local-openai':'pi',ctx:current.ctx,sessionPath:request.sessionPath,modelId:current.modelId,accountId:current.accountId},callbacks?.onMemoryCheckpoint,check);
   },
  });adapters.add(adapter);return adapter;
 }
 function pair(account:ConnectionAccount|null):Pair {
  active();const id=account?.id??null,dataDir=account?accountProfileRoot(root,account):root,cached=pairs.get(id);
  if(cached){if(cached.root!==dataDir)throw new HarnessError('ACCOUNT_PROVIDER_MISMATCH','This saved account changed providers.');return cached;}
  const created:Pair={root:dataDir,pi:createAdapter('pi',dataDir),official:createAdapter('official',dataDir)};
  pairs.set(id,created);return created;
 }
 function adapterFor(value:Pair,kind:'pi'|'official'):RuntimeAdapter {return value[kind]??=createAdapter(kind,value.root);}
 pair(null);
 function resolveAccount(id:string|null|undefined):ConnectionAccount|null {
  active();if(id===undefined||id===null)return null;const saved=options.accounts?.get(id);if(!saved||saved.id!==id||!isConnectionProviderId(saved.providerId))throw new HarnessError('ACCOUNT_NOT_FOUND','Choose a saved subscription account.');
  accountProfileRoot(root,saved);return {...saved};
 }
 function available(providerId:string,accountId:string|null):void {if(isConnectionProviderId(providerId)&&options.accounts?.isSigningIn?.(providerId,accountId))throw new HarnessError('ACCOUNT_SIGNING_IN','Wait for account sign-in to finish before starting work.');}
 function providerForSession(path:string,selected:Pair):Provider {
  if(!isAbsolute(path))throw new HarnessError('RUNTIME_SESSION_INVALID','The session path must belong to this harness profile.');
  const part=relative(selected.root,resolve(path));if(part===''||part==='..'||part.startsWith('..'+sep)||isAbsolute(part))throw new HarnessError('RUNTIME_SESSION_INVALID','The session path must belong to this harness profile.');
  const pieces=part.split(sep);if(pieces[0]?.toLowerCase()==='accounts')throw new HarnessError('RUNTIME_SESSION_INVALID','The session belongs to another account profile.');
  if(pieces[0]?.toLowerCase()!=='official')return 'pi';if(isOfficialRuntimeProviderId(pieces[1]))return pieces[1];throw new HarnessError('RUNTIME_SESSION_INVALID','The official session provider is unknown.');
 }
 function choose(modelId:string,sessionPath:string|null,accountId?:string|null):Selection {
  const provider=options.purpose==='context-auxiliary'?'pi':providerForModel(modelId),providerId=modelId.split('/')[0],account=resolveAccount(accountId);
  if(provider!=='pi'&&!isConnectionProviderId(provider))throw new HarnessError('RUNTIME_PROVIDER_UNAVAILABLE','This official runtime is not yet available.');
  if(account&&account.providerId!==providerId)throw new HarnessError('ACCOUNT_PROVIDER_MISMATCH','This account belongs to another provider.');available(providerId,account?.id??null);
  const selected=pair(account);
  if(sessionPath&&providerForSession(sessionPath,selected)!==provider)throw new HarnessError('RUNTIME_SESSION_MISMATCH','This session belongs to another runtime. Start a new thread to change runtimes.');
  return {provider,adapter:adapterFor(selected,provider==='pi'?'pi':'official'),modelId,accountId:account?.id??null};
 }
 function reserve(ctx:RunContext,selected:Selection,memoryCheckpoint?:StartRun['memoryCheckpoint']):Owner {
  if(requiresMemoryCheckpoint(memoryCheckpoint)&&((selected.provider!=='pi'&&selected.provider!=='local-openai')||modelOnly||!callbacks?.onMemoryCheckpoint))throw new HarnessError('MEMORY_CHECKPOINT_UNSUPPORTED','This native adapter cannot enforce required memory checkpoints.');
  active();if(!callbacks)throw new HarnessError('RUNTIME_NOT_CONFIGURED','The runtime is not configured.');const providerId=selected.modelId.split('/')[0];available(providerId,selected.accountId);if(retirements.has(selected.adapter))throw new HarnessError('RUNTIME_BUSY','The selected native runtime is closing.');if(owners.size)throw new HarnessError('RUNTIME_BUSY','Another run still owns the runtime.');
  const lease=isConnectionProviderId(providerId)?options.accounts?.claimUse?.(providerId,selected.accountId):undefined;
  const current:Owner={...selected,ctx:{...ctx},closed:false,lease,memoryCheckpoint};owners.set(key(ctx),current);return current;
 }
 async function retire(adapter:RuntimeAdapter,provenCorruption=false):Promise<boolean> {
  const existing=retirements.get(adapter);if(existing)return existing;
  if(disposed)return true;
  const affected=[...owners.values()].filter(current=>current.adapter===adapter);
  if(!provenCorruption&&affected.length)return false;
  const retirement=(async()=>{
   for(const current of affected)current.closed=true;
   await adapter.dispose();
   // A completed retirement invalidates only the slot it owned.
   adapters.delete(adapter);
   for(const value of pairs.values()){if(value.pi===adapter)value.pi=undefined;if(value.official===adapter)value.official=undefined;}
   for(const current of affected){releaseOwner(current);if(!disposed)callbacks?.onEvent({...current.ctx,type:'error',message:'The subscription runtime closed after discovery failed. Resume the task to continue.'});}
   return true;
  })();
  retirements.set(adapter,retirement);
  const complete=()=>{if(retirements.get(adapter)===retirement)retirements.delete(adapter);};
  void retirement.then(complete,complete);
  return retirement;
 }
 async function probe<T>(adapter:RuntimeAdapter,providerIds:readonly ConnectionProviderId[],accountId:string|null,action:(providers:readonly ConnectionProviderId[])=>Promise<T>,shouldRetire:()=>boolean=()=>false):Promise<T> {
  const leases:AccountUseLease[]=[],scoped=accountId!==null||providerIds.length===1;
  let released=false;
  const release=()=>{if(released)return;released=true;for(const lease of leases){if(probes.get(lease.id)?.lease!==lease)continue;options.accounts?.releaseUse?.(lease);probes.delete(lease.id);}};
  // A scoped query must still fail on a signing-in provider; a broad probe
  // skips it instead, so one sign-in never blocks a healthy sibling's models.
  const effective:ConnectionProviderId[]=[];
  try{for(const providerId of providerIds){if(!scoped&&isConnectionProviderId(providerId)&&options.accounts?.isSigningIn?.(providerId,null))continue;available(providerId,accountId);effective.push(providerId);const lease=options.accounts?.claimUse?.(providerId,accountId);if(lease){leases.push(lease);probes.set(lease.id,{adapter,lease});}}}catch(error){release();throw error;}
  let teardownConfirmed=true;
  try{
   try{return await action(effective);}
   catch(error){
    const code=(error as {code?:unknown})?.code,provenCorruption=code==='PI_DISPOSED'||code==='OFFICIAL_DISPOSED';
    if(provenCorruption||shouldRetire()){
     try{await retire(adapter,provenCorruption);}
     catch(retirementError){teardownConfirmed=false;throw retirementError;}
    }
    throw error;
   }
  }finally{if(teardownConfirmed)release();}
 }
 function probeProviders(account:ConnectionAccount|null,official:boolean):ConnectionProviderId[] {return account?[account.providerId]:(official?OFFICIAL_RUNTIME_PROVIDER_IDS:SUBSCRIPTION_PROVIDER_IDS).filter(isConnectionProviderId);}
 return {
  configure(value){active();callbacks=value;},
  async models(query){
   active();const account=resolveAccount(query?.accountId),selected=pair(account);
   const providerId=query?.providerId;
   if(providerId&&(!isConnectionProviderId(providerId)||account&&account.providerId!==providerId))throw new HarnessError('ACCOUNT_PROVIDER_MISMATCH','This catalog belongs to another provider.');
   if(account)available(account.providerId,account.id);
   const scopedProvider=providerId??account?.providerId;
   const targets:('pi'|'official')[]=scopedProvider?[isOfficialRuntimeProviderId(scopedProvider)?'official':'pi']:['pi','official'];
   const refresh=query?.refresh;
   const results=await withAccountProfile(root,account,async()=>{active();if(account)available(account.providerId,account.id);return Promise.allSettled(targets.map(async kind=>{const adapter=adapterFor(selected,kind),requested=providerId?[providerId]:probeProviders(account,kind==='official');let wholeAdapter=false;return probe(adapter,requested,account?.id??null,async effective=>{
    try{
     if(providerId)return await adapter.models({refresh,providerId});
     // No provider skipped: keep ordinary whole-adapter discovery so its
     // catalog cache warms and failures keep their all-or-nothing semantics.
     if(effective.length===requested.length){wholeAdapter=true;return await adapter.models(refresh===undefined?undefined:{refresh});}
     // Even cold discovery must not reach a profile that is still signing in:
     // discover each leased provider on its own. Pi reports a disconnected
     // provider per query; keep the others instead of retiring the adapter.
     let authErrors=0;
     const lists=await Promise.all(effective.map(id=>adapter.models({refresh,providerId:id}).then(models=>models.filter(model=>model.provider===id&&model.id.startsWith(id+'/'))).catch(error=>{
      if((error as {code?:unknown})?.code==='PI_AUTH_REQUIRED'){authErrors++;return [];}
      throw error;
     })));
     // Every probeable provider disconnected: keep the probe rejected so the
     // caller reports sign-in guidance instead of an empty catalog.
     if(authErrors&&authErrors===effective.length)throw new HarnessError('PI_AUTH_REQUIRED','No signed-in subscription runtime is available.');
     return lists.flat();
    }
    catch(error){
     // Pi reports missing credentials only after its discovery worker has closed; other legacy runs keep their adapter.
     if(providerId&&(error as {code?:unknown})?.code==='PI_AUTH_REQUIRED')return [];
     throw error;
    }
   },()=>wholeAdapter);}));});active();
   if(account){const current=resolveAccount(account.id);if(current?.providerId!==account.providerId)throw new HarnessError('ACCOUNT_PROVIDER_MISMATCH','This account changed during model discovery.');available(account.providerId,account.id);}
   const models=results.flatMap(result=>result.status==='fulfilled'?result.value:[]).filter(model=>{
    const provider=providerForModel(model.id),providerId=model.id.split('/')[0];
    return (provider==='pi'||isConnectionProviderId(provider))&&(!query?.providerId||(model.provider===query.providerId&&providerId===query.providerId))&&(!isOfficialRuntimeProviderId(model.provider)||isConnectionProviderId(model.provider))&&(!account||(model.provider===account.providerId&&providerId===account.providerId))&&!(isConnectionProviderId(providerId)&&options.accounts?.isSigningIn?.(providerId,account?.id??null));
   });
   if(!models.length&&results.some(result=>result.status==='rejected'))throw new HarnessError('AI_AUTH_REQUIRED','No signed-in subscription runtime is available. Connect a provider in Settings and refresh models.');return models;
  },
  async invalidateModels(query){
   active();
   const targets=query?.accountId===undefined?[...pairs.values()]:[pairs.get(query.accountId)].filter((value):value is Pair=>Boolean(value));
   await Promise.all(targets.flatMap(value=>query?.providerId?[isOfficialRuntimeProviderId(query.providerId)?value.official:value.pi]:[value.pi,value.official]).map(adapter=>query?.providerId?adapter?.invalidateModels?.({providerId:query.providerId}):adapter?.invalidateModels?.()));
  },
  async start(input:StartRun){if(modelOnly)assertModelOnlyInput(input,options.purpose);const captured=structuredClone(input),selected=reserve(captured,choose(captured.modelId,captured.sessionPath,captured.accountId),captured.memoryCheckpoint),account=resolveAccount(selected.accountId);try{await withAccountProfile(root,account,async()=>{owner(captured,selected.adapter);available(captured.modelId.split('/')[0],selected.accountId);await selected.adapter.start(captured);},undefined,captured.threadId);}catch(error){await close(selected);throw error;}},
  async followUp(input){active();if(options.purpose==='memory-extraction')throw new HarnessError('MEMORY_EXTRACTION_SESSION_UNSUPPORTED','Memory extraction cannot continue a conversation.');if(options.purpose==='prediction')throw new HarnessError('PREDICTION_SESSION_UNSUPPORTED','Predictions cannot continue a conversation.');if(options.purpose==='context-auxiliary')throw new HarnessError('CONTEXT_AUXILIARY_SESSION_UNSUPPORTED','Context auxiliary work cannot continue a conversation.');if(options.purpose==='composer-enhance')throw new HarnessError('ENHANCE_SESSION_UNSUPPORTED','Composer enhancement cannot continue a conversation.');if(modelOnly)assertModelOnlyInput(input,options.purpose);const captured={...input},current=owners.get(key(captured));if(!current)throw new HarnessError('STALE_RUN','Start or resume this task under fresh run authority.');if(current.accountId!==(captured.accountId??null))throw new HarnessError('RUNTIME_ACCOUNT_MISMATCH','This run belongs to another account.');if(!sameMemoryCheckpointRequirement(captured.memoryCheckpoint,current.memoryCheckpoint))throw new HarnessError('MEMORY_CHECKPOINT_OWNER','Follow-up changed the captured checkpoint requirement.');if(current.modelId!==captured.modelId)throw new HarnessError('RUNTIME_MODEL_MISMATCH','Stop the active run before changing models.');choose(captured.modelId,captured.sessionPath,captured.accountId);const account=resolveAccount(current.accountId);await withAccountProfile(root,account,async()=>{owner(captured,current.adapter);available(captured.modelId.split('/')[0],current.accountId);await current.adapter.followUp(captured);},undefined,captured.threadId);},
  async cancel(ctx){const current=owners.get(key(ctx));if(current)await close(current);},
  async compact(ctx,sessionPath,modelId,accountId,memoryCheckpoint){if(options.purpose==='memory-extraction')throw new HarnessError('MEMORY_EXTRACTION_SESSION_UNSUPPORTED','Memory extraction cannot compact conversations.');if(options.purpose==='prediction')throw new HarnessError('PREDICTION_SESSION_UNSUPPORTED','Predictions cannot compact conversations.');if(options.purpose==='context-auxiliary')throw new HarnessError('CONTEXT_AUXILIARY_SESSION_UNSUPPORTED','Context auxiliary work cannot compact conversations.');if(options.purpose==='composer-enhance')throw new HarnessError('ENHANCE_SESSION_UNSUPPORTED','Composer enhancement cannot compact conversations.');const selected=reserve(ctx,choose(modelId,sessionPath,accountId),memoryCheckpoint),account=resolveAccount(selected.accountId);try{await withAccountProfile(root,account,async()=>{owner(ctx,selected.adapter);available(modelId.split('/')[0],selected.accountId);if(memoryCheckpoint!==undefined)await selected.adapter.compact(ctx,sessionPath,modelId,selected.accountId,memoryCheckpoint);else await selected.adapter.compact(ctx,sessionPath,modelId);},undefined,ctx.threadId);}catch(error){await close(selected);throw error;}},
  async history(sessionPath,accountId){active();if(options.purpose==='memory-extraction')throw new HarnessError('MEMORY_EXTRACTION_SESSION_UNSUPPORTED','Memory extraction cannot read conversations.');if(options.purpose==='prediction')throw new HarnessError('PREDICTION_SESSION_UNSUPPORTED','Predictions cannot read conversations.');if(options.purpose==='context-auxiliary')throw new HarnessError('CONTEXT_AUXILIARY_SESSION_UNSUPPORTED','Context auxiliary work cannot read conversations.');if(options.purpose==='composer-enhance')throw new HarnessError('ENHANCE_SESSION_UNSUPPORTED','Composer enhancement cannot read conversations.');const account=resolveAccount(accountId),selected=pair(account),provider=providerForSession(sessionPath,selected);if(account&&isOfficialRuntimeProviderId(account.providerId)&&provider!==account.providerId)throw new HarnessError('RUNTIME_SESSION_MISMATCH','This session belongs to another provider.');if(account&&!isOfficialRuntimeProviderId(account.providerId)&&provider!=='pi')throw new HarnessError('RUNTIME_SESSION_MISMATCH','This session belongs to another provider.');return withAccountProfile(root,account,async()=>{active();const adapter=adapterFor(selected,provider==='pi'?'pi':'official');return probe(adapter,account?[account.providerId]:provider==='pi'?probeProviders(null,false):[provider],account?.id??null,()=>adapter.history(sessionPath));});},
  dispose(){
   if(disposing)return disposing;disposed=true;for(const current of owners.values())current.closed=true;
   return disposing=Promise.resolve().then(async()=>{
    const values=[...adapters],results=await Promise.allSettled(values.map(adapter=>retirements.get(adapter)??adapter.dispose()));
    results.forEach((result,index)=>{if(result.status==='fulfilled'){for(const current of owners.values())if(current.adapter===values[index])releaseOwner(current);for(const [id,probe]of probes)if(probe.adapter===values[index]){options.accounts?.releaseUse?.(probe.lease);probes.delete(id);}}});
    const failures=results.flatMap(result=>result.status==='rejected'?[result.reason]:[]);if(failures.length)throw new AggregateError(failures,'Could not close every runtime.');
   }).catch(error=>{disposing=undefined;throw error;});
  },
 };
}
