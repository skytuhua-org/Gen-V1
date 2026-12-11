import {scanDiff,SECRET_SCAN_FINDING_CAP,SECRET_SCAN_RULES_VERSION} from '../../packages/workspace/secret-scan.ts';
// Scan output ceiling: with -U0 the patch is proportional to added bytes,
// so 20 MiB always covers the scanner's 16 MiB total cap; larger pushes end
// up scan-incomplete (approvable) instead of hitting the git output limit.
const SCAN_OUTPUT_LIMIT=20*1024*1024;
import {secretScanPreflightRequestSchema,secretApprovalRequestSchema} from '../../packages/contracts/workspace-secret-scan.ts';
import type {FastifyInstance} from 'fastify';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import { Sha256Hex } from '../../packages/contracts/hashing.ts';
import type {Service} from '../../packages/core/service.ts';
import {HarnessError} from '../../packages/contracts/index.ts';
import {MANUAL_EDIT_LIMITS,manualEditCapabilityV1,manualEditSaveRequestV1,manualEditSaveResponseV1} from '../../packages/contracts/manual-edit.ts';
import {integrationIdSchema} from '../../packages/contracts/integrations.ts';
import {ComparisonFileRequestSchema,ComparisonScopeSchema,GitHistoryCommitQuerySchema,GitHistoryFileQuerySchema,GitHistoryQuerySchema} from '../../packages/contracts/code-review.ts';
import {workspaceHost,githubFor} from './workspace-host.ts';
import {registerEnvironmentRoutes} from './environment-routes.ts';
import {registerHookRoutes} from './hook-routes.ts';
import {registerNetworkProxyRoutes} from './network-proxy-routes.ts';
import {registerAgentFilePolicyRoutes} from './agent-file-policy-routes.ts';
import {registerIntegrationSecretReferenceRoutes} from './integration-secret-reference-routes.ts';
import {registerGitHubAuthRoutes} from './github-auth-routes.ts';
import {SplitWorkspaceRepository} from '../../packages/core/split-workspace.ts';
import {WorkspaceActionOutcomes} from '../../packages/workspace/action-outcomes.ts';
import {PublishService} from '../../packages/workspace/publish.ts';
import {workspaceActionTypeSchema,workspaceActionOperationSchema} from '../../packages/contracts/workspace-action-outcomes.ts';
import {LINE_ATTRIBUTION_LIMITS,lineAttributionRequestSchema} from '../../packages/contracts/file-line-attribution.ts';
import {projectPullRequestListResponseSchema} from '../../packages/contracts/workspace.ts';
import {capabilityEnabled} from '../../packages/core/capability-flags.ts';
import {EditJournal,workspaceOwnerScope} from '../../packages/workspace/edit-journal.ts';
import {SelectiveCommitService} from '../../packages/workspace/selective-commit.ts';
import {CheckpointService} from '../../packages/workspace/checkpoints.ts';
import type {CheckpointScope} from '../../packages/contracts/workspace-checkpoints.ts';
import {terminalDirectorySelectionSchema} from '../../packages/workspace/terminal-directory.ts';
import {storedExecutionArchiveMarker,storedExecutionOperation,storedExecutionThread} from '../../packages/core/execution-context-state.ts';

const identifier=z.string().regex(/^[a-zA-Z0-9:_.-]{1,200}$/),record=z.record(z.string(),z.unknown());
const envelope=z.strictObject({id:identifier,type:z.string().min(1).max(100),payload:record,threadId:identifier.optional()});
const querySchema=z.strictObject({threadId:identifier.optional(),path:z.string().max(1024).optional()});
const pullQuerySchema=querySchema.extend({linked:z.literal('1').optional()});
interface LinkedPullRequest{projectId:string;threadId?:string;repo:string;item:{number:number;[key:string]:unknown};linkedAt?:string}
/** Registered beneath the existing host/origin/cookie/CSRF hooks. */
export function registerWorkspaceRoutes(app:FastifyInstance,service:Service){
 const split=new SplitWorkspaceRepository(service.store);
 app.get('/api/split-workspace/profiles',async request=>{const query=z.strictObject({workspaceId:identifier.optional()}).parse(request.query);return split.readProfiles(query.workspaceId??'workspace');});
 app.get('/api/split-workspace',async request=>{const query=z.strictObject({workspaceId:identifier.optional()}).parse(request.query);return split.read(query.workspaceId??'workspace');});
 app.post('/api/split-workspace/commands',{bodyLimit:128*1024},async request=>split.command(envelope.parse(request.body)));
 registerEnvironmentRoutes(app,service);
 registerHookRoutes(app,service);
 registerNetworkProxyRoutes(app,service);
 registerAgentFilePolicyRoutes(app,service);
 const host=workspaceHost(service),{projects,terminals}=host,github=githubFor(host);projects.workspace.migrateProjects();
 registerIntegrationSecretReferenceRoutes(app,host);
 const actionOutcomes=new WorkspaceActionOutcomes(projects,github);
 const publish=new PublishService(projects,github,actionOutcomes),publishQuery=z.strictObject({threadId:identifier});
 app.get('/api/projects/:projectId/publish/draft',async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId}=publishQuery.parse(request.query);
  return publish.draft(projectId,threadId);
 });
 app.post('/api/projects/:projectId/publish',{bodyLimit:128*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params);
  return publish.execute(projectId,request.body);
 });
 app.get('/api/projects/:projectId/publish',async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId}=publishQuery.parse(request.query);
  return publish.read(projectId,threadId);
 });
 // Dependency vulnerability check (workspace.dependencyCheckV1): sealed local
 // inventory, approved egress, scoped evidence. Everything gates on the flag.
 const depScan=host.dependencyScan;
 const depEnabled=()=>depScan!==undefined&&capabilityEnabled('workspace.dependencyCheckV1');
 const depScope=async(projectId:string,threadId:string|undefined)=>{
  const bound=await projects.binding(projectId,threadId);
  return{root:bound.path,owner:workspaceOwnerScope(projectId,threadId,bound.workspace)};
 };
 const depGithubOrigin=async(projectId:string,threadId:string|undefined)=>{
  try{const{repo}=await github.repo(projectId,threadId);const split=repo.split('/');return split.length===2?{owner:split[0],repo:split[1]}:null;}catch{return null;}
 };
 app.get('/api/projects/:projectId/dependency-check/capability',async request=>{
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId}=querySchema.parse(request.query);
  if(!depEnabled())return{available:false};
  await depScope(projectId,threadId);
  return depScan!.capability(await depGithubOrigin(projectId,threadId));
 });
 app.post('/api/projects/:projectId/dependency-check/scan',{bodyLimit:64*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=z.strictObject({threadId:identifier,sources:z.strictObject({github:z.boolean().optional()}).optional()}).parse(request.body);
  if(!depEnabled())throw new HarnessError('CAPABILITY_DENIED','Dependency check is disabled.');
  const{root,owner}=await depScope(projectId,input.threadId);
  const githubOrigin=input.sources?.github?await depGithubOrigin(projectId,input.threadId):null;
  const op=await depScan!.prepare({projectId,threadId:input.threadId,binding:{root,owner},sources:{github:githubOrigin!=null},githubOrigin:githubOrigin??undefined});
  depScan!.markStale(owner,op.preconditions.inputDigest!);
  service.store.internal('operation.prepared',input.threadId,()=>{service.store.put('operation',op.id,input.threadId,op);return op;});
  return op;
 });
 app.post('/api/projects/:projectId/dependency-check/scan/run',{bodyLimit:64*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=z.strictObject({threadId:identifier,operationId:identifier}).parse(request.body);
  if(!depEnabled())throw new HarnessError('CAPABILITY_DENIED','Dependency check is disabled.');
  const op=storedExecutionOperation(service.store,input.operationId);
  if(!op||op.threadId!==input.threadId||op.kind!=='integration.dependency.scan'||!op.approved||!['prepared','running','succeeded','failed','cancelled','unknown'].includes(op.status))throw new HarnessError('APPROVAL_REQUIRED','Approve this prepared check first');
  if((op.args as{owner?:{projectId?:string}}).owner?.projectId!==projectId)throw new HarnessError('CAPABILITY_DENIED','The check belongs to another project.');
  if(op.status!=='prepared')return op;
  void service.dispatchOperation(op.id).catch(()=>{});
  return {...op,status:'running'};
 });
 app.get('/api/projects/:projectId/dependency-check/scan/status',async request=>{
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId,operationId}=querySchema.extend({operationId:identifier}).parse(request.query);
  if(!depEnabled())throw new HarnessError('CAPABILITY_DENIED','Dependency check is disabled.');
  const op=storedExecutionOperation(service.store,operationId);
  if(!op||op.threadId!==threadId||op.kind!=='integration.dependency.scan')throw new HarnessError('NOT_FOUND','Dependency check not found');
  if((op.args as{owner?:{projectId?:string}}).owner?.projectId!==projectId)throw new HarnessError('CAPABILITY_DENIED','The check belongs to another project.');
  return{id:op.id,status:op.status,...(op.error?{error:op.error}:{})};
 });
 app.post('/api/projects/:projectId/dependency-check/scan/cancel',{bodyLimit:64*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=z.strictObject({threadId:identifier,operationId:identifier}).parse(request.body);
  if(!depEnabled())throw new HarnessError('CAPABILITY_DENIED','Dependency check is disabled.');
  const op=depScan!.cancel(input.operationId,input.threadId);
  if((op.args as{owner?:{projectId?:string}}).owner?.projectId!==projectId)throw new HarnessError('CAPABILITY_DENIED','The check belongs to another project.');
  return op;
 });
 app.get('/api/projects/:projectId/dependency-check/result',async request=>{
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId,...q}=querySchema.extend({scanId:identifier.optional(),cursor:z.string().max(64).optional()}).parse(request.query);
  if(!depEnabled())return{available:false};
  const{owner}=await depScope(projectId,threadId);
  return depScan!.read(owner,{scanId:q.scanId,cursor:q.cursor});
 });
 // Read-only inspection uses POST so private journal payloads never enter URLs.
 app.post('/api/projects/:projectId/action-outcomes/inspect',{bodyLimit:1024*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),operation=workspaceActionOperationSchema.parse(request.body);
  if(operation.selection.owner.projectId!==projectId)throw new HarnessError('CAPABILITY_DENIED','The action belongs to another project.');
  return actionOutcomes.inspect(operation);
 });
 registerGitHubAuthRoutes(app,github.auth);
 const activeAttribution=new Set<AbortController>();
 app.addHook('preClose',async()=>{for(const controller of activeAttribution)controller.abort();});
 app.addHook('onClose',async()=>{await terminals.dispose();await projects.dispose();});
 app.get('/api/workspace',async()=>projects.workspace.read());
 app.post('/api/workspace/commands',{bodyLimit:1024*1024},async request=>{const input=envelope.parse(request.body);return input.type==='workspace.project.connect'?projects.connect(input):projects.workspace.command(input);});
 app.get('/api/projects/:projectId/context',async request=>{const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId}=querySchema.parse(request.query);return projects.context(projectId,threadId);});
 app.get('/api/projects/:projectId/git',async request=>{const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId}=querySchema.parse(request.query);return projects.gitStatus(projectId,threadId);});
 app.get('/api/projects/:projectId/script-suggestions',async(request,reply)=>{reply.header('Cache-Control','no-store');const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId}=querySchema.parse(request.query);return projects.scriptSuggestions(projectId,threadId);});
 // Local-only remote sync read (plan #1626 R1/R7): never fetches; always recompute.
 app.get('/api/projects/:projectId/git/sync',async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId}=querySchema.parse(request.query);
  return projects.gitSync(projectId,threadId);
 });
 // Read-only comparison dependencies; retain existing action/review routes verbatim.
 app.get('/api/projects/:projectId/git/comparison',async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId,scope}=ComparisonScopeSchema.extend({threadId:identifier.optional()}).parse(request.query);
  return projects.gitComparison(projectId,threadId,{scope});
 });
 app.get('/api/projects/:projectId/git/comparison/file',async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId,...input}=ComparisonFileRequestSchema.extend({threadId:identifier.optional()}).parse(request.query);
  return projects.gitComparisonFile(projectId,threadId,input);
 });
 // Read-only Git history. The server owns paging cursors and snapshot expiry.
 app.get('/api/projects/:projectId/git/history',async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId,cursor}=GitHistoryQuerySchema.parse(request.query);
  return projects.gitHistory(projectId,threadId,{cursor});
 });
 app.get('/api/projects/:projectId/git/history/commit',async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId,...input}=GitHistoryCommitQuerySchema.parse(request.query);
  return projects.gitHistoryCommit(projectId,threadId,input);
 });
 app.get('/api/projects/:projectId/git/history/file',async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId,...input}=GitHistoryFileQuerySchema.parse(request.query);
  return projects.gitHistoryFile(projectId,threadId,input);
 });
 app.get('/api/projects/:projectId/pull-requests/:number/comparison',async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId,number}=z.object({projectId:identifier,number:z.coerce.number().int().positive()}).parse(request.params),{threadId}=z.strictObject({threadId:identifier.optional()}).parse(request.query);
  return github.comparison(projectId,threadId,number);
 });
 app.get('/api/projects/:projectId/pull-request-comparison/file',async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId,...input}=ComparisonFileRequestSchema.extend({threadId:identifier.optional()}).parse(request.query);
  return github.comparisonFile(projectId,threadId,input);
 });
 app.get('/api/projects/:projectId/files',async request=>{const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId,path,terminalLaunch}=querySchema.extend({terminalLaunch:z.literal('1').optional()}).parse(request.query);return projects.files(projectId,threadId,path,terminalLaunch==='1');});
 app.get('/api/projects/:projectId/file',async request=>{const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId,path}=querySchema.parse(request.query);return projects.file(projectId,threadId,z.string().min(1).parse(path));});
 app.post('/api/projects/:projectId/file/line-attribution',{bodyLimit:LINE_ATTRIBUTION_LIMITS.requestBodyBytes},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=lineAttributionRequestSchema.parse(request.body);
  const controller=new AbortController();
  const abort=()=>controller.abort(),closed=()=>{if(!reply.raw.writableFinished)abort();};
  activeAttribution.add(controller);
  request.raw.once('aborted',abort);reply.raw.once('close',closed);
  if(request.raw.aborted||reply.raw.destroyed)abort();
  try{return await projects.fileLineAttribution(projectId,input,controller.signal);}
  finally{activeAttribution.delete(controller);request.raw.off('aborted',abort);reply.raw.off('close',closed);}
 });
 app.get('/api/projects/:projectId/file/image',async(request,reply)=>{
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId,path}=querySchema.parse(request.query),image=await projects.fileImage(projectId,threadId,z.string().min(1).parse(path));
  reply.header('Content-Type',image.mime).header('Content-Security-Policy',"sandbox; default-src 'none'").header('X-Content-Type-Options','nosniff').header('Cache-Control','no-store').header('X-File-Sha256',image.sha256);
  return image.bytes;
 });
 app.get('/api/projects/:projectId/file/edit-capability',async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId}=z.strictObject({threadId:identifier.optional()}).parse(request.query);
  if(!capabilityEnabled('workspace.manualEditV1'))return manualEditCapabilityV1.parse({available:false,checkpoints:false,reason:'flag_off'});
  const checkpoints=capabilityEnabled('workspace.checkpointsV1');
  if(threadId&&storedExecutionArchiveMarker(service.store,threadId))return manualEditCapabilityV1.parse({available:false,checkpoints,reason:'archived'});
  const thread=threadId?storedExecutionThread(service.store,threadId):undefined;
  if(thread&&(thread.kind==='side'||thread.kind==='delegate'||thread.sideParentId))return manualEditCapabilityV1.parse({available:false,checkpoints,reason:'thread_kind'});
  try{await projects.binding(projectId,threadId);return manualEditCapabilityV1.parse({available:true,checkpoints});}
  catch{return manualEditCapabilityV1.parse({available:false,checkpoints,reason:'no_project'});}
 });
 app.post('/api/projects/:projectId/file/save',{bodyLimit:MANUAL_EDIT_LIMITS.bodyLimit},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!capabilityEnabled('workspace.manualEditV1'))throw new HarnessError('CAPABILITY_DENIED','Manual editing is disabled.');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=manualEditSaveRequestV1.parse(request.body);
  const checkpointsOn=capabilityEnabled('workspace.checkpointsV1'),bound=await projects.binding(projectId,input.threadId),owner=workspaceOwnerScope(projectId,input.threadId,bound.workspace);
  let checkpoint:'captured'|'excluded'|'unavailable'|'disabled'=checkpointsOn?'excluded':'disabled',checkpointId:string|undefined;
  const result=await projects.saveFile(projectId,input.threadId,input.path,input.text,input.expectedSha256,checkpointsOn?async (preimage,identity)=>{
   try{
    const stored=await checkpoints.createFromBytes({owner,files:[{path:input.path,data:preimage,identity}],label:'Manual edit: '+input.path,provenance:{kind:'manual_edit',operationId:'man-'+randomUUID()}});
    checkpointId=stored.id;checkpoint=stored.files.length>0?'captured':'excluded';
   }catch{checkpoint='unavailable';}
  }:undefined);
  return manualEditSaveResponseV1.parse({sha256:result.sha256,bytes:result.bytes,checkpoint,...(checkpointId?{checkpointId}:{})});
 });
 app.get('/api/projects/:projectId/file/github-link',async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId,path,sha256}=querySchema.extend({sha256:z.string().regex(/^[0-9a-f]{64}$/i)}).parse(request.query);
  return projects.githubFileLink(projectId,threadId,z.string().min(1).parse(path),sha256);
 });
 app.get('/api/projects/:projectId/pull-requests',async request=>{
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId,linked}=pullQuerySchema.parse(request.query);
  const projectItem=(item:{number:number;[key:string]:unknown})=>({number:item.number,title:item.title,url:item.url,state:item.state});
  if(!linked){const result=await github.list(projectId,threadId);return projectPullRequestListResponseSchema.parse({repo:result.repo,items:result.items.map(projectItem)});}
  await projects.binding(projectId,threadId);const{repo}=await github.repo(projectId,threadId);
  const saved=service.store.all<LinkedPullRequest>('linkedPullRequest').filter(value=>value.projectId===projectId&&(value.threadId??null)===(threadId??null)&&value.repo===repo).sort((a,b)=>(a.linkedAt??'').localeCompare(b.linkedAt??''));
  return projectPullRequestListResponseSchema.parse({repo,items:[...new Map(saved.map(value=>[value.item.number,projectItem(value.item)])).values()]});
 });
 app.get('/api/projects/:projectId/pull-requests/:number',async request=>{const{projectId,number}=z.object({projectId:identifier,number:z.coerce.number().int().positive()}).parse(request.params),{threadId,refresh}=z.strictObject({threadId:identifier.optional(),path:z.string().max(1024).optional(),refresh:z.literal('1').optional()}).parse(request.query);return github.details(projectId,threadId,number,refresh==='1');});
 // M18 CI failure evidence. The capability flag is enforced inside failedChecks.
 app.get('/api/projects/:projectId/pull-requests/:number/failures',async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const{projectId,number}=z.object({projectId:identifier,number:z.coerce.number().int().positive()}).parse(request.params),{threadId,refresh}=z.strictObject({threadId:identifier.optional(),refresh:z.literal('1').optional()}).parse(request.query);
  return github.failedChecks(projectId,threadId,number,{refresh:refresh==='1'});
 });
 // M08 managed-workspace checkpoints. The owner is always recomputed from the
 // thread's managed binding server-side; a client-supplied owner must match.
 const ownerPayload=z.strictObject({projectId:identifier,threadId:identifier.nullable(),workingCopyId:identifier.nullable(),binding:Sha256Hex});
 const checkpointBody=z.strictObject({owner:ownerPayload,threadId:identifier.optional()});
 const checkpointOwner=async(projectId:string,threadId:string|undefined)=>{
  const bound=await projects.binding(projectId,threadId);
  return{root:bound.path,owner:workspaceOwnerScope(projectId,threadId,bound.workspace)};
 };
 const admitOwner=(computed:CheckpointScope,presented:unknown)=>{const owner=ownerPayload.parse(presented);if(JSON.stringify(owner)!==JSON.stringify(computed))throw new HarnessError('CAPABILITY_DENIED','The checkpoint owner does not match this thread.');};
 app.get('/api/projects/:projectId/checkpoints/capability',async request=>{
  const{projectId}=z.object({projectId:identifier}).parse(request.params),{threadId}=querySchema.parse(request.query);
  if(!capabilityEnabled('workspace.checkpointsV1'))return{available:false,restore:capabilityEnabled('workspace.restoreV1')};
  try{const{owner}=await checkpointOwner(projectId,threadId);return{available:true,restore:capabilityEnabled('workspace.restoreV1'),selective:capabilityEnabled('workspace.provenanceV1'),owner};}
  catch{return{available:false,restore:capabilityEnabled('workspace.restoreV1'),selective:capabilityEnabled('workspace.provenanceV1')};}
 });
 const checkpoints=new CheckpointService(service.store);
 // Discards snapshot the file under workspace.checkpointsV1 so the edit can be
 // recovered from History; a checkpoint failure aborts the discard untouched.
 if(projects.options)projects.options.beforeDiscard=async input=>{
  if(!capabilityEnabled('workspace.checkpointsV1'))return;
  const{owner,root}=await checkpointOwner(input.projectId,input.threadId);
  const snapshot=await checkpoints.create({owner,root,paths:input.paths,label:'Before discard',provenance:{kind:'discard_backup',operationId:input.operationId}});
  // A path the checkpoint skipped (binary, oversized, secret-named) has no
  // History backup, so discarding it would lose the edit the dialog promised to keep.
  const excluded=snapshot.exclusions.filter(entry=>input.paths.includes(entry.path));
  if(excluded.length)throw new HarnessError('UNSUPPORTED_PATH',`No History backup can be kept for ${excluded.map(entry=>entry.path).join(', ')} (${excluded[0]!.reason}), so the discard was cancelled.`);
 };
 app.post('/api/projects/:projectId/checkpoints/save',{bodyLimit:64*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!capabilityEnabled('workspace.checkpointsV1'))throw new HarnessError('CAPABILITY_DENIED','File checkpoints are disabled.');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=checkpointBody.extend({label:z.string().trim().min(1).max(100).optional()}).parse(request.body);
  const threadId=input.threadId??input.owner.threadId??undefined;
  const{owner,root}=await checkpointOwner(projectId,threadId);admitOwner(owner,input.owner);
  const status=await projects.gitStatus(projectId,threadId);
  const paths=status.files.map(file=>file.path).filter(path=>path.split('/').at(-1)!=='.harness-directory-guard');
  if(!paths.length)throw new HarnessError('INVALID_INPUT','There are no changed files to save.');
  if(paths.length>100)throw new HarnessError('RESOURCE_LIMIT','Save points capture at most 100 changed files.');
  return checkpoints.create({owner,root,paths,label:input.label??'Manual save point',provenance:{kind:'user_savepoint',operationId:'save-'+randomUUID()}});
 });
 const selectiveCommits=new SelectiveCommitService(projects,new EditJournal(service.store));
 // §4: secret-scan preflight + approval routes (issue #1331 T05).
 app.post('/api/projects/:projectId/secret-scan',{bodyLimit:64*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!capabilityEnabled('workspace.secretScanV1'))throw new HarnessError('CAPABILITY_DENIED','Secret scanning is not available on this host.');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=secretScanPreflightRequestSchema.parse(request.body),scanHost=projects.secretScanHost();
  if(!scanHost.active())throw new HarnessError('CAPABILITY_DENIED','Secret checks are turned off in settings.');
  const status=await projects.gitStatus(projectId,input.threadId);
  if(input.scope==='commit'){
   if(input.revision!==undefined&&input.revision!==status.revision)throw new HarnessError('REVISION_CHANGED','The worktree changed. Refresh before running the check.');
   let result;
   try{result=scanDiff(status.stagedDiff,{scope:'commit',fingerprintKey:scanHost.key()});}
   catch(error){throw new HarnessError('SECRET_SCAN_FAILED','The secret check failed.',{cause:String(error)});}
   const scanId=scanHost.record({projectId,threadId:input.threadId,scope:'commit',binding:{revision:status.revision},result});
   return{scanId,result};
  }
  if(input.head!==undefined&&input.head!==status.head)throw new HarnessError('REVISION_CHANGED','The worktree changed. Refresh before running the check.');
  const{path}=await projects.binding(projectId,input.threadId);
  try{
   const outgoingEntries=(await projects.git(path,['rev-list','--parents','-n','201',status.head,'--not','--remotes'])).trim().split('\n').filter(Boolean).slice(0,201);
   const commitCap=200,capped=outgoingEntries.length>commitCap,scanEntries=(capped?outgoingEntries.slice(0,commitCap):outgoingEntries).reverse().map((line)=>line.split(' '));
   const merged={findings:[] as import('../../packages/workspace/secret-scan.ts').SecretScanResultV1['findings'],skipped:[] as import('../../packages/workspace/secret-scan.ts').SecretScanResultV1['skipped'],incompleteReasons:new Set<string>()};
   if(capped)merged.incompleteReasons.add('commit-cap');
   for(const entry of scanEntries){
    const sha=entry[0],isMerge=entry.length>2,isOctopus=entry.length>3;
    // See github.ts: --remerge-diff scans exactly what a merge itself introduces.
    // --remerge-diff silently emits no patch for octopus merges: treat as unchecked.
    if(isOctopus){merged.incompleteReasons.add('unreadable');continue;}
    let diff;
    try{diff=await projects.git(path,['show',...(isMerge?['--remerge-diff']:[]),'--unified=0','--full-index','--no-ext-diff','--no-textconv','--format=','--patch',sha],undefined,undefined,SCAN_OUTPUT_LIMIT);}
    catch(error){
     if(error instanceof HarnessError&&error.code==='RESOURCE_LIMIT'){merged.incompleteReasons.add('unreadable');continue;}
     throw error;
    }
    const part=scanDiff(diff,{scope:'push',fingerprintKey:scanHost.key(),commit:{sha}});
    merged.findings.push(...part.findings);
    merged.skipped.push(...part.skipped);
    if(part.incomplete!==false)for(const reason of part.incomplete.reasons)merged.incompleteReasons.add(reason);
   }
   merged.findings.sort((a,b)=>a.path.localeCompare(b.path)||a.line-b.line);
     if(merged.findings.length>SECRET_SCAN_FINDING_CAP){merged.findings.length=SECRET_SCAN_FINDING_CAP;merged.incompleteReasons.add('finding-cap');}
   const result:import('../../packages/workspace/secret-scan.ts').SecretScanResultV1={version:1,rulesVersion:SECRET_SCAN_RULES_VERSION,scope:'push',findings:merged.findings,skipped:merged.skipped,incomplete:merged.incompleteReasons.size===0?false:{reasons:[...merged.incompleteReasons] as never}};
   const scanId=scanHost.record({projectId,threadId:input.threadId,scope:'push',binding:{head:status.head,branch:status.branch??''},result});
   return{scanId,result};
  }catch(error){
   if(error instanceof HarnessError)throw error;
   throw new HarnessError('SECRET_SCAN_FAILED','The secret check failed.',{cause:String(error)});
  }
 });
 app.post('/api/projects/:projectId/secret-scan/approve',{bodyLimit:64*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!capabilityEnabled('workspace.secretScanV1'))throw new HarnessError('CAPABILITY_DENIED','Secret scanning is not available on this host.');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=secretApprovalRequestSchema.parse(request.body);
  return projects.secretScanHost().approve({projectId,threadId:input.threadId,scanId:input.scanId,fingerprints:input.fingerprints,acknowledgedHigh:input.acknowledgedHigh});
 });

 app.post('/api/projects/:projectId/selective/preview',{bodyLimit:64*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!capabilityEnabled('workspace.provenanceV1'))throw new HarnessError('CAPABILITY_DENIED','Selective commit is disabled.');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=checkpointBody.parse(request.body);
  const threadId=input.threadId??input.owner.threadId??undefined;
  if(!threadId)throw new HarnessError('INVALID_INPUT','Choose the owning conversation before reviewing a selective commit.');
  const{owner}=await checkpointOwner(projectId,threadId);admitOwner(owner,input.owner);
  return selectiveCommits.preview(projectId,threadId,owner);
 });
 app.post('/api/projects/:projectId/selective/approve',{bodyLimit:1024*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!capabilityEnabled('workspace.provenanceV1'))throw new HarnessError('CAPABILITY_DENIED','Selective commit is disabled.');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=checkpointBody.extend({
   expectedHead:z.string().regex(/^[0-9a-f]{40}$/),branch:z.string().trim().min(1).max(200),message:z.string().trim().min(1).max(4000),
   selectedHunks:z.array(z.strictObject({path:z.string().min(1).max(1024),index:z.number().int().nonnegative(),digest:Sha256Hex})).min(1).max(2000),
  }).parse(request.body);
  const threadId=input.threadId??input.owner.threadId??undefined;
  if(!threadId)throw new HarnessError('INVALID_INPUT','Choose the owning conversation before approving a selective commit.');
  const{owner}=await checkpointOwner(projectId,threadId);admitOwner(owner,input.owner);
  return selectiveCommits.approve(projectId,threadId,{expectedHead:input.expectedHead,branch:input.branch,selectedHunks:input.selectedHunks,message:input.message,scope:owner});
 });
 app.post('/api/projects/:projectId/selective/commit',{bodyLimit:1024*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!capabilityEnabled('workspace.provenanceV1'))throw new HarnessError('CAPABILITY_DENIED','Selective commit is disabled.');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=checkpointBody.extend({
   expectedHead:z.string().regex(/^[0-9a-f]{40}$/),approvalId:identifier,secretApprovalId:identifier.optional(),message:z.string().trim().min(1).max(4000),
   selectedHunks:z.array(z.strictObject({path:z.string().min(1).max(1024),index:z.number().int().nonnegative(),digest:Sha256Hex})).min(1).max(2000),
  }).parse(request.body);
  const threadId=input.threadId??input.owner.threadId??undefined;
  if(!threadId)throw new HarnessError('INVALID_INPUT','Choose the owning conversation before committing.');
  const{owner}=await checkpointOwner(projectId,threadId);admitOwner(owner,input.owner);
  return selectiveCommits.commit(projectId,threadId,{expectedHead:input.expectedHead,selectedHunks:input.selectedHunks,message:input.message,approvalId:input.approvalId,...(input.secretApprovalId!==undefined?{secretApprovalId:input.secretApprovalId}:{}),scope:owner});
 });
 app.post('/api/projects/:projectId/checkpoints/list',{bodyLimit:64*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!capabilityEnabled('workspace.checkpointsV1'))throw new HarnessError('CAPABILITY_DENIED','File checkpoints are disabled.');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=checkpointBody.extend({cursor:z.string().max(128).optional()}).parse(request.body);
  const{owner}=await checkpointOwner(projectId,input.threadId??input.owner.threadId??undefined);admitOwner(owner,input.owner);
  return checkpoints.list(owner,{cursor:input.cursor});
 });
 app.post('/api/projects/:projectId/checkpoints/detail',{bodyLimit:64*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!capabilityEnabled('workspace.checkpointsV1'))throw new HarnessError('CAPABILITY_DENIED','File checkpoints are disabled.');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=checkpointBody.extend({checkpointId:identifier}).parse(request.body);
  const{owner}=await checkpointOwner(projectId,input.threadId??input.owner.threadId??undefined);admitOwner(owner,input.owner);
  return checkpoints.detail(owner,input.checkpointId);
 });
 app.post('/api/projects/:projectId/checkpoints/review',{bodyLimit:256*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!capabilityEnabled('workspace.checkpointsV1'))throw new HarnessError('CAPABILITY_DENIED','File checkpoints are disabled.');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=checkpointBody.extend({checkpointId:identifier,paths:z.array(z.string().min(1).max(1024)).min(1).max(100)}).parse(request.body);
  const{owner,root}=await checkpointOwner(projectId,input.threadId??input.owner.threadId??undefined);admitOwner(owner,input.owner);
  return checkpoints.review(owner,input.checkpointId,{paths:input.paths,root});
 });
 app.post('/api/projects/:projectId/checkpoints/restore/plan',{bodyLimit:256*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!capabilityEnabled('workspace.restoreV1'))throw new HarnessError('CAPABILITY_DENIED','Checkpoint restore is disabled.');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=checkpointBody.extend({checkpointId:identifier,selectedPaths:z.array(z.string().min(1).max(1024)).min(1).max(100),approvalId:identifier}).parse(request.body);
  const{owner,root}=await checkpointOwner(projectId,input.threadId??input.owner.threadId??undefined);admitOwner(owner,input.owner);
  return checkpoints.planRestore(owner,{checkpointId:input.checkpointId,root,selectedPaths:input.selectedPaths,approvalId:input.approvalId});
 });
 app.post('/api/projects/:projectId/checkpoints/restore/apply',{bodyLimit:64*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!capabilityEnabled('workspace.restoreV1'))throw new HarnessError('CAPABILITY_DENIED','Checkpoint restore is disabled.');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=checkpointBody.extend({planId:identifier,approvalId:identifier}).parse(request.body);
  const{owner,root}=await checkpointOwner(projectId,input.threadId??input.owner.threadId??undefined);admitOwner(owner,input.owner);
  return checkpoints.applyRestore(owner,{planId:input.planId,approvalId:input.approvalId,root});
 });
 app.post('/api/projects/:projectId/checkpoints/restore/reconcile',{bodyLimit:64*1024},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!capabilityEnabled('workspace.restoreV1'))throw new HarnessError('CAPABILITY_DENIED','Checkpoint restore is disabled.');
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=checkpointBody.extend({planId:identifier}).parse(request.body);
  const{owner,root}=await checkpointOwner(projectId,input.threadId??input.owner.threadId??undefined);admitOwner(owner,input.owner);
  // Reconcile reads only: it reports what an interrupted apply left on disk
  // and settles the plan into a terminal state, so it needs no approval.
  return checkpoints.reconcileRestore(owner,{planId:input.planId,root});
 });
 app.post('/api/projects/:projectId/actions',{bodyLimit:1024*1024},async(request,reply)=>{
  const{projectId}=z.object({projectId:identifier}).parse(request.params),input=envelope.parse(request.body);
  if(workspaceActionTypeSchema.safeParse(input.type).success){
   reply.header('Cache-Control','no-store');
   const outcome=await actionOutcomes.execute(projectId,input);
   if(outcome.state==='confirmed')return outcome.receipt;
   reply.code(outcome.state==='revoked'?403:409);
   // Secret-scan refusals carry their real code and masked details (R08/R16).
   if((outcome as {reason?:{code:string;message:string;details?:unknown}}).reason){
    const reason=(outcome as {reason:{code:string;message:string;details?:unknown}}).reason;
    return{...outcome,error:{code:reason.code,message:reason.message,details:{state:outcome.state,operationId:input.id,...(typeof reason.details==='object'&&reason.details!==null?reason.details as object:{})}}};
   }
   const code=outcome.state==='revoked'?'CAPABILITY_DENIED':outcome.state==='not-applied'?'REVISION_CHANGED':'ACTION_UNCERTAIN';
   const message=outcome.state==='revoked'?'Project access changed. Refresh before acting.':outcome.state==='not-applied'?'The reviewed changes are out of date. Refresh before acting.':'The outcome is uncertain. Inspect the original action before retrying.';
   return{...outcome,error:{code,message,details:{state:outcome.state,operationId:input.id}}};
  }
  if(input.type==='run-script'){
   reply.header('Cache-Control','no-store');
   const {scriptId,expectedThreadEpoch}=z.strictObject({
    scriptId:identifier,
    expectedThreadEpoch:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
   }).parse(input.payload);
   return terminals.runScript(projectId,input.threadId,scriptId,input.id,expectedThreadEpoch);
  }
  const existing=service.store.receipt({...input,type:'project.'+input.type,payload:{...input.payload,projectId}});if(existing)return existing;
  const command={...input,type:'project.'+input.type,payload:{...input.payload,projectId}},p=input.payload,binding=await projects.binding(projectId,input.threadId);
  if(input.type==='refresh'){const context=await projects.context(projectId,input.threadId);return service.store.command(command,()=>context);}
  if(input.type==='link-pr'){const pullNumber=z.number().int().positive().parse(p.number),details=await github.details(projectId,input.threadId,pullNumber),key=JSON.stringify([projectId,input.threadId??null,details.repo,pullNumber]);return service.store.command(command,()=>{service.store.put('linkedPullRequest',key,input.threadId??null,{projectId,threadId:input.threadId,...details,linkedAt:new Date().toISOString()});return details;});}
  if(input.type==='add-script'){const script={id:randomUUID(),projectId,name:z.string().trim().min(1).max(100).parse(p.name),command:z.string().trim().min(1).max(8000).parse(p.command)};return service.store.command(command,()=>{service.store.put('projectScript',script.id,null,script);return script;});}
  if(input.type==='branch'){
   const intent=service.store.get('workspaceAction',input.id);if(intent)throw new HarnessError('ACTION_UNCERTAIN','This action already started. Refresh Git status before trying a new action.');
   service.store.internal('project.action.started',input.threadId??null,()=>service.store.put('workspaceAction',input.id,input.threadId??null,{command,status:'started'}));
   const current=await projects.gitStatus(projectId,input.threadId);if(p.expectedHead!==undefined&&p.expectedHead!==current.head)throw new HarnessError('REVISION_CHANGED','The reviewed commit changed.');
   const result=await projects.gitAction(projectId,input.threadId,{type:input.type,revision:z.string().length(64).parse(p.revision),...(p.paths?{paths:z.array(z.string()).parse(p.paths)}:{}),...(p.message?{message:z.string().parse(p.message)}:{}),...(p.name?{name:z.string().parse(p.name)}:{})});return service.store.command(command,()=>{service.store.put('workspaceAction',input.id,input.threadId??null,{status:'succeeded'});return result;});
  }
  if(input.type==='open-editor'){const{spawn}=await import('node:child_process');if(process.platform!=='win32')throw new HarnessError('UNAVAILABLE','This editor launcher is available on Windows.');await new Promise<void>((accept,reject)=>{const child=spawn((process.env.SystemRoot??'C:/Windows')+'/explorer.exe',[binding.path],{windowsHide:true,stdio:'ignore'});child.once('spawn',()=>{child.unref();accept();});child.once('error',reject);});return{opened:true};}
  throw new HarnessError('INVALID_INPUT','Unknown project action.');
 });
 app.post('/api/terminals',{bodyLimit:4096},async request=>{const input=z.strictObject({projectId:identifier,threadId:identifier.optional(),terminalId:identifier.optional(),cols:z.number().int().optional(),rows:z.number().int().optional(),directory:terminalDirectorySelectionSchema.optional()}).parse(request.body);if(input.directory&&!input.terminalId)throw new HarnessError('INVALID_INPUT','A directory launch requires a caller terminal ID.');return terminals.open(input);});
 app.get('/api/terminals/:terminalId',async request=>{const{terminalId}=z.object({terminalId:identifier}).parse(request.params),p=z.strictObject({projectId:identifier,threadId:identifier.optional(),cursor:z.coerce.number().int().nonnegative().optional()}).parse(request.query);return terminals.read(terminalId,p.projectId,p.threadId,p.cursor);});
 app.post('/api/terminals/:terminalId/commands',{bodyLimit:128*1024},async request=>{const{terminalId}=z.object({terminalId:identifier}).parse(request.params),p=z.union([z.strictObject({projectId:identifier,threadId:identifier.optional(),type:z.literal('rename'),name:z.string().max(256)}),z.strictObject({projectId:identifier,threadId:identifier.optional(),type:z.enum(['input','resize','stop']),data:z.string().optional(),cols:z.number().optional(),rows:z.number().optional()})]).parse(request.body);return terminals.command(terminalId,p.projectId,p.threadId,p);});
 app.get('/api/integrations',async()=>({integrations:host.integrations?await host.integrations.inventory():[]}));
 app.post('/api/integrations/:integrationId/commands',{bodyLimit:1024*1024},async request=>{
  const{integrationId}=z.object({integrationId:integrationIdSchema}).parse(request.params),input=envelope.parse(request.body),p=input.payload,manager=host.integrations;
  if(!manager)throw new HarnessError('INTEGRATION_UNAVAILABLE','This host does not have bundled integrations configured.');
  const scope={authority:{kind:'local' as const},...(input.threadId?{threadId:input.threadId}:{}),...(typeof p.projectId==='string'?{projectId:p.projectId}:{})};
  if(input.type==='enable')return manager.enable(integrationId,scope);if(input.type==='disable')return manager.disable(integrationId,scope);if(input.type==='health')return manager.health(integrationId,scope);
  if(input.type==='configure'){if(integrationId==='context7'&&p.apiKey!==undefined){await host.context7Key?.(z.string().trim().max(4096).parse(p.apiKey));return manager.status(integrationId,scope);}return manager.configure(integrationId,p,scope);}
  return manager.command(integrationId,input.type,p,scope);
 });
}
