import {z} from 'zod';
import {Service,type ServiceOptions} from '../../packages/core/service.ts';
import {accountResolver} from '../../packages/core/accounts.ts';
import type {Store} from '../../packages/storage/store.ts';
import { parseDurableStateJson, checkedDurableState, durableStateRow } from '../../packages/storage/durable-rows.ts';
import {HarnessError,type Message,type RuntimeAdapter} from '../../packages/contracts/index.ts';
import type {AttemptUsageInputV1} from '../../packages/contracts/token-efficiency.ts';
import {createHermesRuntime} from '../../packages/runtime-hermes/index.ts';
import {HermesSourceLibrary} from '../../packages/runtime-hermes/library.ts';
import {hermesSettings} from '../../packages/runtime-hermes/settings.ts';
import {createRuntime} from '../../packages/runtime/index.ts';
import {assertMemoryExtractionModel} from '../../packages/runtime/model-only.ts';
import {hermesRequestScheduler} from '../../packages/runtime/request-scheduler.ts';
import {storedExecutionThread} from '../../packages/core/execution-context-state.ts';
import {createIntegrationHost} from './integration-host.ts';
import {ProjectTools} from '../../packages/workspace/tools.ts';
import {createManagedChildWorkspaceHooks,managedChildExecutionProfile} from '../../packages/workspace/managed-child.ts';
import {TerminalHost} from '../../packages/workspace/terminal.ts';
import {GitHubTools} from '../../packages/workspace/github.ts';
import {DependencyScanService} from '../../packages/workspace/dependency-scan.ts';
import {registerWorkspaceHost,workspaceHost,githubFor} from './workspace-host.ts';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';


function invalidHermesEvidence(): never {
 throw new HarnessError('HERMES_SERVICE_STORE_INVALID', 'Durable Hermes service evidence is invalid.');
}
const parseHermesJson = (body: string) => parseDurableStateJson(body, invalidHermesEvidence);
const hermesRow = (store: Store, kind: string, id: string) => durableStateRow(store, kind, id, invalidHermesEvidence);
const checkedHermesEvidence = <T>(schema: z.ZodType<T>, value: unknown): T => checkedDurableState(schema, value, invalidHermesEvidence);
const hermesOutboxSchema = z.looseObject({messageId: z.string().optional()});
function storedHermesOutboxMessageId(store: Store, inputId: string, threadId: string): string | null | undefined {
 const row = hermesRow(store, 'outbox', inputId);
 if (!row) return undefined;
 if (row.threadId !== threadId) invalidHermesEvidence();
 return checkedHermesEvidence(hermesOutboxSchema, row.value).messageId ?? null;
}
const hermesMessageSchema = z.looseObject({
 id: z.string().min(1), threadId: z.string().min(1), role: z.enum(['user', 'assistant', 'activity']), content: z.string(), createdAt: z.string(), runId: z.string().nullable(),
});
function storedHermesMessages(store: Store, threadId: string): Message[] {
 return (store.db.prepare('SELECT id, thread_id AS custody, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all('message', threadId) as {id: string; custody: string | null; body: string}[]).map(row => {
  const message = checkedHermesEvidence(hermesMessageSchema, parseHermesJson(row.body)) as unknown as Message;
  if (message.id !== row.id || message.threadId !== threadId || row.custody !== threadId) invalidHermesEvidence();
  return message;
 });
}

const memoryExtractionTimeout=()=>{
 const raw=process.env.GEN_MEMORY_EXTRACTION_TIMEOUT_MS;if(raw===undefined)return undefined;
 const value=Number(raw);if(!Number.isSafeInteger(value)||value<1000||value>60000)throw new HarnessError('MEMORY_EXTRACTION_CONFIG_INVALID','Choose a bounded memory extraction timeout between 1000 and 60000 milliseconds.');
 return value;
};

/** Production composition. Injected Service runtimes remain available to embedders/tests. */
export function createHermesService(store:Store,native:RuntimeAdapter,effectOptions:Pick<ServiceOptions,'toolEffectFlags'|'toolEffectAuthenticator'|'contextAuxiliaryApproval'|'captureModelAttemptUsage'|'verificationExecutor'|'verificationQaRuntimeFactory'>&{approvedBackendId?:string|null;backends?:readonly import('../../packages/core/execution-policy.ts').ExecutionBackend[];promptModules?:boolean;progressiveSchemaCandidate?:boolean;retryDisabled?:boolean}={}):Service{
 let service:Service|undefined;
 const projects=new ProjectTools(store);projects.workspace.migrateProjects();
 const managedChildOptions={store,projects,stagingRoot:join(store.dataDir,'managed-child-execution'),get approvedBackendId(){return effectOptions.approvedBackendId??null;},get backends(){return effectOptions.backends??[];}},managedChild=createManagedChildWorkspaceHooks(managedChildOptions);
 const terminals=new TerminalHost(projects);
 const depScan=new DependencyScanService(store,{dependabotAlerts:async(projectId,threadId,expectedOrigin)=>new GitHubTools(projects,terminals).dependabotAlerts(projectId,threadId,expectedOrigin)});
 let integrations:ReturnType<typeof createIntegrationHost>|undefined;
 const accounts=accountResolver(store),runtime=createHermesRuntime({approvedWriteHooks:true,dataDir:store.dataDir,accounts,nativeCatalog:native,progressiveSchemaCandidate:effectOptions.progressiveSchemaCandidate===true,retryDisabled:effectOptions.retryDisabled===true,
  settings:input=>integrations?integrations.settingsFor(input):hermesSettings(store,input,{promptModules:effectOptions.promptModules===true}),onSourceEvent:event=>service?.sourceEvent(event),
  initialHistory:async input=>{
   const current=new Set((input.inputIds??[input.inputId]).map(id=>storedHermesOutboxMessageId(store,id,input.threadId)).filter(Boolean));
   return storedHermesMessages(store,input.threadId).filter(message=>message.role!=='activity'&&message.content&&!current.has(message.id)&&message.runId!==input.runId).map(message=>({role:message.role,content:message.content}));
  },
 });
 const library=new HermesSourceLibrary({store,source:{request:(method,params)=>runtime.sourceRequest(method,params)}});
 const packagedPython=fileURLToPath(new URL('../../hermes-python/python.exe',import.meta.url));
 integrations=createIntegrationHost({store,workspace:projects.workspace,runtime,nodeExecutable:process.execPath,...(existsSync(packagedPython)?{pythonExecutable:packagedPython}:{}),resolveProjectRoot:async(scope,thread,project)=>(await projects.binding(project.id,thread?.id??scope.threadId)).path,promptModules:effectOptions.promptModules===true});
 service=new Service(store,runtime,{...effectOptions,approvedWriteHooks:true,agentWorkRoleProofs:{codeWorktree:managedChild.prove},agentWorkRoleHandlers:{codeWorktree:managedChild.handle},managedChildProfile:()=>managedChildExecutionProfile(managedChildOptions),managedChildLifecycle:{open:workId=>projects.openManagedChildWorkspace(workId),review:workId=>projects.reviewManagedChildWorkspace(workId),release:input=>projects.releaseManagedChildWorkspace(input)},memoryExtractionTimeoutMs:memoryExtractionTimeout(),memoryExtractionAdmission:async(job,signal)=>{assertMemoryExtractionModel(job.modelId);const permit=await hermesRequestScheduler.acquire(job.modelId.split('/')[0],job.access.accountId,signal,{requestClass:'background'});return permit.release;},memoryExtractionRuntimeFactory:job=>{assertMemoryExtractionModel(job.modelId);return createRuntime({dataDir:store.dataDir,accounts,modelOnly:true,purpose:'memory-extraction',projectSemanticInput:true,retryDisabled:true});},contextAuxiliaryAdmission:async(job,signal)=>{assertMemoryExtractionModel(job.approval.modelId);const permit=await hermesRequestScheduler.acquire(job.approval.modelId.split('/')[0],job.approval.accountId,signal,{requestClass:'background'});return permit.release;},contextAuxiliaryRuntimeFactory:job=>{assertMemoryExtractionModel(job.approval.modelId);return createRuntime({dataDir:store.dataDir,accounts,modelOnly:true,purpose:'context-auxiliary',projectSemanticInput:true,retryDisabled:true});},source:{runtime,library},planningRuntimeFactory:()=>runtime.createTaskRuntime(),agentWorkRuntimeFactory:(work,spec)=>{const adapter=runtime.createTaskRuntime();
    // Typed child over the task runtime: START opens the run, STEER/FOLLOW_UP
    // continue it; no demonstrated live-steer channel is claimed. ctx() is
    // read lazily so the minted child runId/epoch bind the native run.
    // Hermes rejects start() without configure(): route the child's tool calls
    // back through the coordinator's role-gated invokeTool — the same effect
    // gate the coordinator enforces for every dispatch surface.
    // Host-collected attempt IDs are the dispatch census, independent of any
    // child result or SDK aggregate; seal it only after adapter teardown.
    const usage=spec.usage,attemptIds:string[]=[];
    adapter.configure({onEvent:event=>{service!.agentWork.onChildEvent(work.workId,event);if(event.type==='settled'||event.type==='error')service!.releaseAgentWorkInference(event);},onTool:(call,supplied)=>service!.agentWork.invokeTool(work.workId,supplied,call),...(usage?{onAttemptUsage:(receipt:AttemptUsageInputV1)=>{if(!attemptIds.includes(receipt.attemptId))attemptIds.push(receipt.attemptId);usage.record(receipt);}}:{})});
    return {supportsLiveSteer:false,
      send:async input=>{const ctx=spec.ctx();const thread=storedExecutionThread(store,ctx.threadId);
        if(!thread?.modelId)throw new HarnessError('MODEL_REQUIRED','The child thread has no bound model');
        const run={...ctx,prompt:input.text,modelId:thread.modelId,thinkingLevel:thread.thinkingLevel,sessionPath:thread.sessionPath??null,accountId:thread.accountId??null,inputId:input.inputId,inputIds:[input.inputId],resources:spec.grants};
        service!.admitAgentWorkInference(run,false);
        try{if(input.kind==='START')await adapter.start(run);else await adapter.followUp(run);}
        catch(error){service!.releaseAgentWorkInference(run);throw error;}
        return {inputId: input.inputId, owner: input.owner, receiptId: `hermes.${input.kind.toLowerCase()}:${input.inputId}`, entered: true as const};},
      cancel:async()=>{let ctx:ReturnType<typeof spec.ctx>|null=null;try{ctx=spec.ctx();}catch{/* A start cancelled before RUNNING has no native authority to cancel. */}if(ctx){await adapter.cancel(ctx);service!.releaseAgentWorkInference(ctx);}},dispose:async()=>{let ctx:ReturnType<typeof spec.ctx>|null=null;try{ctx=spec.ctx();}catch{/* Disposal still releases the adapter object for a never-started child. */}await adapter.dispose();if(ctx){if(usage)usage.seal(ctx,attemptIds);service!.releaseAgentWorkInference(ctx);}}};},prepareWorkspace:thread=>projects.prepareWorkspace(thread),additionalTool:(call,ctx,host)=>integrations!.additionalTool(call,ctx,host),hostOperationExecutors:{...integrations.operationExecutors,'integration.dependency.scan':depScan.execute},sideRuntimeFactory:()=>createRuntime({dataDir:store.dataDir,accounts}),predictionRuntimeFactory:()=>createRuntime({dataDir:store.dataDir,accounts,modelOnly:true,purpose:'prediction',projectSemanticInput:true,retryDisabled:true}),enhanceRuntimeFactory:()=>createRuntime({dataDir:store.dataDir,accounts,modelOnly:true,purpose:'composer-enhance',projectSemanticInput:true,retryDisabled:true}),ciFailureReport:async(projectId,threadId,reportId)=>githubFor(workspaceHost(service!)).failedReportForSend(projectId,threadId,reportId)});
 registerWorkspaceHost(service,{projects,terminals,dependencyScan:depScan,integrations:integrations.manager,secretReferences:()=>integrations!.secretReferences(),context7Key:async key=>{await integrations!.configurePrivate({context7ApiKey:key});}});
 const dispose=service.dispose.bind(service);let closing:Promise<void>|undefined;
 service.dispose=()=>closing??=(async()=>{const results=await Promise.allSettled([dispose(),integrations!.close(),terminals.dispose(),projects.dispose()]);const failures=results.flatMap(result=>result.status==='rejected'?[result.reason]:[]);if(failures.length)throw new AggregateError(failures,'Workspace shutdown could not be confirmed.');})();
 return service;
}
