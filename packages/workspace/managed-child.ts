import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {HarnessError,type RunContext,type Thread,type ToolCall} from '../contracts/index.ts';
import type {Store} from '../storage/store.ts';
import {digest} from '../storage/store.ts';
import type {AgentWorkV1} from '../contracts/agent-work.ts';
import type {PlatformProof} from '../core/execution-policy.ts';
import {createWindowsContainerBackend,probeWindowsDockerBackend,windowsContainerConfigurationSha256,type WindowsContainerApprovedBackendConfiguration} from '../core/windows-container-backend.ts';
import type {ManagedChildAllocationInput,ManagedChildWorkspaceBindingV1} from '../contracts/managed-child-workspace.ts';
import type {ProjectTools} from './tools.ts';

const WORKER_SOURCE = String.raw`
const fs=require('fs'),path=require('path'),crypto=require('crypto');
function fail(message){console.error('GEN_ERROR '+JSON.stringify({message}));process.exit(2);}
function result(value){console.log('GEN_RESULT '+JSON.stringify(value));setTimeout(()=>{},500);}
const jobFile=process.argv[2];
if(!jobFile)fail('missing job file');
let job;try{job=JSON.parse(fs.readFileSync(jobFile,'utf8'));}catch(error){fail('invalid job file');}
const root=path.resolve('C:\\m03\\write0');
if(typeof job.path!=='string'||job.path.length>1024||job.path.includes('\0')||/^[a-zA-Z]:[\\/]|^[\\/]/.test(job.path))fail('invalid path');
const target=path.resolve(root,job.path);
if(target!==root&&!target.toLowerCase().startsWith((root+path.sep).toLowerCase()))fail('path escape');
try{
 if(job.operation==='write'){
  if(typeof job.text!=='string'||Buffer.byteLength(job.text,'utf8')>1024*1024)fail('invalid write payload');
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,job.text,'utf8');
  const bytes=fs.readFileSync(target);
  result({ok:true,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length});
 }else if(job.operation==='read'){
  const bytes=fs.readFileSync(target);
  if(bytes.length>1024*1024)fail('read payload too large');
  result({ok:true,text:bytes.toString('utf8'),sha256:crypto.createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length});
 }else fail('unsupported operation');
}catch(error){fail(error&&error.message?String(error.message):'operation failed');}
`;

function gitBlobSha(bytes:Buffer):string{
 return createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`),bytes])).digest('hex');
}
function sha256(bytes:Buffer|string):string{return createHash('sha256').update(bytes).digest('hex');}
function proofBackendConfiguration(backend:Record<string,unknown>):WindowsContainerApprovedBackendConfiguration{
 const pick=(name:keyof WindowsContainerApprovedBackendConfiguration)=>backend[name] as never;
 return {
  backendId:pick('backendId'),dockerPath:pick('dockerPath'),dockerHost:pick('dockerHost'),dockerCliSha256:pick('dockerCliSha256'),serverVersion:pick('serverVersion'),daemonId:pick('daemonId'),imageReference:pick('imageReference'),imageId:pick('imageId'),isolation:pick('isolation'),backendSourceBlobSha:pick('backendSourceBlobSha'),proofScriptBlobSha:pick('proofScriptBlobSha'),platformProofRef:pick('platformProofRef'),
 };
}
interface ProofArtifact{
 overall:string;proofKind:string;endedAt:string;
 source:{proofScriptBlobSha:string;backendBlobSha:string;worktreeCleanBeforeProof:boolean};
 backend:Record<string,unknown>&{configurationSha256:string;backendId:string;platformProofRef:string;backendSourceBlobSha:string;proofScriptBlobSha:string};
}
export interface ManagedChildWorkspaceHooksOptions{
 store:Store;
 projects:ProjectTools;
 proofPath?:string;
 backendSourcePath?:string;
 proofScriptPath?:string;
 nodeExecutable?:string;
 stagingRoot?:string;
}
export interface ProvenWindowsContainerBackendOptions{
 proofPath?:string;
 backendSourcePath?:string;
 proofScriptPath?:string;
 stagingRoot?:string;
}
/** Load the exact source/proof-bound Windows container backend when the
 * committed PASS artifact, current source blobs and live Docker custody all
 * match. Returns null for absent, stale, ambiguous or unproven configuration;
 * callers must fail closed rather than falling back. */
export async function loadProvenWindowsContainerBackend(options:ProvenWindowsContainerBackendOptions){
 if(process.platform!=='win32')return null;
 const proofPath=options.proofPath??fileURLToPath(new URL('../../docs/implementation/v3/m03-windows-container-proof.json',import.meta.url));
 const backendSourcePath=options.backendSourcePath??fileURLToPath(new URL('../core/windows-container-backend.ts',import.meta.url));
 const proofScriptPath=options.proofScriptPath??fileURLToPath(new URL('../../scripts/prove-windows-container-backend.ts',import.meta.url));
 let artifact:ProofArtifact;
 try{artifact=JSON.parse(await readFile(proofPath,'utf8'));}catch{return null;}
 if(artifact.overall!=='PASS'||artifact.proofKind!=='WINDOWS_CONTAINER_PROCESS_NO_NETWORK'||artifact.source.worktreeCleanBeforeProof!==true)return null;
 try{
  if(gitBlobSha(await readFile(backendSourcePath))!==artifact.source.backendBlobSha||gitBlobSha(await readFile(proofScriptPath))!==artifact.source.proofScriptBlobSha)return null;
  const configuration=proofBackendConfiguration(artifact.backend);
  if(windowsContainerConfigurationSha256(configuration)!==artifact.backend.configurationSha256)return null;
  const observed=await probeWindowsDockerBackend({dockerPath:configuration.dockerPath,dockerHost:configuration.dockerHost,imageReference:configuration.imageReference});
  if(!observed.installed||observed.dockerCliSha256!==configuration.dockerCliSha256||observed.serverVersion!==configuration.serverVersion||observed.daemonId!==configuration.daemonId||observed.imageId!==configuration.imageId)return null;
  const proof:PlatformProof={platformProofRef:configuration.platformProofRef,platform:'win32',status:'PASS',recordedAt:artifact.endedAt,evidenceRef:proofPath,backendId:configuration.backendId,backendConfigurationSha256:artifact.backend.configurationSha256,backendSourceBlobSha:configuration.backendSourceBlobSha,proofScriptBlobSha:configuration.proofScriptBlobSha};
  const backend=createWindowsContainerBackend({backendId:configuration.backendId,dockerPath:configuration.dockerPath,dockerHost:configuration.dockerHost,imageReference:configuration.imageReference,isolation:configuration.isolation,stagingRoot:options.stagingRoot??join(tmpdir(),'gen-m03-managed-child'),installed:true,approved:true,proof,approvedConfiguration:configuration});
  return{backend,configuration,backendProofRef:configuration.platformProofRef,proofPath,backendConfigurationSha256:artifact.backend.configurationSha256};
 }catch{return null;}
}
async function loadProvenBackend(options:ManagedChildWorkspaceHooksOptions){
 const proven=await loadProvenWindowsContainerBackend(options);
 if(!proven)return null;
 const nodeExecutable=options.nodeExecutable??process.execPath,nodeSha256=sha256(await readFile(nodeExecutable)),workerSha256=sha256(WORKER_SOURCE);
 const profileDigest=digest({kind:'managed-child-worktree-effect-profile-v1',backendConfigurationSha256:proven.backendConfigurationSha256,nodeSha256,workerSha256,argv:['C:\\m03\\read0\\worker.cjs','C:\\m03\\read0\\job.json'],networkPolicy:{mode:'none'}});
 return{...proven,nodeExecutable,nodeSha256,profileDigest};
}
function allocationFor(store:Store,work:AgentWorkV1):ManagedChildWorkspaceBindingV1{
 const allocation=store.all<ManagedChildWorkspaceBindingV1>('managedChildWorkspace').find(item=>item.workId===work.workId&&item.childThreadId===work.childOwner.threadId);
 if(!allocation)throw new HarnessError('STALE_AGENT_AUTHORITY','The managed child workspace allocation is unavailable.');
 const thread=store.get<Thread>('thread',work.childOwner.threadId);
 if(!thread||thread.workspaceId!==allocation.workspaceId)throw new HarnessError('STALE_AGENT_AUTHORITY','The managed child thread no longer binds its allocated worktree.');
 return allocation;
}
/** Exact executable profile identity a host approval UI must commit to before
 * managed-child allocation. Returns null when the current host cannot prove the
 * backend; callers must keep CODE_WORKTREE unavailable rather than substituting
 * a synthetic proof. */
export async function managedChildExecutionProfile(options:ManagedChildWorkspaceHooksOptions){
 const proven=await loadProvenBackend(options);
 return proven?{profileDigest:proven.profileDigest,backendProofRef:proven.backendProofRef}:null;
}
/** Production M08 managed-child seam. The proof hook allocates/validates the
 * distinct worktree only through ProjectTools and exact M02 approval; the role
 * handler mediates each file effect through the proven Windows container
 * backend. A Git worktree alone never satisfies this proof. */
export function createManagedChildWorkspaceHooks(options:ManagedChildWorkspaceHooksOptions){
 return{
  async prove(ctx:RunContext,target:{workId:string;childThreadId:string;approvalId?:string;allocationOperationId?:string;provisionManifest?:ManagedChildAllocationInput['provisionManifest'];repositoryGroup?:ManagedChildAllocationInput['repositoryGroup']}){
   let approvalId=target.approvalId;
   if(!approvalId&&target.allocationOperationId)approvalId=options.store.all<{approvalId:string;operationId:string;issuedAt:string}>('approval').filter(item=>item.operationId===target.allocationOperationId).sort((a,b)=>b.issuedAt.localeCompare(a.issuedAt))[0]?.approvalId;
   if(!approvalId)throw new HarnessError('APPROVAL_REQUIRED','Managed child allocation requires an exact parent approval.');
   const proven=await loadProvenBackend(options);
   if(!proven)return null;
   const parent=options.store.get<Thread>('thread',ctx.threadId);
   if(!parent?.projectId||parent.kind==='delegate')throw new HarnessError('CAPABILITY_DENIED','Managed child allocation requires a project-bound parent thread.');
   const owner={threadId:parent.id,runId:parent.runId,epoch:parent.epoch,projectId:parent.projectId,workspaceId:parent.workspaceId??null,accountBinding:parent.accountId??null};
   const allocation=await options.projects.allocateManagedChildWorkspace({workId:target.workId,parentThreadId:parent.id,childThreadId:target.childThreadId,projectId:parent.projectId,owner,approvalId,backendProofRef:proven.backendProofRef,profileDigest:proven.profileDigest,...(target.provisionManifest?{provisionManifest:target.provisionManifest}:{}),...(target.repositoryGroup?{repositoryGroup:target.repositoryGroup}:{})});
   return{worktreeId:allocation.workspaceId,path:allocation.path,profileDigest:proven.profileDigest,allocationId:allocation.allocationId,backendProofRef:proven.backendProofRef};
  },
  async handle(call:ToolCall,work:AgentWorkV1){
   const normalized=call.name.replaceAll('_','.');
   if(normalized==='worktree.git')throw new HarnessError('UNSUPPORTED','Confined Git execution is not supported by the proven batch backend.');
   if(normalized!=='worktree.write'&&normalized!=='worktree.read')throw new HarnessError('AGENT_TOOL_DENIED','Tool '+call.name+' is outside the managed child worktree allowlist');
   const allocation=allocationFor(options.store,work),proven=await loadProvenBackend(options);
   if(!proven||proven.profileDigest!==allocation.profileDigest||proven.backendProofRef!==allocation.backendProofRef)throw new HarnessError('PLATFORM_PROOF_REQUIRED','The managed child platform proof is stale or unavailable.');
   const pathValue=call.args.path;
   if(typeof pathValue!=='string'||!pathValue||pathValue.length>1024)throw new HarnessError('INVALID_INPUT','A bounded worktree-relative path is required.');
   const stagingRoot=options.stagingRoot??join(tmpdir(),'gen-m03-managed-child');
   await mkdir(stagingRoot,{recursive:true});
   const staging=await mkdtemp(join(stagingRoot,'job-'));
   try{
    await writeFile(join(staging,'worker.cjs'),WORKER_SOURCE,{mode:0o444});
    const operation=normalized==='worktree.write'?'write':'read';
    const text=call.args.text;
    if(operation==='write'&&typeof text!=='string')throw new HarnessError('INVALID_INPUT','worktree.write requires UTF-8 text.');
    await writeFile(join(staging,'job.json'),JSON.stringify({operation,path:pathValue,text}),{mode:0o444});
    const controller=new AbortController();
    const launched=await proven.backend.launchObserved({profileId:'MANAGED_CHILD_WORKTREE_EFFECT',profileVersion:1,executable:proven.nodeExecutable,executableSha256:proven.nodeSha256,argv:['C:\\m03\\read0\\worker.cjs','C:\\m03\\read0\\job.json'],cwd:allocation.path,readRoots:[staging],writeRoots:[allocation.path],networkPolicy:{mode:'none'},secretRefs:[],environment:{},timeoutMs:30_000,rootIdentities:[],executableIdentity:{dev:'',ino:''},signal:controller.signal,assertCurrent:()=>{}});
    let exit,log;
    try{exit=await launched.wait();log=await launched.log();}finally{await launched.terminate();}
    if(exit.exitCode!==0)throw new HarnessError('VERIFICATION_BACKEND_FAILED','The confined worktree effect failed.');
    const effectLog=log;log=effectLog;
    if(log.truncated)throw new HarnessError('RESOURCE_LIMIT','The confined worktree effect result was truncated.');
    const line=log.text.split(/\r?\n/).find(value=>value.startsWith('GEN_RESULT '));
    if(!line)throw new HarnessError('VERIFICATION_BACKEND_FAILED','The confined worktree effect returned no result.');
    return JSON.parse(line.slice('GEN_RESULT '.length));
   }finally{await rm(staging,{recursive:true,force:true});}
  },
 };
}
