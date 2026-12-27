import {z} from 'zod';
import {Service,type ServiceOptions} from '../../packages/core/service.ts';
import {accountResolver} from '../../packages/core/accounts.ts';
import type {Store} from '../../packages/storage/store.ts';
import { parseDurableStateJson, checkedDurableState, durableStateRow } from '../../packages/storage/durable-rows.ts';
import {HarnessError,type Message,type RuntimeAdapter} from '../../packages/contracts/index.ts';
import {createHermesRuntime} from '../../packages/runtime-hermes/index.ts';
import {HermesSourceLibrary} from '../../packages/runtime-hermes/library.ts';
import {hermesSettings} from '../../packages/runtime-hermes/settings.ts';
import {createRuntime} from '../../packages/runtime/index.ts';
import {assertContextAuxiliaryModel} from '../../packages/runtime/model-only.ts';
import {hermesRequestScheduler} from '../../packages/runtime/request-scheduler.ts';
import {createIntegrationHost} from './integration-host.ts';
import {messageForAgent} from '../../packages/core/thread-tools.ts';
import {McpServers} from '../../packages/integrations/mcp-servers.ts';
import {environmentSettingsFor} from '../../packages/core/environment-settings.ts';
import {ProjectTools} from '../../packages/workspace/tools.ts';
import {TerminalHost} from '../../packages/workspace/terminal.ts';
import {registerWorkspaceHost,workspaceHost,githubFor} from './workspace-host.ts';
import {existsSync} from 'node:fs';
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

/** Production composition. Injected Service runtimes remain available to embedders/tests. */
export function createHermesService(store:Store,native:RuntimeAdapter,effectOptions:Pick<ServiceOptions,'toolEffectFlags'|'toolEffectAuthenticator'|'contextAuxiliaryApproval'|'captureModelAttemptUsage'>&{promptModules?:boolean;progressiveSchemaCandidate?:boolean;retryDisabled?:boolean}={},
 /** Replaces only the model connection, so tests can run the rest of the app. */
 seams:{createNativeRuntime?:()=>RuntimeAdapter}={}):Service{
 let service:Service|undefined;
 const projects=new ProjectTools(store);projects.workspace.migrateProjects();
 const terminals=new TerminalHost(projects);
 let integrations:ReturnType<typeof createIntegrationHost>|undefined;
 const accounts=accountResolver(store),runtime=createHermesRuntime({approvedWriteHooks:true,dataDir:store.dataDir,accounts,nativeCatalog:native,progressiveSchemaCandidate:effectOptions.progressiveSchemaCandidate===true,retryDisabled:effectOptions.retryDisabled===true,
  settings:input=>integrations?integrations.settingsFor(input):hermesSettings(store,input,{promptModules:effectOptions.promptModules===true}),onSourceEvent:event=>service?.sourceEvent(event),
  initialHistory:async input=>{
   const current=new Set((input.inputIds??[input.inputId]).map(id=>storedHermesOutboxMessageId(store,id,input.threadId)).filter(Boolean));
   return storedHermesMessages(store,input.threadId).filter(message=>message.role!=='activity'&&message.content&&!current.has(message.id)).map(message=>({role:message.role,content:messageForAgent(message)}));
  },
 },seams);
 const mcpServers=new McpServers({store,variables:projectId=>environmentSettingsFor(store.dataDir).resolve(projectId??'none')});
 const library=new HermesSourceLibrary({store,source:{request:(method,params)=>runtime.sourceRequest(method,params)}});
 const packagedPython=fileURLToPath(new URL('../../hermes-python/python.exe',import.meta.url));
 integrations=createIntegrationHost({store,mcpServers,environment:()=>environmentSettingsFor(store.dataDir).resolve('none'),workspace:projects.workspace,runtime,nodeExecutable:process.execPath,...(existsSync(packagedPython)?{pythonExecutable:packagedPython}:{}),resolveProjectRoot:async(scope,thread,project)=>(await projects.binding(project.id,thread?.id??scope.threadId)).path,promptModules:effectOptions.promptModules===true,...seams});
 service=new Service(store,runtime,{...effectOptions,approvedWriteHooks:true,contextAuxiliaryAdmission:async(job,signal)=>{assertContextAuxiliaryModel(job.approval.modelId);const permit=await hermesRequestScheduler.acquire(job.approval.modelId.split('/')[0],job.approval.accountId,signal,{requestClass:'background'});return permit.release;},contextAuxiliaryRuntimeFactory:job=>{assertContextAuxiliaryModel(job.approval.modelId);return createRuntime({dataDir:store.dataDir,accounts,modelOnly:true,purpose:'context-auxiliary',projectSemanticInput:true,retryDisabled:true});},source:{runtime,library},planningRuntimeFactory:()=>runtime.createTaskRuntime(),prepareWorkspace:thread=>projects.prepareWorkspace(thread),additionalTool:(call,ctx,host)=>integrations!.additionalTool(call,ctx,host),hostOperationExecutors:integrations.operationExecutors,sideRuntimeFactory:seams.createNativeRuntime??(()=>createRuntime({dataDir:store.dataDir,accounts})),ciFailureReport:async(projectId,threadId,reportId)=>githubFor(workspaceHost(service!)).failedReportForSend(projectId,threadId,reportId)});
 registerWorkspaceHost(service,{projects,terminals,integrations:integrations.manager,mcpServers,context7Key:async key=>{await integrations!.configurePrivate({context7ApiKey:key});}});
 const dispose=service.dispose.bind(service);let closing:Promise<void>|undefined;
 service.dispose=()=>closing??=(async()=>{const results=await Promise.allSettled([dispose(),integrations!.close(),mcpServers.dispose(),terminals.dispose(),projects.dispose()]);const failures=results.flatMap(result=>result.status==='rejected'?[result.reason]:[]);if(failures.length)throw new AggregateError(failures,'Workspace shutdown could not be confirmed.');})();
 return service;
}
