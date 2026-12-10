import {HarnessError} from '../contracts/index.ts';
import {hasCurrentPlatformProof,selectBackend,type ExecutionBackend} from '../core/execution-policy.ts';
import {processEnvironment} from '../capabilities/process.ts';
import {
 WORKER_DRAIN_SETTLE_MS,WORKER_HANDSHAKE_DEADLINE_MS,WORKER_REQUEST_DEADLINE_MS,WORKER_SHUTDOWN_GRACE_MS,
 pluginLeaseV1Schema,pluginManifestV2Schema,
 type ExtensionViewV1,type PluginLeaseState,type PluginLeaseV1,type PluginManifestV2,
} from '../contracts/plugin-worker.ts';
import type {PluginManifest} from './contracts.ts';
import type {WorkerLauncher,WorkerTransport} from './worker-transport.ts';
import {IsolatedWorkerSession,terminateOnce} from './isolated-worker-session.ts';
export {IsolatedWorkerSession} from './isolated-worker-session.ts';
export {assertWritableNamespaceDisjoint,createBackendWorkerLauncher,createSpawnWorkerLauncher} from './worker-transport.ts';
export type {BackendWorkerOptions,SpawnWorkerOptions,WorkerExit,WorkerLauncher,WorkerTransport} from './worker-transport.ts';
export {encodeWorkerFrame,WorkerFrameDecoder} from './worker-frame.ts';

// M13 isolated extension lane. A worker is a separate owned process talking
// WorkerFrameV1 over private host-created pipes; it is never handed a Store,
// credential manager, native runtime object or generic command client, and a
// frame cannot carry one. Registration is leased to the worker generation:
// revoking the lease revokes every tool and UI contribution at once. The lane
// activates only behind plugins.isolatedV1 with exactly one installed,
// independently approved M03 backend holding a current-platform PASS proof;
// without one the activation path fails closed with a recorded hold.

/* ------------------------------------------------------------------ */
/* IsolatedExtensionHost â€” host-owned leases over worker generations.    */
/* ------------------------------------------------------------------ */

/** Host-side state of one registered isolated extension: its verified V2
 * manifest and directories, owner scopes, the current lease and worker
 * session, a blocking hold code, whether private data is retained, the
 * in-flight stop, and an admitted but not-yet-published STARTING generation. */
export interface IsolatedExtensionRecord{
 manifest:PluginManifestV2;
 packageDir:string;
 dataDir:string;
 ownerScopes:string[];
 lease:PluginLeaseV1|null;
 session:IsolatedWorkerSession|null;
 blocked:string|null;
 retainedData:boolean;
 stopping:Promise<'stopped'|'unconfirmed'>|null;
 /** Admitted STARTING generation, tracked from admission until its launch and
  * handshake settle. Stop revokes it and fences replacement on its outcome. */
 starting?:StartingGeneration|null;
}

/** A STARTING generation tracked from admission until its launch and
 * handshake settle, so Stop can fence replacement on the outcome. */
interface StartingGeneration{
 lease:PluginLeaseV1;
 /** Resolves (never rejects) once the launch/handshake path has finished and
  * any late worker was cleaned up; carries whether exit was confirmed. */
 settled:Promise<'stopped'|'unconfirmed'>;
}

/** Host wiring the isolated lane runs under: the feature flag, the approved
 * backend id and installed backends for the admission gate, plus optional
 * drain/shutdown/handshake bounds. */
export interface IsolatedHostOptions{
 enabled:()=>boolean;
 approvedBackendId:()=>string|null|undefined;
 backends:()=>readonly ExecutionBackend[];
 /** Development/test transport seam. In production wiring this is never
  * reached: activation launches only through the launcher returned by
  * productionLauncher. */
 launcher:WorkerLauncher;
 /** Production binding: the worker launcher confined by the selected
  * backend's launch(), or undefined when no approved backend-bound
  * launcher exists. When wired, activation holds
  * HOLD_BACKEND_LAUNCH_BINDING unless it returns a launcher for the
  * selected backend â€” backend metadata alone never promotes the
  * development/test transport. */
 productionLauncher?:(backend:ExecutionBackend)=>WorkerLauncher|undefined;
 /** Explicit development/test-only opt-in for the unconfined transport seam.
  * Production wiring never sets this; without it, the absence of a backend-bound
  * production launcher fails closed instead of promoting the test transport. */
 allowUnconfinedLauncher?:boolean;
 /** Live approval fence of the composed backend: checked synchronously at
  * admission and before and after every dispatch (APPROVAL_LAPSED). */
 currentness?:{assertCurrent():void};
 drainSettleMs?:number;
 shutdownGraceMs?:number;
 handshakeDeadlineMs?:number;
 /** Per-operation deadline for worker requests; defaults to
  * WORKER_REQUEST_DEADLINE_MS. */
 requestDeadlineMs?:number;
}

/** Outcome of an update attempt: `UPDATED` with the new generation's lease;
 * `MIGRATION_PLAN_REQUIRED` when the update needs a migration (always blocked
 * on this host); `BLOCKED` when the admission gate held; or `UNKNOWN` when
 * the old generation could not be confirmed stopped or the new one failed
 * after the record was restored. */
export type UpdateResult=
 |{status:'UPDATED';lease:PluginLeaseV1}
 |{status:'MIGRATION_PLAN_REQUIRED'}
 |{status:'BLOCKED';reason:string}
 |{status:'UNKNOWN';reason:string};

const declaredOperations=(manifest:PluginManifestV2)=>new Set([...manifest.toolSchemas.map(tool=>tool.name),...Object.values(manifest.lifecycle??{}).filter((value):value is string=>Boolean(value))]);

/** Host-owned leases over worker generations. Registration is leased to one
 * generation: revoking the lease revokes every tool and UI contribution at
 * once. Activation only proceeds behind the feature flag with exactly one
 * installed, independently approved M03 backend holding a current-platform
 * PASS proof â€” otherwise it fails closed with a recorded hold. A generation
 * whose stop was never confirmed stays UNKNOWN and fences the namespace. */
export class IsolatedExtensionHost{
 private readonly records=new Map<string,IsolatedExtensionRecord>();
 private readonly generations=new Map<string,number>();
 private backendRevocation:'CONFIRMED'|'UNKNOWN'|null=null;
 private readonly drainSettleMs:number;
 private readonly shutdownGraceMs:number;
 private readonly handshakeDeadlineMs:number;
 private readonly requestDeadlineMs:number;
 constructor(private readonly options:IsolatedHostOptions){
  this.drainSettleMs=options.drainSettleMs??WORKER_DRAIN_SETTLE_MS;
  this.shutdownGraceMs=options.shutdownGraceMs??WORKER_SHUTDOWN_GRACE_MS;
  this.handshakeDeadlineMs=options.handshakeDeadlineMs??WORKER_HANDSHAKE_DEADLINE_MS;
  this.requestDeadlineMs=options.requestDeadlineMs??WORKER_REQUEST_DEADLINE_MS;
 }

 private nextGeneration(pluginId:string):number{const generation=(this.generations.get(pluginId)??0)+1;this.generations.set(pluginId,generation);return generation;}

 /** Admission gate: flag on, exactly one installed approved backend with a
  * current-platform PASS proof, and â€” when production wiring declares
  * productionLauncher â€” a worker launcher bound to that backend's confined
  * launch. Zero or ambiguous identities hold; the gate never resolves the
  * ambiguity itself and never falls back. */
 private admission():{ok:true;launcher:WorkerLauncher}|{ok:false;hold:string;reason:string}{
  if(!this.options.enabled())return{ok:false,hold:'ACTIVATION_DISABLED',reason:'The isolated extension lane is disabled on this host.'};
  try{this.options.currentness?.assertCurrent();}catch(cause){const reason=cause instanceof Error?cause.message:'The backend approval lapsed.';return{ok:false,hold:'APPROVAL_LAPSED',reason:this.backendRevocation==='UNKNOWN'?`${reason} Cleanup of confined backend launches after revocation is UNKNOWN; the backend stays fenced.`:reason};}
  const selection=selectBackend(this.options.approvedBackendId(),this.options.backends());
  if(selection.status!=='SELECTED')return{ok:false,hold:'HOLD_BACKEND_SELECTION',reason:selection.reason};
  if(!hasCurrentPlatformProof(selection.backend))return{ok:false,hold:'HOLD_PLATFORM_PROOF',reason:'The approved backend has no PASS platform proof for this host platform.'};
  if(this.options.productionLauncher){
   const bound=this.options.productionLauncher(selection.backend);
   if(!bound)return{ok:false,hold:'HOLD_BACKEND_LAUNCH_BINDING',reason:'No worker launcher is bound to the approved backend\u2019s confined launch; the development/test transport is never a production binding.'};
   return{ok:true,launcher:bound};
  }
  if(this.options.allowUnconfinedLauncher===true)return{ok:true,launcher:this.options.launcher};
  return{ok:false,hold:'HOLD_BACKEND_LAUNCH_BINDING',reason:'No production worker launcher is wired; the development/test transport requires explicit test-only opt-in.'};
 }

 /** Register an installed, already-verified package for the isolated lane. No
  * archive, upload, download or install script is admitted here. */
 register(manifest:unknown,dirs:{packageDir:string;dataDir:string},ownerScopes:string[]=[]):IsolatedExtensionRecord{
  const parsed=pluginManifestV2Schema.parse(manifest);
  const existing=this.records.get(parsed.pluginId);if(existing)return existing;
  const record:IsolatedExtensionRecord={manifest:parsed,packageDir:dirs.packageDir,dataDir:dirs.dataDir,ownerScopes,lease:null,session:null,blocked:null,retainedData:true,stopping:null};
  this.records.set(parsed.pluginId,record);return record;
 }

 private bind(record:IsolatedExtensionRecord,session:IsolatedWorkerSession,lease:PluginLeaseV1):void{
  // Keep the closed session attached until its transport cleanup is confirmed:
  // process/container teardown is separate evidence from process exit.
  session.onClosed=()=>{if(record.lease===lease&&lease.state==='ACTIVE')lease.state='FAILED';};
 }

/** Launch the next generation for a registered plug-in and move its lease
 * STARTINGâ†’ACTIVE once the worker handshake echoes the bound identity and
 * advertises only manifest-declared operations. Throws NOT_FOUND,
 * INVALID_STATE when a writable generation exists, the admission hold code
 * (ACTIVATION_DISABLED, HOLD_BACKEND_SELECTION, HOLD_PLATFORM_PROOF,
 * HOLD_BACKEND_LAUNCH_BINDING), or ACTIVATION_FAILED/protocol errors â€” a
 * start-up with unconfirmed cleanup leaves the lease UNKNOWN, never STOPPED. */
 async activate(pluginId:string):Promise<PluginLeaseV1>{
  const record=this.records.get(pluginId);if(!record)throw new HarnessError('NOT_FOUND','The isolated extension is not registered.');
  if(record.lease&&['STARTING','ACTIVE','DRAINING','UNKNOWN'].includes(record.lease.state))throw new HarnessError('INVALID_STATE','The isolated extension already has a writable generation.');
  const failedLease=record.lease?.state==='FAILED'?record.lease:null;
  if(failedLease&&record.session){
   const cleanup=await this.stop(record);
   if(cleanup!=='stopped')throw new HarnessError('INVALID_STATE','The failed isolated extension cleanup could not be confirmed.');
   if(record.lease!==failedLease&&record.lease&&['STARTING','ACTIVE','DRAINING','UNKNOWN'].includes(record.lease.state))throw new HarnessError('INVALID_STATE','The isolated extension already has a writable generation.');
  }
  const gate=this.admission();
  if(!gate.ok){record.blocked=gate.hold;throw new HarnessError(gate.hold,gate.reason);}
  const generation=this.nextGeneration(pluginId);record.blocked=null;
  const lease:PluginLeaseV1=pluginLeaseV1Schema.parse({pluginId:record.manifest.pluginId,version:record.manifest.version,generation,ownerScopes:record.ownerScopes,activeCalls:[],registrations:[],state:'STARTING'});
  record.lease=lease;
  let markSettled!:(outcome:'stopped'|'unconfirmed')=>void;
  const starting:StartingGeneration={lease,settled:new Promise(resolve=>{markSettled=resolve;})};
  record.starting=starting;
  const revoked=()=>lease.state!=='STARTING';
  let transport:WorkerTransport|undefined;
  let owned:IsolatedWorkerSession|undefined;
  let cleanup:'stopped'|'unconfirmed'='stopped';
  try{
   transport=await gate.launcher.launch({packageDir:record.packageDir,dataDir:record.dataDir,generation,env:processEnvironment()});
   // Stop may have revoked this generation while the launch was in flight:
   // the late worker is cleaned up by the single owner below and never
   // connected or published.
   if(revoked())throw new HarnessError('INVALID_STATE','The isolated extension lease was revoked during activation.');
   const {session,ready}=await IsolatedWorkerSession.connect(transport,{pluginId:record.manifest.pluginId,packageDigest:record.manifest.packageDigest,dataNamespace:record.manifest.dataNamespace,generation},this.handshakeDeadlineMs,this.requestDeadlineMs);
   owned=session;
   // A worker claim is never permission: only operations the manifest
   // declared may register; anything else is a protocol violation.
   const declared=declaredOperations(record.manifest);
   for(const operation of ready.operations)if(!declared.has(operation))throw new HarnessError('PROTOCOL_VIOLATION','The isolated extension claimed an undeclared operation.');
   // A concurrent drain/disable may have revoked this lease while the
   // handshake was in-flight; never publish ACTIVE over a revoked lease.
   if(revoked())throw new HarnessError('INVALID_STATE','The isolated extension lease was revoked during activation.');
   record.session=session;this.bind(record,session,lease);
   lease.state='ACTIVE';
   // Callable tools are the intersection of the manifest's declared tools and
   // the operations the worker validly advertised in READY. A declared tool the
   // worker did not advertise is never callable; UI semantics stay manifest-bound.
   const advertised=new Set(ready.operations);
   lease.registrations=[...record.manifest.toolSchemas.filter(tool=>advertised.has(tool.name)).map(tool=>({kind:'tool' as const,id:tool.name})),...(record.manifest.declaredCapabilities.includes('ui.contribute')?[{kind:'ui' as const,id:'catalog-frame'}]:[])];
   return structuredClone(lease);
  }catch(cause){
   const code=cause instanceof HarnessError?cause.code:'ACTIVATION_FAILED';
   // Diagnostics are recorded before any state mutation. A revoked startup
   // is Stop's outcome, not a failure, so it records a diagnostic only when
   // its cleanup is unconfirmed.
   if(!revoked())record.blocked=code;
   // Exactly one cleanup outcome per admitted startup. Lower layers share the
   // same termination attempt (terminateOnce), so nothing is repeated.
   if(transport)cleanup=owned?await owned.shutdown(this.shutdownGraceMs).catch(()=>'unconfirmed' as const):(await terminateOnce(transport))?'stopped':'unconfirmed';
   else if(code==='CLEANUP_FAILED')cleanup='unconfirmed';
   if(cleanup==='unconfirmed'){
    // Never report Stopped or free the writable namespace for a worker whose
    // exit was not proven.
    record.blocked=code;record.session=null;lease.state='UNKNOWN';
   }else if(lease.state==='STARTING')lease.state='FAILED';
   throw cause;
  }finally{
   if(record.starting===starting)record.starting=null;
   markSettled(cleanup);
  }
 }

/** Invoke a registered tool on the ACTIVE generation. Host mediation only
 * allows operations present on the lease's tool registrations; throws
 * UNAVAILABLE or GENERATION_STALE when the generation changed mid-call. */
 async dispatch(pluginId:string,operation:string,input:unknown,signal?:AbortSignal):Promise<unknown>{
  const record=this.records.get(pluginId);
  if(!record||!record.lease||record.lease.state!=='ACTIVE'||!record.session?.isOpen)throw new HarnessError('UNAVAILABLE','The isolated extension is unavailable.');
  // Host mediation: only a registered tool lease may be invoked. A plug-in
  // cannot grant itself a missing tool or promote a hidden schema.
  if(!record.lease.registrations.some(registration=>registration.kind==='tool'&&registration.id===operation))throw new HarnessError('UNAVAILABLE','This plug-in operation is unavailable.');
  const generation=record.lease.generation,session=record.session;
  this.assertApproval();
  const result=await session.request(operation,input,signal);
  // A response that raced a lapse is never returned.
  this.assertApproval();
  if(!record.lease||record.lease.state!=='ACTIVE'||record.lease.generation!==generation)throw new HarnessError('GENERATION_STALE','The isolated extension generation changed during the call.');
  return result;
 }

 private assertApproval():void{
  try{this.options.currentness?.assertCurrent();}catch(cause){throw cause instanceof HarnessError?cause:new HarnessError('APPROVAL_LAPSED','The backend approval lapsed.');}
 }

/** Approval lapse: revoke every lease at once, cancel in-flight calls (no
 * drain), give each owned generation a short SHUTDOWN grace, then terminate it
 * through terminateOnce. Stores and data directories are kept. A generation
 * whose cleanup is unconfirmed stays UNKNOWN; admission stays held
 * (APPROVAL_LAPSED) until a recomposed host verifies a fresh statement. */
 /** Records the shared backend's revocation outcome; UNKNOWN is sticky and
  * reported on the APPROVAL_LAPSED hold. */
 noteBackendRevocation(outcome:'CONFIRMED'|'UNKNOWN'):void{if(this.backendRevocation!=='UNKNOWN')this.backendRevocation=outcome;}
 get revocationCleanup():'CONFIRMED'|'UNKNOWN'|null{return this.backendRevocation;}

 async revokeAll():Promise<{stopped:number;unknown:number}>{
  const outcomes=await Promise.all([...this.records.values()].map(record=>this.stop(record,true)));
  return{stopped:outcomes.filter(outcome=>outcome==='stopped').length,unknown:outcomes.filter(outcome=>outcome!=='stopped').length};
 }

 private stop(record:IsolatedExtensionRecord,immediate=false):Promise<'stopped'|'unconfirmed'>{
  if(record.stopping)return record.stopping;
  const lease=record.lease,session=record.session,starting=record.starting;
  if(!lease||lease.state==='STOPPED')return Promise.resolve('stopped');
  if(lease.state==='FAILED'&&!session)return Promise.resolve('stopped');
  // UNKNOWN with no session left to confirm: cleanup was never proven, so a
  // repeated Stop must not report Stopped or unfence the namespace.
  if(lease.state==='UNKNOWN'&&!session)return Promise.resolve('unconfirmed');
  record.stopping=(async()=>{
   // Registrations are revoked before calls are cancelled or settled.
   if(lease.state==='ACTIVE'||lease.state==='STARTING'||lease.state==='DRAINING')lease.state='DRAINING';
   lease.registrations=[];
   if(starting&&starting.lease===lease){
    // Admitted but not yet published: wait, bounded, for the in-flight launch
    // and handshake to settle and clean up. Never report Stopped, and never
    // let a replacement start, until the late worker's exit is confirmed.
    const bound=this.handshakeDeadlineMs+this.shutdownGraceMs+this.drainSettleMs;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const outcome=await Promise.race([starting.settled,new Promise<'unconfirmed'>(resolve=>{timer=setTimeout(()=>resolve('unconfirmed'),bound);})]);
    if(timer)clearTimeout(timer);
    if(outcome==='stopped'&&!record.session){lease.state='STOPPED';return'stopped';}
    lease.state='UNKNOWN';record.session=null;return'unconfirmed';
   }
   if(lease.state==='FAILED'){
    const confirmed=session?await session.confirmCleanup():true;
    if(confirmed){record.session=null;return'stopped';}
    lease.state='UNKNOWN';record.session=null;return'unconfirmed';
   }
   if(session&&!immediate)await session.drain(this.drainSettleMs);
   const shutdown=session?await session.shutdown(immediate?Math.min(this.shutdownGraceMs,1_000):this.shutdownGraceMs):'stopped';
   if(shutdown==='stopped'){lease.state='STOPPED';record.session=null;return'stopped';}
   // Cleanup is uncertain: never report Stopped and never start a
   // replacement with an overlapping writable namespace.
   lease.state='UNKNOWN';record.session=null;return'unconfirmed';
  })().finally(()=>{record.stopping=null;});
  return record.stopping;
 }

/** Revoke the lease, drain, and stop the worker. Returns the resulting lease
 * state â€” STOPPED only when exit was confirmed; UNKNOWN means cleanup was
 * never proven and the namespace stays fenced. Throws NOT_FOUND. */
 async disable(pluginId:string):Promise<PluginLeaseState>{
  const record=this.records.get(pluginId);if(!record)throw new HarnessError('NOT_FOUND','The isolated extension is not registered.');
  await this.stop(record);
  return record.lease?.state??'STOPPED';
 }

/** Replace a registered plug-in's generation. A migration-needing update is
 * always MIGRATION_PLAN_REQUIRED on this host. Otherwise the old generation
 * must stop confirmed before the new one activates; its record is restored on
 * activation failure. Throws NOT_FOUND or INVALID_INPUT on a mismatched
 * manifest identity. */
 async update(pluginId:string,next:{manifest:unknown;packageDir:string;dataDir:string;requiresMigration?:boolean;migrationPlan?:unknown}):Promise<UpdateResult>{
  const record=this.records.get(pluginId);if(!record)throw new HarnessError('NOT_FOUND','The isolated extension is not registered.');
  const manifest=pluginManifestV2Schema.parse(next.manifest);
  if(manifest.pluginId!==record.manifest.pluginId)throw new HarnessError('INVALID_INPUT','The updated manifest does not match the installed plug-in.');
  if(next.requiresMigration){
   // Fail closed: no verified migration execution/validation path exists on
   // this host, so a migration-needing update stays blocked even when the
   // supplied contract is complete. Old package and data stay untouched; the
   // contract is only ever validated here, never executed.
   return{status:'MIGRATION_PLAN_REQUIRED'};
  }
  const gate=this.admission();if(!gate.ok){record.blocked=gate.hold;return{status:'BLOCKED',reason:gate.hold};}
  const stopped=await this.stop(record);
  if(stopped!=='stopped')return{status:'UNKNOWN',reason:'The previous generation could not be confirmed stopped; no new writable generation was started.'};
  const previous={manifest:record.manifest,packageDir:record.packageDir,dataDir:record.dataDir};
  record.manifest=manifest;record.packageDir=next.packageDir;record.dataDir=next.dataDir;
  try{return{status:'UPDATED',lease:await this.activate(pluginId)};}
  catch(cause){record.manifest=previous.manifest;record.packageDir=previous.packageDir;record.dataDir=previous.dataDir;return{status:'UNKNOWN',reason:cause instanceof Error?cause.message:'The new generation could not start.'};}
 }

/** The host-side record for a registered plug-in, or undefined. */
 record(pluginId:string):IsolatedExtensionRecord|undefined{return this.records.get(pluginId);}
 /** Stale-generation frames dropped across every live session. */
 get droppedStaleReplies():number{let count=0;for(const record of this.records.values())count+=record.session?.staleReplies??0;return count;}

 /** The Extensions surface rows: every trusted plug-in as ACTIVE plus each
 * isolated record with its lease state, digest, declared capabilities and any
 * blocking hold. Empty when the lane is disabled. */
 catalog(trusted:readonly PluginManifest[]=[]):ExtensionViewV1[]{
  // Flag off: the Extensions surface contributes nothing, trusted rows included.
  if(!this.options.enabled())return[];
  const rows:ExtensionViewV1[]=trusted.map(manifest=>({pluginId:manifest.id,name:manifest.name,version:manifest.version,hostKind:'trusted' as const,state:'ACTIVE' as const}));
  for(const record of this.records.values()){
   rows.push({pluginId:record.manifest.pluginId,name:record.manifest.pluginId,version:record.manifest.version,hostKind:'isolated',state:record.lease?.state??'STOPPED',packageDigest:record.manifest.packageDigest,...(record.lease?{generation:record.lease.generation}:{}),declaredCapabilities:[...record.manifest.declaredCapabilities],dataScope:record.manifest.dataNamespace,...(record.blocked?{updateBlocked:record.blocked}:{}),retainedData:record.retainedData});
  }
  return rows;
 }

/** Stop every registered extension, fencing any generation whose shutdown
 * was unconfirmed. */
 async close():Promise<void>{for(const record of this.records.values())await this.stop(record);}
}
