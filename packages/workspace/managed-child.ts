import {createHash} from 'node:crypto';
import {lstat,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import { sha256Hex as sha256 } from '../core/hash.ts';
import {HarnessError,type RunContext,type Thread,type ToolCall} from '../contracts/index.ts';
import type {Store} from '../storage/store.ts';
import {digest} from '../storage/store.ts';
import type {AgentWorkV1} from '../contracts/agent-work.ts';
import {hasCurrentPlatformProof,selectBackend,type ExecutionBackend,type PlatformProof} from '../core/execution-policy.ts';
import type {ObservedVerificationBackend} from '../core/verification-executor-binding.ts';
import {probeWindowsDockerBackend,createWindowsContainerBackend,windowsContainerConfigurationSha256,type WindowsContainerApprovedBackendConfiguration} from '../core/windows-container-backend.ts';
import {readBoundFile} from '../core/file-access.ts';
import {fileSha256} from '../core/security.ts';
import type {ManagedChildAllocationInput,ManagedChildWorkspaceBindingV1} from '../contracts/managed-child-workspace.ts';
import type {ProjectTools} from './tools.ts';

const WORKER_SOURCE = String.raw`
const fs=require('fs'),path=require('path'),crypto=require('crypto');
function fail(message){console.error('GEN_ERROR '+JSON.stringify({message}));process.exit(2);}
function result(value){console.log('GEN_RESULT '+JSON.stringify(value));setTimeout(()=>{},500);}
function readBoundedFile(file,maxBytes){
 const fd=fs.openSync(file,'r');
 try{return readBoundedDescriptor(fd,maxBytes);}finally{fs.closeSync(fd);}
}
function readBoundedDescriptor(fd,maxBytes){
 const info=fs.fstatSync(fd);
 if(!info.isFile()||info.size>maxBytes)throw new Error('bounded file input exceeds its limit');
 const bytes=Buffer.alloc(Math.min(info.size+1,maxBytes+1));let length=0;
 while(length<bytes.length){const count=fs.readSync(fd,bytes,length,bytes.length-length,length);if(!count)break;length+=count;}
 if(length!==info.size||fs.fstatSync(fd).size!==info.size)throw new Error('bounded file input changed while reading');
 return bytes.subarray(0,length);
}
function windowsReservedDeviceName(part){
 const base=part.split('.')[0].toUpperCase();
 return /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)$/.test(base);
}
function validRelativePath(value){
 if(typeof value!=='string'||!value||value.length>1024||value.includes('\0'))return false;
 if(/^[a-zA-Z]:/.test(value)||/^[\\/]/.test(value))return false;
 const parts=value.split(/[\\/]/);
 if(parts.some(part=>!part||part==='.'||part==='..'||part.endsWith(' ')||part.endsWith('.')||part.includes(':')||windowsReservedDeviceName(part)))return false;
 return !parts.some(part=>{const lower=part.toLowerCase();return lower==='.git'||lower==='.harness-directory-guard';});
}
function verifyParentChain(root,parts){
 const rootInfo=fs.lstatSync(root);
 if(rootInfo.isSymbolicLink()||!rootInfo.isDirectory())throw new Error('worktree root is not a regular directory');
 let current=root;
 for(let index=0;index<parts.length-1;index++){
  current=path.join(current,parts[index]);
  let info;
  try{info=fs.lstatSync(current);}catch(error){if(error&&error.code==='ENOENT')return;throw error;}
  if(info.isSymbolicLink()||!info.isDirectory())throw new Error('worktree parent is a link or non-directory');
 }
}
function sameIdentity(left,right){return left.dev===right.dev&&left.ino===right.ino;}
function openVerifiedRegular(file,write){
 let before=null;
 try{before=fs.lstatSync(file);}catch(error){if(!error||error.code!=='ENOENT')throw error;}
 let fd;
 if(write){
  if(before){
   if(before.isSymbolicLink()||!before.isFile())throw new Error('worktree target is not a regular file');
   fd=fs.openSync(file,'r+');
  }else fd=fs.openSync(file,'wx+');
 }else{
  if(!before||before.isSymbolicLink()||!before.isFile())throw new Error('worktree target is not a regular file');
  fd=fs.openSync(file,'r');
 }
 try{
  const opened=fs.fstatSync(fd);
  if(!opened.isFile()||(before&&!sameIdentity(before,opened)))throw new Error('worktree target identity changed');
  const current=fs.lstatSync(file);
  if(current.isSymbolicLink()||!current.isFile()||!sameIdentity(current,opened))throw new Error('worktree target identity changed');
  return fd;
 }catch(error){
  try{fs.closeSync(fd);}catch(_error){}
  throw error;
 }
}
function writeAll(fd,bytes){
 let offset=0;
 while(offset<bytes.length)offset+=fs.writeSync(fd,bytes,offset,bytes.length-offset,offset);
 fs.ftruncateSync(fd,bytes.length);
}
const jobFile=process.argv[2];
if(!jobFile)fail('missing job file');
let job;try{job=JSON.parse(readBoundedFile(jobFile,8*1024*1024).toString('utf8'));}catch(error){fail('invalid job file');}
const root=path.resolve('C:\\m03\\write0');
if(!validRelativePath(job.path))fail('invalid path');
const target=path.resolve(root,job.path);
if(target!==root&&!target.toLowerCase().startsWith((root+path.sep).toLowerCase()))fail('path escape');
try{
 const parts=job.path.split(/[\\/]/);
 verifyParentChain(root,parts);
 if(job.operation==='write'){
  if(typeof job.text!=='string'||Buffer.byteLength(job.text,'utf8')>1024*1024)fail('invalid write payload');
  fs.mkdirSync(path.dirname(target),{recursive:true});
  verifyParentChain(root,parts);
  const fd=openVerifiedRegular(target,true);
  try{
   const bytes=Buffer.from(job.text,'utf8');
   writeAll(fd,bytes);
   const readBack=readBoundedDescriptor(fd,1024*1024);
   result({ok:true,sha256:crypto.createHash('sha256').update(readBack).digest('hex'),bytes:readBack.length});
  }finally{fs.closeSync(fd);}
 }else if(job.operation==='read'){
  const fd=openVerifiedRegular(target,false);
  try{
   const bytes=readBoundedDescriptor(fd,1024*1024);
   result({ok:true,text:bytes.toString('utf8'),sha256:crypto.createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length});
  }finally{fs.closeSync(fd);}
 }else fail('unsupported operation');
}catch(error){fail(error&&error.message?String(error.message):'operation failed');}
`;

function gitBlobSha(bytes:Buffer):string{
 return createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`),bytes])).digest('hex');
}
const SHA256=/^[a-f0-9]{64}$/i;
const GIT_OBJECT_SHA=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const asRecord=(value:unknown):Record<string,unknown>|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
function invalidEffectResult():never{throw new HarnessError('VERIFICATION_BACKEND_FAILED','The confined worktree effect returned an invalid result.');}
function parseManagedChildResult(line:string,operation:'read'|'write'):unknown{
 let value:unknown;
 try{value=JSON.parse(line.slice('GEN_RESULT '.length));}catch{invalidEffectResult();}
 const record=asRecord(value);
 if(!record||record.ok!==true||typeof record.sha256!=='string'||!SHA256.test(record.sha256)||!Number.isSafeInteger(record.bytes)||(record.bytes as number)<0||(record.bytes as number)>1024*1024)invalidEffectResult();
 if(operation==='read'&&typeof record.text!=='string')invalidEffectResult();
 return value;
}

function proofBackendConfiguration(backend:unknown):WindowsContainerApprovedBackendConfiguration|null{
 const value=asRecord(backend);
 if(!value||value.backendId!=='windows-docker-container-v1')return null;
 for(const field of ['dockerPath','dockerHost','serverVersion','daemonId','imageReference','platformProofRef'] as const)if(typeof value[field]!=='string'||value[field]==='')return null;
 if(typeof value.dockerCliSha256!=='string'||!SHA256.test(value.dockerCliSha256))return null;
 if(typeof value.imageId!=='string'||!/^(?:sha256:)?[a-f0-9]{64}$/i.test(value.imageId))return null;
 if(value.isolation!=='process'&&value.isolation!=='hyperv')return null;
 if(typeof value.backendSourceBlobSha!=='string'||!GIT_OBJECT_SHA.test(value.backendSourceBlobSha))return null;
 if(typeof value.proofScriptBlobSha!=='string'||!GIT_OBJECT_SHA.test(value.proofScriptBlobSha))return null;
 return {
  backendId:'windows-docker-container-v1',dockerPath:value.dockerPath as string,dockerHost:value.dockerHost as string,dockerCliSha256:value.dockerCliSha256,serverVersion:value.serverVersion as string,daemonId:value.daemonId as string,imageReference:value.imageReference as string,imageId:value.imageId,isolation:value.isolation,backendSourceBlobSha:value.backendSourceBlobSha,proofScriptBlobSha:value.proofScriptBlobSha,platformProofRef:value.platformProofRef as string,
 };
}
interface ProofArtifact{
 overall:string;proofKind:string;endedAt:string;
 source:{proofScriptBlobSha:string;backendBlobSha:string;worktreeCleanBeforeProof:boolean};
 backend:Record<string,unknown>&{configurationSha256:string;backendId:string;platformProofRef:string;backendSourceBlobSha:string;proofScriptBlobSha:string};
}
function validProofArtifact(value:unknown):value is ProofArtifact{
 const artifact=asRecord(value),source=asRecord(artifact?.source),backend=asRecord(artifact?.backend);
 return Boolean(artifact&&source&&backend&&artifact.overall==='PASS'&&artifact.proofKind==='WINDOWS_CONTAINER_PROCESS_NO_NETWORK'&&typeof artifact.endedAt==='string'&&artifact.endedAt.length>0&&source.worktreeCleanBeforeProof===true&&typeof source.backendBlobSha==='string'&&GIT_OBJECT_SHA.test(source.backendBlobSha)&&typeof source.proofScriptBlobSha==='string'&&GIT_OBJECT_SHA.test(source.proofScriptBlobSha)&&typeof backend.configurationSha256==='string'&&SHA256.test(backend.configurationSha256));
}
const PROOF_ARTIFACT_MAX_BYTES=256*1024;
const PROOF_SOURCE_MAX_BYTES=1024*1024;
async function readBoundedRegularFile(path:string,maxBytes:number):Promise<Buffer|null>{
 try{
  const info=await lstat(path);
  if(info.isSymbolicLink()||!info.isFile()||info.size>maxBytes)return null;
  return await readBoundFile(path,maxBytes);
 }catch{return null;}
}
async function readProofArtifact(path:string):Promise<ProofArtifact|null>{
 const bytes=await readBoundedRegularFile(path,PROOF_ARTIFACT_MAX_BYTES);
 if(!bytes)return null;
 try{
  const value:unknown=JSON.parse(bytes.toString('utf8'));
  return validProofArtifact(value)?value:null;
 }catch{return null;}
}
interface ProofEvidence{artifact:ProofArtifact;configuration:WindowsContainerApprovedBackendConfiguration;configurationSha256:string}
async function loadProofEvidence(proofPath:string,backendSourcePath:string,proofScriptPath:string):Promise<ProofEvidence|null>{
 const artifact=await readProofArtifact(proofPath);
 if(!artifact)return null;
 const [backendSource,proofScript]=await Promise.all([readBoundedRegularFile(backendSourcePath,PROOF_SOURCE_MAX_BYTES),readBoundedRegularFile(proofScriptPath,PROOF_SOURCE_MAX_BYTES)]);
 if(!backendSource||!proofScript||gitBlobSha(backendSource)!==artifact.source.backendBlobSha||gitBlobSha(proofScript)!==artifact.source.proofScriptBlobSha)return null;
 const configuration=proofBackendConfiguration(artifact.backend);
 if(!configuration||configuration.backendSourceBlobSha!==artifact.source.backendBlobSha||configuration.proofScriptBlobSha!==artifact.source.proofScriptBlobSha||windowsContainerConfigurationSha256(configuration)!==artifact.backend.configurationSha256)return null;
 return{artifact,configuration,configurationSha256:artifact.backend.configurationSha256};
}
export interface ManagedChildWorkspaceHooksOptions{
 store:Store;
 projects:ProjectTools;
 /** Host-owned selection; a repository proof never supplies approval. */
 readonly approvedBackendId?:string|null;
 readonly backends?:readonly ExecutionBackend[];
 proofPath?:string;
 backendSourcePath?:string;
 proofScriptPath?:string;
 nodeExecutable?:string;
 stagingRoot?:string;
 /** Test/qualification injection only. Production composition must omit this
  * loader; the default path is the only artifact/probe-bound native proof. */
 provenBackendLoader?:ManagedChildProvenBackendLoader;
}
export interface ManagedChildProvenBackend{
 backend:ObservedVerificationBackend;
 nodeExecutable:string;
 nodeSha256:string;
 profileDigest:string;
 backendProofRef:string;
 assertBackendCurrent:()=>void;
}
export type ManagedChildProvenBackendLoader=(options:ManagedChildWorkspaceHooksOptions)=>Promise<ManagedChildProvenBackend|null>;
export interface ProvenWindowsContainerBackendOptions{
 proofPath?:string;
 backendSourcePath?:string;
 proofScriptPath?:string;
 stagingRoot?:string;
}
/** Load the exact source/proof-bound Windows container backend when the
 * committed PASS artifact, current source blobs and live Docker custody all
 * match. Returns null for absent, stale, ambiguous or unproven configuration;
 * callers must fail closed rather than falling back. This synthesis is scoped
 * to the M13 isolated-extension lane; managed-child execution still requires
 * the independently approved backend selected above. */
export async function loadProvenWindowsContainerBackend(options:ProvenWindowsContainerBackendOptions){
 if(process.platform!=='win32')return null;
 const proofPath=options.proofPath??fileURLToPath(new URL('../../docs/implementation/v3/m03-windows-container-proof.json',import.meta.url));
 const backendSourcePath=options.backendSourcePath??fileURLToPath(new URL('../core/windows-container-backend.ts',import.meta.url));
 const proofScriptPath=options.proofScriptPath??fileURLToPath(new URL('../../scripts/prove-windows-container-backend.ts',import.meta.url));
 const evidence=await loadProofEvidence(proofPath,backendSourcePath,proofScriptPath);
 if(!evidence)return null;
 const {artifact,configuration}=evidence;
 try{
  const observed=await probeWindowsDockerBackend({dockerPath:configuration.dockerPath,dockerHost:configuration.dockerHost,imageReference:configuration.imageReference});
  if(!observed.installed||observed.dockerCliSha256!==configuration.dockerCliSha256||observed.serverVersion!==configuration.serverVersion||observed.daemonId!==configuration.daemonId||observed.imageId!==configuration.imageId)return null;
  const proof:PlatformProof={platformProofRef:configuration.platformProofRef,platform:'win32',status:'PASS',recordedAt:artifact.endedAt,evidenceRef:proofPath,backendId:configuration.backendId,backendConfigurationSha256:artifact.backend.configurationSha256,backendSourceBlobSha:configuration.backendSourceBlobSha,proofScriptBlobSha:configuration.proofScriptBlobSha};
  const backend=createWindowsContainerBackend({backendId:configuration.backendId,dockerPath:configuration.dockerPath,dockerHost:configuration.dockerHost,imageReference:configuration.imageReference,isolation:configuration.isolation,stagingRoot:options.stagingRoot??join(tmpdir(),'gen-m03-managed-child'),installed:true,approved:true,proof,approvedConfiguration:configuration});
  return{backend,configuration,backendProofRef:configuration.platformProofRef,proofPath,backendConfigurationSha256:artifact.backend.configurationSha256};
 }catch{return null;}
}
type ManagedChildProofBinding = Pick<WindowsContainerApprovedBackendConfiguration,'backendId'|'platformProofRef'|'backendSourceBlobSha'|'proofScriptBlobSha'>&{configurationSha256:string};
/** Decision-only seam: no probe, allocation, or launch before independent host approval.
 * Managed-child workspaces are supported only on windows-docker-container-v1:
 * the job layout (container paths under C:\m03) and the proof loader are that
 * lane's. windows-appcontainer-v1 is deliberately unsupported here and selects
 * nothing (HOLD) until a managed-child proof exists for it; it is never treated
 * as the Docker lane. */
export function selectManagedChildBackend(options:Pick<ManagedChildWorkspaceHooksOptions,'approvedBackendId'|'backends'>,expected?:ManagedChildProofBinding):ObservedVerificationBackend|null{
 const selection=selectBackend(options.approvedBackendId,options.backends??[]);
 if(selection.status!=='SELECTED')return null;
 const backend=selection.backend as Partial<ObservedVerificationBackend>&ExecutionBackend;
 if(backend.backendId!=='windows-docker-container-v1'||!hasCurrentPlatformProof(backend)||typeof backend.launchObserved!=='function'||!backend.configurationDigest||!/^[a-f0-9]{64}$/.test(backend.configurationDigest))return null;
 const proof=backend.proof!;
 if(expected&&(backend.backendId!==expected.backendId||backend.configurationDigest!==expected.configurationSha256||proof.platformProofRef!==expected.platformProofRef||proof.backendSourceBlobSha!==expected.backendSourceBlobSha||proof.proofScriptBlobSha!==expected.proofScriptBlobSha))return null;
 return backend as ObservedVerificationBackend;
}
async function loadProvenBackend(options:ManagedChildWorkspaceHooksOptions){
 if(options.provenBackendLoader){
  const approved=selectManagedChildBackend(options);
  if(!approved)return null;
  const proven=await options.provenBackendLoader(options);
  if(!proven||proven.backend!==approved||typeof proven.nodeExecutable!=='string'||!proven.nodeExecutable||!SHA256.test(proven.nodeSha256)||!SHA256.test(proven.profileDigest)||typeof proven.backendProofRef!=='string'||!proven.backendProofRef||typeof proven.assertBackendCurrent!=='function')return null;
  return proven;
 }
 if(process.platform!=='win32')return null;
 const approved=selectManagedChildBackend(options);
 if(!approved)return null;
 const proofPath=options.proofPath??fileURLToPath(new URL('../../docs/implementation/v3/m03-windows-container-proof.json',import.meta.url));
 const backendSourcePath=options.backendSourcePath??fileURLToPath(new URL('../core/windows-container-backend.ts',import.meta.url));
 const proofScriptPath=options.proofScriptPath??fileURLToPath(new URL('../../scripts/prove-windows-container-backend.ts',import.meta.url));
 const evidence=await loadProofEvidence(proofPath,backendSourcePath,proofScriptPath);
 if(!evidence)return null;
 const {artifact,configuration}=evidence;
 const expected={...configuration,configurationSha256:evidence.configurationSha256};
 if(selectManagedChildBackend(options,expected)!==approved)return null;
 let observed;
 try{observed=await probeWindowsDockerBackend({dockerPath:configuration.dockerPath,dockerHost:configuration.dockerHost,imageReference:configuration.imageReference});}catch{return null;}
 if(!observed.installed||observed.dockerCliSha256!==configuration.dockerCliSha256||observed.serverVersion!==configuration.serverVersion||observed.daemonId!==configuration.daemonId||observed.imageId!==configuration.imageId)return null;
 const assertBackendCurrent=()=>{if(selectManagedChildBackend(options,expected)!==approved)throw new HarnessError('PLATFORM_PROOF_REQUIRED','The independently approved managed child backend is no longer current.');};
 const nodeExecutable=options.nodeExecutable??process.execPath,nodeSha256=await fileSha256(nodeExecutable),workerSha256=sha256(WORKER_SOURCE);
 const profileDigest=digest({kind:'managed-child-worktree-effect-profile-v1',backendConfigurationSha256:artifact.backend.configurationSha256,nodeSha256,workerSha256,argv:['C:\\m03\\read0\\worker.cjs','C:\\m03\\read0\\job.json'],networkPolicy:{mode:'none'}});
 assertBackendCurrent();
 return{backend:approved,configuration,nodeExecutable,nodeSha256,profileDigest,backendProofRef:configuration.platformProofRef,assertBackendCurrent};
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
/** Lexical managed-child target validation enforced before launch. The embedded
 * worker repeats the same check inside the confined execution environment. */
function windowsReservedDeviceName(part:string):boolean{
 const base=part.split('.')[0].toUpperCase();
 return /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)$/.test(base);
}
export function validManagedChildRelativePath(value:string):boolean{
 if(typeof value!=='string'||!value||value.length>1024||value.includes('\0'))return false;
 if(/^[a-zA-Z]:/.test(value)||/^[\\/]/.test(value))return false;
 const parts=value.split(/[\\/]/);
 if(parts.some(part=>!part||part==='.'||part==='..'||part.endsWith(' ')||part.endsWith('.')||part.includes(':')||windowsReservedDeviceName(part)))return false;
 return !parts.some(part=>{const lower=part.toLowerCase();return lower==='.git'||lower==='.harness-directory-guard';});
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
   proven.assertBackendCurrent();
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
   if(typeof pathValue!=='string'||!validManagedChildRelativePath(pathValue))throw new HarnessError('INVALID_INPUT','A safe bounded worktree-relative path is required.');
   const stagingRoot=options.stagingRoot??join(tmpdir(),'gen-m03-managed-child');
   await mkdir(stagingRoot,{recursive:true});
   const staging=await mkdtemp(join(stagingRoot,'job-'));
   try{
    await writeFile(join(staging,'worker.cjs'),WORKER_SOURCE,{mode:0o444});
    const operation=normalized==='worktree.write'?'write':'read';
    const text=call.args.text;
    if(operation==='write'&&(typeof text!=='string'||Buffer.byteLength(text,'utf8')>1024*1024))throw new HarnessError('INVALID_INPUT','worktree.write requires bounded UTF-8 text.');
    await writeFile(join(staging,'job.json'),JSON.stringify({operation,path:pathValue,text}),{mode:0o444});
    const controller=new AbortController();
    proven.assertBackendCurrent();
    const launched=await proven.backend.launchObserved({profileId:'MANAGED_CHILD_WORKTREE_EFFECT',profileVersion:1,executable:proven.nodeExecutable,executableSha256:proven.nodeSha256,argv:['C:\\m03\\read0\\worker.cjs','C:\\m03\\read0\\job.json'],cwd:allocation.path,readRoots:[staging],writeRoots:[allocation.path],networkPolicy:{mode:'none'},secretRefs:[],environment:{},timeoutMs:30_000,rootIdentities:[],executableIdentity:{dev:'',ino:''},signal:controller.signal,assertCurrent:proven.assertBackendCurrent});
    let exit,log;
    try{exit=await launched.wait();log=await launched.log();}finally{await launched.terminate();}
    if(exit.exitCode!==0)throw new HarnessError('VERIFICATION_BACKEND_FAILED','The confined worktree effect failed.');
    if(log.truncated)throw new HarnessError('RESOURCE_LIMIT','The confined worktree effect result was truncated.');
    const line=log.text.split(/\r?\n/).find(value=>value.startsWith('GEN_RESULT '));
    if(!line)throw new HarnessError('VERIFICATION_BACKEND_FAILED','The confined worktree effect returned no result.');
    return parseManagedChildResult(line,operation);
   }finally{await rm(staging,{recursive:true,force:true});}
  },
 };
}
