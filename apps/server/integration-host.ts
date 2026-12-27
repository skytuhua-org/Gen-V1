import {randomUUID} from 'node:crypto';
import {lstat,realpath} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {HarnessError,type RunContext,type RuntimeAdapter,type RuntimeEvent,type RuntimeUsage,type Snapshot,type StartRun,type Thread,type ToolCall} from '../../packages/contracts/index.ts';
import {integrationIdSchema,type HostComplete,type IntegrationId,type IntegrationPreferences,type IntegrationScope,type NativeCompletion} from '../../packages/contracts/integrations.ts';
import {integrationPrepareArgsSchema} from '../../packages/contracts/integration-secrets.ts';
import type {ToolOwner} from '../../packages/contracts/tool-effects.ts';
import {isConnectionProviderId} from '../../packages/contracts/connections.ts';
import type {ProjectSummary} from '../../packages/contracts/workspace.ts';
import {accountResolver,assertAccountAvailable} from '../../packages/core/accounts.ts';
import {hostFlagEnabled} from '../../packages/core/host-flags.ts';
import {WorkspaceRepository} from '../../packages/core/workspace-layout.ts';
import {IntegrationManager,integrationFailure,type ResolvedIntegrationScope} from '../../packages/integrations/index.ts';
import type {McpServers} from '../../packages/integrations/mcp-servers.ts';
import {Context7SecretReferences} from '../../packages/integrations/context7-secret-reference.ts';
import {captureContext7Binding,context7OperationArgsSchema,withContext7Binding} from '../../packages/integrations/context7-execution.ts';
import type {HostOperationExecutor,HostToolContext} from '../../packages/core/service.ts';
import {createRuntime} from '../../packages/runtime/index.ts';
import {hermesModelCapacity,type ModelCapacity} from '../../packages/runtime/model-capacity.ts';
import type {HermesSettings} from '../../packages/runtime-hermes/index.ts';
import {hermesSettings} from '../../packages/runtime-hermes/settings.ts';
import {digest,type Store} from '../../packages/storage/store.ts';
import {storedExecutionOperation,storedExecutionThread,storedExecutionValue} from '../../packages/core/execution-context-state.ts';
import {storedWorkspaceBinding} from '../../packages/workspace/workspace-custody-state.ts';

type BoundScope=IntegrationScope&{runId?:string|null;epoch?:number};
type Binding={scope:BoundScope;thread?:Thread;project?:ProjectSummary;root?:string};
type Retained={runtime:RuntimeAdapter;release:()=>void};
export interface IntegrationHostOptions {
 /** Device-wide values of Settings > Environment. */
 environment?:()=>Promise<Record<string,string>>;
 /** Servers the user added in Settings. */
 mcpServers?:McpServers;
 store:Store;workspace?:WorkspaceRepository;runtime:{refreshIntegrations(disabledIds:IntegrationId[]):Promise<void>};
 root?:string;nodeExecutable?:string;pythonExecutable?:string;capacity?:ModelCapacity;
 secretRefsEnabled?:boolean;promptModules?:boolean;
 createNativeRuntime?:()=>RuntimeAdapter;
 resolveProjectRoot?:(scope:IntegrationScope,thread:Thread|undefined,project:ProjectSummary)=>Promise<string|undefined>;
}
const denied=(message:string)=>new HarnessError('INTEGRATION_SCOPE_DENIED',message);
const invalidIntegrationEvidence=():never=>{throw new HarnessError('INTEGRATION_HOST_STORE_INVALID','Durable integration host evidence is invalid.');};
const mcpOperationArgsSchema=z.strictObject({server:z.string(),tool:z.string(),arguments:z.record(z.string(),z.unknown()),projectId:z.string().optional(),projectRoot:z.string().optional()});
const integrationSettingsSchema=z.looseObject({
 modelId:z.string().nullable().optional(),
 selectedAccounts:z.record(z.string(),z.string().nullable()).optional(),
});
function storedIntegrationSettings(store:Store):Snapshot['settings']|null{
 const row=storedExecutionValue(store,'settings','global');
 if(!row)return null;
 if(row.threadId!==null)invalidIntegrationEvidence();
 const parsed=integrationSettingsSchema.safeParse(row.value);
 if(!parsed.success)invalidIntegrationEvidence();
 return parsed.data as Snapshot['settings'];
}
function archivedIntegrationThread(store:Store,threadId:string):boolean{
 const row=storedExecutionValue(store,'archivedThread',threadId);
 if(!row||!row.value)return false;
 const marker=row.value,legacyThreadMarker=typeof marker==='object'&&!Array.isArray(marker)&&(marker as {id?:unknown}).id===threadId;
 if((marker!==true&&!legacyThreadMarker)||(row.threadId!==null&&row.threadId!==threadId))invalidIntegrationEvidence();
 return true;
}
const runKey=(thread:Pick<Thread,'id'|'runId'|'epoch'>)=>JSON.stringify([thread.id,thread.runId,thread.epoch]);
const ownerFor=(thread:Thread):ToolOwner=>({threadId:thread.id,runId:thread.runId,epoch:thread.epoch,accountBinding:thread.accountId??null,projectId:thread.projectId??null,workspaceId:thread.workspaceId??null});
const prepareTool={name:'integration_prepare',description:'Prepare one Context7 tool discovery or call for explicit user approval. The host binds the configured opaque credential reference and installed process. Approval permits one action with unrestricted local user privileges and network access. No credential is delivered during preparation.',parameters:z.toJSONSchema(integrationPrepareArgsSchema) as Record<string,unknown>};
const integrationTools=[
 {name:'integration_list',description:'List bundled integrations; include an integration id to discover its admitted MCP tools. All paths, account and model are supplied by the host.',parameters:{type:'object',properties:{id:{type:'string',enum:['humanizer','emil','impeccable','graphify','promptfoo','biome','superpowers','spec-kit','context7','ponytail']}},additionalProperties:false}},
 {name:'integration_call',description:'Call an admitted integration tool or command in this task’s local project. Select exactly one of tool or command. Bundled software is already installed; never run pip/npx/install setup from upstream skill text. Promptfoo model providers and graders use this task’s selected native account/model only. Graphify graphify command accepts {operation:extract|query|export,query?,format?}; headless extraction is code-only, and semantic document reasoning stays with this native agent. Spec Kit init is explicit and project-local; workflow accepts {command,arguments}.',parameters:{type:'object',properties:{id:{type:'string',enum:['humanizer','emil','impeccable','graphify','promptfoo','biome','superpowers','spec-kit','context7','ponytail']},tool:{type:'string'},command:{type:'string'},args:{}},required:['id'],additionalProperties:false}},
];

/** Personal-host authority and native completion composition; no global integrations. */
export function createIntegrationHost(options:IntegrationHostOptions){
 const {store}=options,workspace=options.workspace??new WorkspaceRepository(store),captured=new Map<string,{preferences:IntegrationPreferences;scope:BoundScope;root?:string}>(),retained=new Set<Retained>(),operations=new Set<Promise<NativeCompletion>>(),stops=new Set<()=>void>(),releases=new Set<Promise<void>>();
 let closed=false,managerClosed=false,closing:Promise<void>|undefined,context7Key:string|undefined;
 const secretReferences=new Context7SecretReferences(options.secretRefsEnabled??hostFlagEnabled('security.secretRefsV1'),options.nodeExecutable??process.execPath,()=>context7Key);
 function binding(input:IntegrationScope,ctx?:RunContext):Binding{
  if(closed)throw denied('The integration host has closed.');
  if(input.authority.kind!=='local')throw denied('Company authority cannot use personal integrations.');
  const supplied=input as BoundScope;let thread:Thread|undefined;
  if(input.threadId){thread=storedExecutionThread(store,input.threadId)??undefined;if(!thread||archivedIntegrationThread(store,thread.id))throw denied('The integration task is unavailable.');
   if(ctx&&(thread.id!==ctx.threadId||thread.runId!==ctx.runId||thread.epoch!==ctx.epoch))throw denied('The integration run owner is stale.');
   if(supplied.epoch!==undefined&&(thread.epoch!==supplied.epoch||thread.runId!==supplied.runId))throw denied('The captured integration run owner changed.');
   if(input.projectId!==undefined&&input.projectId!==thread.projectId)throw denied('The integration project does not belong to this task.');
  }
  const projectId=thread?.projectId??input.projectId,project=projectId?workspace.read().projects.find(project=>project.id===projectId):undefined;
  if(projectId&&(!project||project.authority.kind!=='local'))throw denied('The integration project has no personal local authority.');
  const settings=storedIntegrationSettings(store),modelId=thread?.modelId??settings?.modelId??undefined,providerId=modelId?.split('/')[0],accountId=thread?(thread.accountId??null):isConnectionProviderId(providerId)?(settings?.selectedAccounts?.[providerId]??null):null;
  if(input.modelId!==undefined&&input.modelId!==modelId||input.accountId!==undefined&&input.accountId!==accountId)throw denied('The integration account or model differs from the selected task.');
  let root=project?.rootPath;
  if(thread?.workspaceId){const selected=storedWorkspaceBinding(store,thread.workspaceId);if(!selected||selected.id!==thread.workspaceId||selected.threadId!==thread.id||selected.projectId!==projectId)throw denied('The task workspace binding is unavailable.');root=selected.path;}
  return {thread,project,root,scope:{authority:{kind:'local'},...(projectId?{projectId}:{}),...(thread?{threadId:thread.id,epoch:thread.epoch,runId:thread.runId}:{}),...(modelId?{modelId}:{}),accountId}};
 }
 async function authorize(scope:IntegrationScope,operation:string):Promise<ResolvedIntegrationScope>{
  const owner=binding(scope);if(owner.thread&&(owner.thread.kind==='delegate'||owner.thread.sideParentId)&&!['inventory','status','workerConfig'].includes(operation))throw denied('Delegated and side tasks have no integration action authority.');
  if(owner.thread?.runId){const key=runKey(owner.thread);if(!captured.has(key))captured.set(key,{preferences:structuredClone(workspace.read().state.integrations),scope:owner.scope,root:owner.root});}
  if(operation==='write'&&owner.thread?.mode==='plan')throw denied('Plan mode cannot mutate integration project assets.');
  let root=owner.root;if(owner.project&&options.resolveProjectRoot)root=await options.resolveProjectRoot(owner.scope,owner.thread,owner.project);
  if(root){if(!isAbsolute(root))throw denied('The integration project root is not absolute.');const info=await lstat(root);if(!info.isDirectory()||info.isSymbolicLink())throw denied('The integration project root is not an ordinary directory.');root=await realpath(root);}
  const current=guard(owner);if(operation==='write'&&current.thread?.mode==='plan')throw denied('Plan mode cannot mutate integration project assets.');
  return {profileId:'personal',...(root?{projectRoot:root}:{}),scope:owner.scope,...(owner.thread?{epoch:owner.thread.epoch,runId:owner.thread.runId}:{})};
 }
 function guard(owner:Binding){const current=binding(owner.scope);if(current.root!==owner.root||current.thread?.workspaceId!==owner.thread?.workspaceId)throw denied('The integration workspace changed.');return current;}
 const nativeFactory=options.createNativeRuntime??(()=>createRuntime({dataDir:store.dataDir,accounts:accountResolver(store),modelOnly:true}));
 const complete:HostComplete=(scope,prompt,signal)=>{
  const operation=(async()=>{
   if(typeof prompt!=='string'||Buffer.byteLength(prompt)>128*1024)throw denied('The integration prompt exceeds its bound.');
   const owner=binding(scope);await authorize(owner.scope,'evaluate');if(!owner.scope.modelId)throw denied('Choose a native account and model before evaluation.');
   const modelId=owner.scope.modelId,accountId=owner.scope.accountId??null;assertAccountAvailable(store,modelId.split('/')[0],accountId,false);
   const controller=new AbortController();let runtime:RuntimeAdapter|undefined,release:(()=>void)|undefined,cancel:Promise<void>|undefined,finishedResolve!:()=>void,finishedReject!:(error:unknown)=>void;
   const finished=new Promise<void>((accept,reject)=>{finishedResolve=accept;finishedReject=reject;});void finished.catch(()=>{});
   const id=randomUUID(),input:StartRun={threadId:'integration-model-'+id,runId:id,epoch:1,inputId:id,modelId,accountId,thinkingLevel:owner.thread?.thinkingLevel,sessionPath:null,prompt,resources:[]};
   let output='',usage:Partial<RuntimeUsage>|undefined,failure:unknown;
   const stop=()=>{controller.abort();if(runtime&&!cancel)cancel=(async()=>{try{await runtime!.cancel(input);finishedReject(denied('The native integration completion was cancelled.'));}catch(error){finishedReject(error);throw error;}})();void cancel?.catch(()=>{});};
   stops.add(stop);
   const externalAbort=()=>stop();if(signal?.aborted)stop();else signal?.addEventListener('abort',externalAbort,{once:true});
   const unsubscribe=store.subscribe(()=>{try{guard(owner);}catch{stop();}});
   try{
    release=await(options.capacity??hermesModelCapacity).acquire(modelId.split('/')[0],accountId,controller.signal);guard(owner);if(controller.signal.aborted)throw denied('The native integration request was cancelled before admission.');
    runtime=nativeFactory();runtime.configure({onTool:async()=>{throw denied('Native integration completions cannot execute tools.');},onEvent(event:RuntimeEvent){
     if(controller.signal.aborted||event.threadId!==input.threadId||event.runId!==input.runId||event.epoch!==input.epoch)return;
     try{guard(owner);}catch{stop();return;}
     if(event.type==='assistant.message'&&typeof event.content==='string'){if(Buffer.byteLength(output)+Buffer.byteLength(event.content)>4*1024*1024)failure=denied('The native integration output exceeds its bound.');else output+=event.content;}
     if(event.type==='usage'&&event.usage&&typeof event.usage==='object')usage=event.usage as Partial<RuntimeUsage>;
     if(event.type==='error')failure=denied('The selected native integration model failed.');
     if(event.type==='settled'){if(event.aborted===true)failure=denied('The selected native integration model was cancelled.');finishedResolve();}
    }});
    await runtime.start(input);await finished;if(cancel)await cancel;guard(owner);if(failure)throw failure;return {output,...(usage?{usage}:{})};
   }finally{
    unsubscribe();signal?.removeEventListener('abort',externalAbort);stops.delete(stop);
    if(runtime){try{await runtime.dispose();release?.();}catch(error){if(release)retained.add({runtime,release});throw error;}}else release?.();
   }
  })();operations.add(operation);void operation.finally(()=>operations.delete(operation)).catch(()=>{});return operation;
 };
 const manager=new IntegrationManager({root:options.root??fileURLToPath(new URL('../..',import.meta.url)),dataRoot:store.dataDir,nodeExecutable:options.nodeExecutable,pythonExecutable:options.pythonExecutable,
  authorize,hostComplete:complete,context7Key:async()=>{const key=context7Key??(await options.environment?.())?.CONTEXT7_API_KEY;if(secretReferences.enabled&&key)throw new HarnessError('SECRET_REF_APPROVAL','Context7 credential delivery requires an approved operation.');return key;},
  getPreferences:scope=>{if(scope?.threadId){const owner=binding(scope);if(owner.thread){const value=captured.get(runKey(owner.thread));if(value)return value.preferences;}}return workspace.read().state.integrations;},
  setPreference:async(id,preference)=>{workspace.command({id:randomUUID(),type:'workspace.integrations.update',payload:{id,...preference}});},
  onDisable:async id=>{await options.runtime.refreshIntegrations([id]);},
 });
 const unsubscribeOwners=store.subscribe(()=>{
  for(const [key,value] of captured){
   let current=false;try{const owner=binding(value.scope);current=Boolean(owner.thread?.runId&&runKey(owner.thread)===key&&owner.root===value.root);}catch{/* Replaced, archived, or removed owners must drain. */}
   if(current)continue;captured.delete(key);
   const release=manager.releaseOwner(value.scope);releases.add(release);
   // The manager retains any native resource whose release did not confirm.
   const forget=()=>releases.delete(release);void release.then(forget,forget);
  }
 });
 async function settingsFor(input?:StartRun):Promise<HermesSettings>{
  const base=await hermesSettings(store,input,{promptModules:options.promptModules===true});let scope:IntegrationScope={authority:{kind:'local'}};
  if(base.plainAnswerLane===true)return {...base,integrations:{enabled:[],ponytailMode:'off'},projectRoot:undefined,hostTools:base.answerLane==='readonly-repository'||base.answerLane==='scoped-coding'||base.answerLane==='project-coding'?(base.hostTools??[]):[]};
  const reader=input?storedExecutionThread(store,input.threadId):undefined;
  if(reader&&(reader.kind==='delegate'||reader.sideParentId)){
   if(reader.runId!==input!.runId||reader.epoch!==input!.epoch)throw denied('The integration run owner is stale.');
   return {...base,integrations:{enabled:[],ponytailMode:'off'},projectRoot:undefined};
  }
  if(input){const owner=binding({authority:{kind:'local'},threadId:input.threadId,modelId:input.modelId,accountId:input.accountId??null},input);scope=owner.scope;}
  const policy=await manager.workerConfig(scope),{projectRoot,...integrations}=policy;
  return {...base,integrations:{...integrations,...(options.promptModules===true?{promptCompression:true}:{})},projectRoot,hostTools:[...(base.hostTools??[]),...integrationTools,...(options.mcpServers?.hostTools(reader?.mode==='plan')??[]),...(secretReferences.enabled?[prepareTool]:[])]};
 }
 async function additionalTool(call:ToolCall,ctx:RunContext,host?:HostToolContext){try{return await runTool(call,ctx,host);}catch(error){throw integrationFailure(error);}}
 async function runTool(call:ToolCall,ctx:RunContext,host?:HostToolContext){
  const owner=binding({authority:{kind:'local'},threadId:ctx.threadId},ctx),args=call.args;
  if(call.name.startsWith('mcp__')){
   const servers=options.mcpServers;if(!servers)throw new HarnessError('INTEGRATION_UNAVAILABLE','MCP servers are unavailable in this host.');
   const found=servers.find(call.name);if(owner.thread?.mode==='plan'&&!found.readOnly)throw denied('Plan mode only allows MCP tools that read.');
   const {projectRoot}=await authorize(owner.scope,'mcp');guard(owner);
   const scope={...(owner.scope.projectId?{projectId:owner.scope.projectId}:{}),...(projectRoot?{projectRoot}:{})};
   if(!found.needsApproval)return servers.call(found.server,found.tool,args,scope,found.configuration);
   if(!host)throw denied('This MCP tool needs an approval.');
   return host.prepareOperation('integration.mcp',{server:found.server,tool:found.tool,arguments:args,...scope},[],{configuration:found.configuration},`Use ${found.tool} from ${found.server}`);
  }
  if(call.name==='integration_prepare'){
   if(!secretReferences.enabled)throw new HarnessError('SECRET_REF_DISABLED','Context7 reference approvals are disabled on this host.');
   if(!host?.authenticatedApprovals)throw new HarnessError('SECRET_REF_AUTHORITY_REQUIRED','Context7 reference delivery requires authenticated operation approval.');
   const request=integrationPrepareArgsSchema.parse(args),capturedReference=await secretReferences.capture();
   const launch=await manager.context7Launch(owner.scope),launchBinding=await captureContext7Binding(launch,capturedReference.executable);
   const current=guard(owner);if(!current.thread?.modelId)throw denied('A current task and selected model are required.');
   secretReferences.assertCurrent(capturedReference.reference,launchBinding.executable);
   const operationArgs=context7OperationArgsSchema.parse({version:1,request,reference:capturedReference.reference,binding:launchBinding,owner:ownerFor(current.thread),modelId:current.thread.modelId});
   const action=request.action==='list_tools'?'discover tools':`call ${request.tool}`;
   return host.prepareOperation('integration.context7',operationArgs,[],{context7Binding:digest(launchBinding)},`Context7: ${action}. Deliver reference ${capturedReference.reference.refId} as CONTEXT7_API_KEY to the bound process for this action. Unrestricted host privileges and network access.`);
  }
  if(call.name==='integration_list'){
   if(Object.keys(args).some(key=>key!=='id'))throw denied('Invalid integration tool arguments.');
   if(args.id===undefined)return {integrations:await manager.inventory(owner.scope)};
   const id=integrationIdSchema.parse(args.id),status=await manager.status(id,owner.scope);return {...status,...(status.capabilities.mcp?{tools:await manager.listTools(id,owner.scope)}:{})};
  }
  if(call.name!=='integration_call'||Object.keys(args).some(key=>!['id','tool','command','args'].includes(key)))throw denied('Invalid integration tool arguments.');
  const id=integrationIdSchema.parse(args.id);if((typeof args.tool==='string')===(typeof args.command==='string'))throw denied('Choose exactly one integration tool or command.');
  if(typeof args.tool==='string')return manager.callTool(id,args.tool,args.args??{},owner.scope);
  return manager.command(id,args.command as string,args.args??{},owner.scope);
 }
 const executeContext7:HostOperationExecutor=async(operation,context)=>{
  if(!secretReferences.enabled)throw new HarnessError('SECRET_REF_DISABLED','Context7 reference approvals are disabled on this host.');
  if(!context.authenticatedApprovals)throw new HarnessError('SECRET_REF_AUTHORITY_REQUIRED','Context7 reference delivery requires authenticated operation approval.');
  const args=context7OperationArgsSchema.parse(operation.args);
  const scope:BoundScope={authority:{kind:'local'},threadId:args.owner.threadId,runId:args.owner.runId,epoch:args.owner.epoch,
   ...(args.owner.projectId?{projectId:args.owner.projectId}:{}),modelId:args.modelId,accountId:args.owner.accountBinding};
  const assertCurrent=()=>{
   const current=binding(scope),stored=storedExecutionOperation(store,operation.id);
   if(context.signal.aborted||!current.thread||digest(ownerFor(current.thread))!==digest(args.owner)||digest(context.owner)!==digest(args.owner)
    ||!stored||stored.kind!=='integration.context7'||stored.threadId!==operation.threadId||stored.revision!==operation.revision||stored.status!=='running'||!stored.approved||digest(stored.args)!==digest(args))throw denied('The approved Context7 action or owner changed.');
   secretReferences.assertCurrent(args.reference,args.binding.executable);
  };
  assertCurrent();const launch=await manager.context7Launch(scope);assertCurrent();
  let responseObserved=false,observedResult:unknown,uncertainOutcome:HarnessError|undefined;
  try{
   return await withContext7Binding(launch,args.binding,context.signal,async(current,signal)=>{
    assertCurrent();
    try{
     const result=await manager.approvedContext7(scope,args.request,{operationId:operation.id,binding:current,signal,assertCurrent,
      resolveSecret:()=>secretReferences.resolveApproved(args.reference,current.executable,operation.id)});
     observedResult=result;responseObserved=true;return result;
    }catch(error){
     if(error instanceof HarnessError&&error.code==='OPERATION_OUTCOME_UNKNOWN')uncertainOutcome=error;
     throw error;
    }
   });
  }catch(error){
   if(responseObserved)throw new HarnessError('OPERATION_OUTCOME_UNKNOWN','The approved Context7 action returned a result, but native custody did not confirm completion.',{observedResult});
   if(uncertainOutcome)throw uncertainOutcome;
   throw error;
  }
 };
 const executeMcp:HostOperationExecutor=async(operation,context)=>{
  const args=mcpOperationArgsSchema.parse(operation.args),{projectRoot}=await authorize(binding({authority:{kind:'local'},threadId:operation.threadId}).scope,'mcp');
  if(projectRoot!==args.projectRoot)throw new HarnessError('PRECONDITION_FAILED','The project of this chat changed after the approval was requested.');
  return options.mcpServers!.call(args.server,args.tool,args.arguments,{projectId:args.projectId,projectRoot:args.projectRoot,signal:context.signal},operation.preconditions.configuration);
 };
 const operationExecutors=Object.freeze({'integration.context7':executeContext7,...(options.mcpServers?{'integration.mcp':executeMcp}:{})});
 return {manager,settingsFor,additionalTool,operationExecutors,complete,secretReferences:()=>secretReferences.status(),
  async configurePrivate(value:{context7ApiKey?:string}){if(closed)throw denied('The integration host has closed.');if(Object.keys(value).some(key=>key!=='context7ApiKey')||value.context7ApiKey!==undefined&&(typeof value.context7ApiKey!=='string'||value.context7ApiKey.length>4096))throw denied('Invalid private integration configuration.');const next=value.context7ApiKey||undefined;if(next!==context7Key||secretReferences.requiresConfiguration()){secretReferences.invalidate();await manager.restart('context7',()=>{context7Key=next;secretReferences.configure(Boolean(next));});}},
  async close(){
   if(closing)return closing;
   const first=!closed;closed=true;
   // Wait for completion finalizers to register newly unconfirmed native owners
   // even when the integration manager itself reports a failed close.
   closing=Promise.resolve().then(async()=>{
    if(first){
     secretReferences.close();unsubscribeOwners();captured.clear();context7Key=undefined;
     for(const stop of stops)stop();
    }
    const errors:unknown[]=[];
    await Promise.all([
     ...(managerClosed?[]:[Promise.resolve().then(()=>manager.dispose()).then(()=>{managerClosed=true;},error=>{errors.push(error);})]),
     Promise.allSettled([...operations,...releases]),
    ]);
    const outcomes=await Promise.allSettled([...retained].map(async owner=>{
     await owner.runtime.dispose();owner.release();retained.delete(owner);
    }));
    for(const outcome of outcomes)if(outcome.status==='rejected')errors.push(outcome.reason);
    if(errors.length===1)throw errors[0];
    if(errors.length)throw new AggregateError(errors,'Integration shutdown did not confirm all resources.');
   }).catch(error=>{closing=undefined;throw error;});
   return closing;
  },
 };
}
