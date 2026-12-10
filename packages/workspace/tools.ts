import {randomUUID,createHash} from 'node:crypto';
import {scanDiff} from './secret-scan.ts';
import {SecretScanHost} from './secret-scan-host.ts';
import {hostname} from 'node:os';
import {lstat,mkdir,realpath,open,rm,stat} from 'node:fs/promises';
import {basename,dirname,extname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {z} from 'zod';
import {Store,digest} from '../storage/store.ts';
import {sniffImageDimensions} from './image-dimensions.ts';
import {HarnessError,isRunActive,type HostCommand,type Operation,type ResourceGrant,type Thread} from '../contracts/index.ts';
import type {ProjectContext,ProjectScriptSuggestions,ProjectSummary,WorkspaceCommandResult} from '../contracts/workspace.ts';
import {threadNavigationRevision} from '../contracts/shell-read-models.ts';
import {WorkspaceRepository} from '../core/workspace-layout.ts';
import {assertNotStorage,canonical,inside} from '../core/security.ts';
import {gitExecutable} from '../capabilities/process.ts';
import {readBoundFile,removeOwnedFile,replaceOwnedFile,withPathGuard} from '../core/file-access.ts';
import {terminalDirectoryProofs} from './terminal-directory.ts';
import {capabilityEnabled} from '../core/capability-flags.ts';
import {CheckpointService,secretPathName} from './checkpoints.ts';
import type {ManualEditFileStateV1} from '../contracts/manual-edit.ts';
import {directoryIdentity,importGitFamily,nativeGit,nativeGitBytes,privateFamilyForBinding,sameIdentity,statusBranch,withLegacyGitView,withPrivateGitFamily} from './git-storage.ts';
import type {GitSyncBlocker,GitSyncResult} from '../contracts/workspace-sync.ts';
import {ComparisonFileRequestSchema,ComparisonScopeSchema,type ComparisonRead,type GitHistoryCommitDetail,type GitHistoryPage,type GitHistoryPatch} from '../contracts/code-review.ts';
import {undoneCommitResultSchema} from '../contracts/workspace-action-outcomes.ts';
import {LINE_ATTRIBUTION_LIMITS,lineAttributionIsoUtc,lineAttributionLines,sanitizeCommitText,type LineAttributionPreview,type LineAttributionRequest,type LineAttributionResult} from '../contracts/file-line-attribution.ts';
import {mintLineAttributionProof,mintLineAttributionSecret,parseLinePorcelain,parseLsTreeEntry,verifyLineAttributionProof,type LineAttributionProofInput} from './file-line-attribution.ts';
import {moveToRecycleBin} from './recycle-bin.ts';
import {ComparisonSnapshots,comparisonError,comparisonResult,readLocalComparison,readLocalComparisonFile} from './code-review.ts';
import {GitHistorySnapshots,readHistoryCommit,readHistoryFile,readHistoryPage} from './git-history.ts';
import {detectRunner,suggestScripts} from './script-suggestions.ts';
import {approvalSchema} from '../contracts/tool-effects.ts';
import {actionCommitment as operationActionCommitment} from '../core/tool-effects.ts';
import {managedChildAllocationOperationArgs,managedChildAllocationOperationKind,managedChildWorkspaceBindingV1Schema,type ManagedChildAllocationInput,type ManagedChildWorkspaceBindingV1} from '../contracts/managed-child-workspace.ts';
import {gitBlobId,githubBlobUrl,parseGitHubOrigin,upstreamRef} from './github-file-link.ts';
import type {GitHubFileLink} from '../contracts/github-file-link.ts';
import { scanWorkspaceBindings, storedWorkspaceBinding, storedWorkspaceCustodyThread, storedWorkspaceGitFamily, storedWorkspaceProject, storedWorkspaceProjectRoot, scanWorkspaceCustodyThreads, scanWorkspaceProjectScripts, invalidWorkspaceCustody } from './workspace-custody-state.ts';
import {desktopOpenBlocked} from '../desktop-contract/index.ts';

interface Identity{dev:string;ino:string}
export interface WorkspaceBinding {id:string;threadId:string;projectId:string;familyId?:string;path:string;branch:string;gitDirectory:string;commonDirectory:string;identity:Identity;gitDirectoryIdentity:Identity;commonDirectoryIdentity:Identity}
export type FileReviewIdentity={fingerprint:string}|{unavailable:string};
export interface GitFile{path:string;oldPath?:string;index:string;worktree:string;staged:boolean;untracked:boolean;binary:boolean;added:number|null;removed:number|null;review?:{staged?:FileReviewIdentity;unstaged?:FileReviewIdentity}}
export interface GitStatus{head:string;branch:string;revision:string;files:GitFile[];diff:string;stagedDiff:string;truncated:boolean;mode?:'managed'|'legacy';gitWrite?:boolean;untrackedIncluded?:boolean;review?:{version:1;owner:string}}
export interface DiscardHookInput{projectId:string;threadId:string|undefined;paths:string[];worktree:string;operationId:string}
export interface ProjectToolOptions{
 git?:string;
 gh?:string;
 // Snapshots the discarded paths before the write; a failure aborts the discard.
 beforeDiscard?:(input:DiscardHookInput)=>Promise<void>;
 // Overrides the Recycle Bin host operation; defaults to PowerShell on Windows.
 trash?:(absolutePath:string,signal:AbortSignal)=>Promise<void>;
}
const id=z.string().regex(/^[a-zA-Z0-9:_.-]{1,200}$/),label=z.string().trim().min(1).max(100),hash=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');
const identity=async(path:string):Promise<Identity>=>{const info=await lstat(path,{bigint:true});if(info.isSymbolicLink()||!info.isDirectory())throw new HarnessError('CAPABILITY_DENIED','Project directories must be ordinary directories.');return{dev:String(info.dev),ino:String(info.ino)};};
const equal=(a:Identity,b:Identity)=>a.dev===b.dev&&a.ino===b.ino;
const pathName=z.string().min(1).max(1024).refine(path=>!path.includes('\0')&&!path.includes(':')&&!/^[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path),'Choose a file inside the project.');
// Git metadata is never project content, whatever its case or nesting depth.
const gitSegment=(value:string)=>value.split(/[\\/]/).some(part=>part.toLowerCase()==='.git');
// Project Files image preview: extension routes to this allowlist, then the bytes must match the signature.
const IMAGE_TYPES:Record<string,{mime:string;label:string;signature:(data:Buffer)=>boolean}>={
 '.png':{mime:'image/png',label:'PNG',signature:data=>data.length>=8&&data[0]===0x89&&data[1]===0x50&&data[2]===0x4e&&data[3]===0x47&&data[4]===0x0d&&data[5]===0x0a&&data[6]===0x1a&&data[7]===0x0a},
 '.jpg':{mime:'image/jpeg',label:'JPEG',signature:data=>data.length>=3&&data[0]===0xff&&data[1]===0xd8&&data[2]===0xff},
 '.jpeg':{mime:'image/jpeg',label:'JPEG',signature:data=>data.length>=3&&data[0]===0xff&&data[1]===0xd8&&data[2]===0xff},
 '.gif':{mime:'image/gif',label:'GIF',signature:data=>data.length>=6&&(data.toString('ascii',0,6)==='GIF87a'||data.toString('ascii',0,6)==='GIF89a')},
 '.webp':{mime:'image/webp',label:'WebP',signature:data=>data.length>=12&&data.toString('ascii',0,4)==='RIFF'&&data.toString('ascii',8,12)==='WEBP'},
 '.svg':{mime:'image/svg+xml',label:'SVG',signature:data=>{const head=data.subarray(0,4096);return !head.includes(0)&&head.toString('utf8').toLowerCase().includes('<svg');}},
};
// R04: Gen sentinels, .git segments and secret-named files are view-only for manual editing.
const protectedPath=(value:string)=>value.split(/[\\/]/).some(part=>part==='.harness-directory-guard')||gitSegment(value)||secretPathName(value);
const manualEditState=(relativePath:string,data:Buffer,binary:boolean):ManualEditFileStateV1=>{
 const bom=data.length>=3&&data[0]===0xef&&data[1]===0xbb&&data[2]===0xbf;
 let crlf=0,lf=0;for(let index=0;index<data.length;index++){if(data[index]===0x0a){if(index>0&&data[index-1]===0x0d)crlf++;else lf++;}}
 const lineSeparator=crlf>0?lf>0?'mixed':'crlf':'lf';
 if(binary)return{editable:false,reason:'binary',bom,lineSeparator};
 try{new TextDecoder('utf-8',{fatal:true}).decode(data);}catch{return{editable:false,reason:'not_utf8',bom,lineSeparator};}
 if(protectedPath(relativePath))return{editable:false,reason:'protected',bom,lineSeparator};
 return{editable:true,bom,lineSeparator};
};
async function untrackedDigestBytes(path:string,signal:AbortSignal,verifyStability=false){
 const stable=(a:{dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint},b:{dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint})=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
 const before=verifyStability?await lstat(path,{bigint:true}):undefined,file=await open(path,'r');
 try{const info=await file.stat({bigint:true});if((before&&!stable(before,info))||!info.isFile()||info.nlink!==1n)throw new HarnessError('CAPABILITY_DENIED','Changed paths must be ordinary files.');
  const digest=createHash('sha256'),size=Number(info.size),buffer=Buffer.alloc(Math.max(1,Math.min(1024*1024,size)));let offset=0,binary=false;
  while(offset<size){if(signal.aborted)throw new HarnessError('CANCELLED','Git review cancelled.');const part=await file.read(buffer,0,Math.min(buffer.length,size-offset),offset);if(!part.bytesRead)throw new HarnessError('CAPABILITY_DENIED','Changed file changed during review.');const bytes=buffer.subarray(0,part.bytesRead);digest.update(bytes);binary ||= bytes.includes(0);offset+=part.bytesRead;}
  if(before){const after=await lstat(path,{bigint:true}),ended=await file.stat({bigint:true});if(!stable(before,after)||!stable(info,ended))throw new HarnessError('CAPABILITY_DENIED','Changed file changed during review.');}
  return{hash:digest.digest('hex'),binary};
 }finally{await file.close();}
}
type WorktreeDigestOutcome={result:[string,string]}|{error:unknown};
/** Validate and digest working-tree endpoints in shared guard batches. Errors stay per-file so one
 * unsupported or unstable row does not erase review identity for every other changed row. */
async function worktreeDigests(root:string,names:string[],signal:AbortSignal):Promise<WorktreeDigestOutcome[]>{
 const base=resolve(root),outcomes:(WorktreeDigestOutcome|undefined)[]=new Array(names.length),pending:{index:number;target:string;mode:string}[]=[];
 for(let i=0;i<names.length;i++)try{
  if(signal.aborted)throw new HarnessError('CANCELLED','Git review cancelled.');
  const target=resolve(base,names[i]);
  if(target!==base&&!target.startsWith(base+sep))throw new HarnessError('UNSUPPORTED_PATH','This entry type cannot be marked viewed.');
  const info=await lstat(target);
  if(info.isSymbolicLink())throw new HarnessError('UNSUPPORTED_PATH','Symlinked entries cannot be marked viewed.');
  if(!info.isFile())throw new HarnessError('UNSUPPORTED_PATH','This entry type cannot be marked viewed.');
  pending.push({index:i,target,mode:info.mode&0o111?'100755':'100644'});
 }catch(error){if(error instanceof HarnessError&&error.code==='CANCELLED')throw error;outcomes[i]={error};}
 // Size the exact serialized acquire request. Broker framing is UTF-8 bytes, so
 // string length is not a safe proxy for multibyte or escaped paths.
 const acquireBaseBytes=Buffer.byteLength('{"command":"acquire","id":"00000000-0000-4000-8000-000000000000","paths":[]}\n','utf8'),guardEntryBytes=(target:string)=>Buffer.byteLength(JSON.stringify({path:target,leaf:true,readOnly:true}),'utf8');
 let offset=0;
 while(offset<pending.length){
  let bytes=acquireBaseBytes,end=offset;
  while(end<pending.length&&end-offset<256){
   const next=guardEntryBytes(pending[end].target)+(end>offset?1:0);
   if(end>offset&&bytes+next>48*1024)break;
   bytes+=next;end++;
  }
  const batch=pending.slice(offset,end);
  try{
   await withPathGuard(batch.map(({target})=>({path:target,leaf:true,readOnly:true})),signal,async()=>{
    let next=0;
    await Promise.all(Array.from({length:Math.min(16,batch.length)},async()=>{
     while(next<batch.length){
      const item=batch[next++];
      try{const data=await untrackedDigestBytes(item.target,signal,true);outcomes[item.index]={result:[item.mode,data.hash]};}
      catch(error){if(error instanceof HarnessError&&error.code==='CANCELLED')throw error;outcomes[item.index]={error};}
     }
    }));
   });
  }catch(error){
   if(error instanceof HarnessError&&error.code==='CANCELLED')throw error;
   for(const item of batch)if(!outcomes[item.index])outcomes[item.index]={error};
  }
  offset=end;
 }
 return Array.from({length:names.length},(_,i)=>outcomes[i]??{error:new HarnessError('CAPABILITY_DENIED','Changed file changed during review.')});
}
/** Mode + content digest for one working-tree endpoint. Batched status review uses worktreeDigests;
 * this remains for isolated callers and fallback behavior. */
async function worktreeDigest(root:string,name:string,signal:AbortSignal):Promise<[string,string]>{
 const[outcome]=await worktreeDigests(root,[name],signal);
 if('error'in outcome)throw outcome.error;
 return outcome.result;
}
const reviewFingerprint=(kind:'staged'|'unstaged',path:string,oldPath:string|undefined,base:[string,string]|undefined,result:[string,string]|undefined)=>'v1:'+hash(JSON.stringify(['gen-file-review:v1',kind,path,oldPath??'',base??'absent',result??'absent']));
const lsEntries=(raw:string,shaIndex:number,stageIndex=-1)=>{const map=new Map<string,{mode:string;sha:string;stage:number}>();for(const row of raw.split('\0')){if(!row)continue;const cut=row.indexOf('\t');if(cut<0)continue;const meta=row.slice(0,cut).split(' ');map.set(row.slice(cut+1),{mode:meta[0]!,sha:meta[shaIndex]!,stage:stageIndex<0?0:Number(meta[stageIndex]??0)});}return map;};
export interface ReviewSnapshotParts{trackedStatus:string;diff:string;stagedDiff:string;index:string}
/** Porcelain for tracked rows only. Review fingerprints for tracked endpoints do not depend
 * on untracked files, so untracked-only churn must not invalidate every tracked identity. */
export function trackedStatusPorcelain(raw:string):string{
 const entries=raw.split('\0'),out=[entries[0]??''];
 for(let i=1;i<entries.length;i++){
  const entry=entries[i];if(!entry)continue;
  const index=entry[0]??'',worktree=entry[1]??'';
  if(index==='?')continue;
  out.push(entry);
  if(/[RC]/.test(index+worktree))out.push(entries[++i]??'');
 }
 return out.join('\0');
}
export const reviewSnapshotDrift=(before:ReviewSnapshotParts,after:ReviewSnapshotParts)=>before.trackedStatus!==after.trackedStatus||before.diff!==after.diff||before.stagedDiff!==after.stagedDiff||before.index!==after.index;
const unmerged=(file:GitFile)=>file.index==='U'||file.worktree==='U'||(file.index==='A'&&file.worktree==='A')||(file.index==='D'&&file.worktree==='D');
const reviewReason=(error:unknown)=>error instanceof HarnessError?error.message:'Review identity is unavailable.';
// Digest each untracked path under as few guard acquisitions as the broker
// allows: at most 256 paths and ~48 KiB of JSON per acquire — a request over
// the broker's 64 KiB line limit makes it exit mid-session. Order and error
// propagation match the previous per-file loop.
async function untrackedDigests(paths:string[],signal:AbortSignal,verifyStability=false){
 const results:{hash:string,binary:boolean}[]=[];
 let i=0;
 while(i<paths.length){
  let bytes=0,j=i;
  while(j<paths.length&&j-i<256){
   const next=paths[j].length+64;
   if(j>i&&bytes+next>48*1024)break;
   bytes+=next;j++;
  }
  const batch=paths.slice(i,j);
  await withPathGuard(batch.map(path=>({path,leaf:true,readOnly:true})),signal,async()=>{
   for(const path of batch)results.push(await untrackedDigestBytes(path,signal,verifyStability));
  });
  i=j;
 }
 return results;
}

/** Remove a working copy that preparation did not bind. The branch is deleted only when this call created it. */
export async function discardUnboundWorktree(executable:string,commonDirectory:string,path:string,branch?:string){
 const signal=new AbortController().signal,git=(args:string[])=>nativeGit(executable,commonDirectory,undefined,args,signal);
 await git(['worktree','remove','--force',path]).catch(()=>rm(path,{recursive:true,force:true}).catch(()=>{}));
 // A branch stays checked out until its worktree is gone, so this can only land after removal.
 if(branch)await git(['branch','-D',branch]).catch(()=>{});
}
/** Explicit project enrollment and per-main-agent worktrees. Company references never fall back locally. */
export class ProjectTools{
 readonly workspace:WorkspaceRepository;private readonly queues=new Map<string,Promise<unknown>>();
 private readonly reviewComparisons=new ComparisonSnapshots();
 private readonly attributionSecret=mintLineAttributionSecret();
 private readonly attributionBusy=new Set<string>();
 private readonly historySnapshots=new GitHistorySnapshots();
 private scanHost:SecretScanHost|undefined;
 secretScanHost():SecretScanHost{return this.scanHost??=new SecretScanHost(this.store);}
 constructor(readonly store:Store,readonly options:ProjectToolOptions={}){this.workspace=new WorkspaceRepository(store);}
 private exclusive<T>(key:string,action:()=>Promise<T>):Promise<T>{const next=(this.queues.get(key)??Promise.resolve()).catch(()=>{}).then(action);this.queues.set(key,next);void next.finally(()=>{if(this.queues.get(key)===next)this.queues.delete(key);}).catch(()=>{});return next;}
 private gitExecutable(){return this.options.git??gitExecutable();}
 async git(path:string,args:string[],signal?:AbortSignal,environment:NodeJS.ProcessEnv={},outputLimit?:number){
  const workspace=scanWorkspaceBindings(this.store).map(item=>item.binding).find(item=>item.path===path);
  if(!workspace)throw new HarnessError('CAPABILITY_DENIED','This project is a plain local folder — Git changes need a managed working copy. Choose "Prepare workspace" or reconnect the project as a managed copy.');
  const bound=await this.binding(workspace.projectId,workspace.threadId),family=privateFamilyForBinding(this.store,workspace);
  if(bound.workspace?.id!==workspace.id||!family)throw new HarnessError('CAPABILITY_DENIED','This project is a plain local folder — Git changes need a managed working copy. Choose "Prepare workspace" or reconnect the project as a managed copy.');
  return withPrivateGitFamily(family,signal??new AbortController().signal,(metadata,worktree,active)=>nativeGit(this.gitExecutable(),metadata,worktree,args,active,environment,undefined,outputLimit));
 }
 /** Serialized, attested access to a managed working copy for M08 workspace services. */
 async managedWorktree<T>(projectId:string,threadId:string,action:(context:{git:(args:string[],environment?:NodeJS.ProcessEnv,input?:string)=>Promise<string>,worktree:string,binding:WorkspaceBinding,signal:AbortSignal})=>Promise<T>):Promise<T>{
  const bound=await this.binding(projectId,threadId);
  if(!bound.workspace)throw new HarnessError('CAPABILITY_DENIED','This project is a plain local folder — Git changes need a managed working copy. Choose "Prepare workspace" or reconnect the project as a managed copy.');
  const workspace=bound.workspace;
  return this.exclusive(projectId,()=>this.withGitOperation(projectId,threadId,true,async(metadata,path,signal,managed)=>{
   if(!managed)throw new HarnessError('CAPABILITY_DENIED','This project is a plain local folder — Git changes need a managed working copy. Choose "Prepare workspace" or reconnect the project as a managed copy.');
   return action({git:(args,environment,input)=>nativeGit(this.gitExecutable(),metadata,path,args,signal,environment??{},input),worktree:path,binding:workspace,signal});
  }));
 }
 private project(projectId:string){const project=storedWorkspaceProject(this.store,id.parse(projectId));if(!project)throw new HarnessError('NOT_FOUND','Project is unavailable.');if(project.authority.kind!=='local')throw new HarnessError('CAPABILITY_DENIED','Company authority cannot use personal project tools.');return project;}
 async binding(projectId:string,threadId?:string):Promise<{project:ProjectSummary;path:string;workspace?:WorkspaceBinding}>{
  const project=this.project(projectId);let workspace:WorkspaceBinding|undefined;
  if(threadId){const thread=storedWorkspaceCustodyThread(this.store,id.parse(threadId));if(!thread||thread.projectId!==project.id||thread.kind==='delegate'||thread.kind==='side'||Boolean(thread.sideParentId))throw new HarnessError('CAPABILITY_DENIED','Select a main thread belonging to this project.');workspace=thread.workspaceId?storedWorkspaceBinding(this.store,thread.workspaceId)??undefined:undefined;if(thread.workspaceId&&(!workspace||workspace.id!==thread.workspaceId||workspace.threadId!==thread.id||workspace.projectId!==project.id))throw new HarnessError('CAPABILITY_DENIED','The working copy binding is unavailable.');}
  const root=storedWorkspaceProjectRoot(this.store,project.id),path=workspace?.path??root?.path;
  if(!path||!root)throw new HarnessError('PROJECT_NOT_CONNECTED','Connect this project to a local folder.');
  if(resolve(await realpath(path))!==resolve(path)||!equal(await identity(path),workspace?.identity??root.identity))throw new HarnessError('CAPABILITY_DENIED','The project folder changed. Reconnect it explicitly.');
  return{project,path,...(workspace?{workspace}:{})};
 }
 async connect(command:HostCommand){
  const existing=this.store.receipt(command);if(existing)return existing;
  const p=z.strictObject({name:label,path:z.string().min(1).max(4096),threadId:id.optional(),baseRevision:z.number().int().nonnegative().optional()}).parse(command.payload),path=await canonical(p.path);assertNotStorage(path,this.store.dataDir);
  if(inside(this.store.dataDir,path)||inside(path,this.store.dataDir))throw new HarnessError('CAPABILITY_DENIED','Choose a project folder outside harness application data.');
  const captured=await identity(path);await this.validateRepository(path).catch(error=>{if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;});
  return this.store.command(command,()=>{
   const state=this.workspace.read();if(p.baseRevision!==undefined&&p.baseRevision!==state.state.revision)throw new HarnessError('WORKSPACE_CHANGED','The workspace revision changed.');
   let project=state.projects.find(item=>item.authority.kind==='local'&&item.rootPath===path);project??={id:randomUUID(),name:p.name,rootPath:path,authority:{kind:'local'},createdAt:new Date().toISOString()};
   this.store.put('workspaceProject',project.id,null,project);this.store.put('workspaceProjectRoot',project.id,null,{path,identity:captured});
   if(p.threadId){const thread=storedWorkspaceCustodyThread(this.store,p.threadId);if(!thread||thread.runId||thread.sessionPath||thread.workspaceId)throw new HarnessError('PROJECT_BUSY','Connect a project before starting this thread.');this.store.put('thread',thread.id,thread.id,{...thread,projectId:project.id,projectName:project.name});}
   this.store.put('workspaceState','personal',null,{...state.state,revision:state.state.revision+1});
   return {...this.workspace.read(),connectedProjectId:project.id} satisfies WorkspaceCommandResult;
  });
 }
 async validateRepository(path:string,workspace?:WorkspaceBinding){
  const dot=join(path,'.git'),info=await lstat(dot);let common=dot;
  if(workspace){if(!info.isFile()||info.nlink!==1)throw new HarnessError('CAPABILITY_DENIED','Managed Git binding changed.');const text=(await readBoundFile(dot,4096)).toString().trim();if(text!=='gitdir: '+workspace.gitDirectory.replaceAll('\\','/')){
    if(text!=='gitdir: '+workspace.gitDirectory)throw new HarnessError('CAPABILITY_DENIED','Managed worktree metadata changed.');
   }common=workspace.commonDirectory;const back=(await readBoundFile(join(workspace.gitDirectory,'gitdir'),4096)).toString().trim();const canonicalExisting=async(value:string)=>{const resolved=resolve(await realpath(value));return process.platform==='win32'?resolved.toLowerCase():resolved;};if(await canonicalExisting(back)!==await canonicalExisting(dot)||await canonicalExisting(resolve(workspace.gitDirectory,'../..'))!==await canonicalExisting(common)||(await readBoundFile(join(workspace.gitDirectory,'commondir'),4096)).toString().trim()!=='../..')throw new HarnessError('CAPABILITY_DENIED','Managed worktree family changed.');
  }else if(!info.isDirectory()||info.isSymbolicLink())throw new HarnessError('CAPABILITY_DENIED','Only ordinary repositories and verified application-managed worktrees are supported.');
  const config=(await readBoundFile(join(common,'config'),1024*1024)).toString().replace(/\\\r?\n/g,'');if(/\[\s*(?:include(?:if)?|filter|extensions)(?:\s|["\]])/i.test(config))throw new HarnessError('CAPABILITY_DENIED','Repository config redirects and executable filters are unsupported.');
  for(const file of ['objects/info/alternates','objects/info/http-alternates'])try{await lstat(join(common,file));throw new HarnessError('CAPABILITY_DENIED','Alternate object stores are unsupported.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  return{common,gitDirectory:workspace?.gitDirectory??common};
 }
 async prepareWorkspace(thread:Thread){
  if(!thread.projectId||thread.workspaceId||thread.sessionPath||thread.sideParentId||thread.kind==='delegate')return;
  if(!storedWorkspaceProjectRoot(this.store,thread.projectId))return;
  await this.exclusive(thread.projectId,async()=>{
   const current=storedWorkspaceCustodyThread(this.store,thread.id);if(!current||current.workspaceId||current.sessionPath)return;
   const base=await this.binding(thread.projectId!);
   if(!storedWorkspaceGitFamily(this.store,thread.projectId!)){try{await lstat(join(base.path,'.git'));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}}
   const family=await importGitFamily(this.store,thread.projectId!,base.path,base.workspace,this.gitExecutable(),new AbortController().signal),workspaceId=randomUUID(),path=join(this.store.dataDir,'worktrees',workspaceId),branch='gen/'+thread.id.replace(/[^a-zA-Z0-9_-]/g,'-')+'-'+workspaceId.slice(0,8);
   await mkdir(dirname(path),{recursive:true});
   const controller=new AbortController();
   let added=false,bound=false;
   try{
    await withPathGuard([{path:family.commonDirectory,leaf:false,allowChildWrites:true},{path:join(family.commonDirectory,'config'),leaf:true,readOnly:true,allowChildWrites:true,childWriteRoot:family.commonDirectory}],controller.signal,async()=>{
     if(!sameIdentity(await directoryIdentity(family.commonDirectory),family.commonDirectoryIdentity))throw new HarnessError('CAPABILITY_DENIED','Private Git family changed.');
     const head=(await nativeGit(this.gitExecutable(),family.commonDirectory,undefined,['rev-parse','HEAD'],controller.signal)).trim();
     if(!/^[0-9a-f]{40}$/.test(head))throw new HarnessError('CAPABILITY_DENIED','Private Git HEAD is unavailable.');
     await nativeGit(this.gitExecutable(),family.commonDirectory,undefined,['worktree','add','-b',branch,path,head],controller.signal);
     added=true;
    },()=>controller.abort());
    const pointer=(await readBoundFile(join(path,'.git'),4096)).toString('utf8').trim().replace(/^gitdir: /,'');
    const binding:WorkspaceBinding={id:workspaceId,threadId:thread.id,projectId:thread.projectId!,familyId:family.projectId,path,branch,gitDirectory:resolve(pointer),commonDirectory:family.commonDirectory,identity:await identity(path),gitDirectoryIdentity:await identity(resolve(pointer)),commonDirectoryIdentity:await identity(family.commonDirectory)};await this.validateRepository(path,binding);
    this.store.internal('workspace.working-copy.created',thread.id,()=>{const latest=storedWorkspaceCustodyThread(this.store,thread.id);if(!latest||latest.workspaceId||latest.epoch!==current.epoch||latest.runId!==current.runId)throw new HarnessError('WORKSPACE_CHANGED','Thread changed while creating its working copy.');this.store.put('workspaceBinding',workspaceId,thread.id,binding);this.store.put('thread',thread.id,thread.id,{...latest,workspaceId});const grant:ResourceGrant={id:randomUUID(),threadId:thread.id,kind:'project',path,label:base.project.name,writable:true,createdAt:new Date().toISOString(),identity:binding.identity};this.store.put('resource',grant.id,thread.id,grant);});
    bound=true;
   }finally{
    // The guard aborts controller when custody is lost, which is exactly when
    // cleanup must still run — a dead signal would skip it. A bound workspace is
    // the thread's, so only an unbound one is discarded.
    if(!bound)await discardUnboundWorktree(this.gitExecutable(),family.commonDirectory,path,added?branch:undefined);
   }
  });
 }
 /** Allocate one distinct managed worktree for a write-capable delegate child.
  * This is the only ProjectTools entry point that accepts a delegate child
  * identity before the child thread row exists. Allocation is authority-bearing:
  * it consumes one exact M02 approval atomically with the durable allocation and
  * binding, and the returned proof still has to be enforced by an OS backend. */
 async allocateManagedChildWorkspace(input:ManagedChildAllocationInput):Promise<ManagedChildWorkspaceBindingV1>{
  const parent=storedWorkspaceCustodyThread(this.store,id.parse(input.parentThreadId));
  if(!parent||parent.projectId!==input.projectId||parent.kind==='delegate'||parent.kind==='side'||parent.sideParentId)throw new HarnessError('CAPABILITY_DENIED','Managed child workspaces require a main parent thread in the selected project.');
  if(storedWorkspaceCustodyThread(this.store,input.childThreadId))throw new HarnessError('INVALID_INPUT','The managed child thread already exists.');
  const expectedOwner={threadId:parent.id,runId:input.owner.runId,epoch:input.owner.epoch,projectId:parent.projectId??null,workspaceId:parent.workspaceId??null,accountBinding:parent.accountId??null};
  if(digest(input.owner)!==digest(expectedOwner))throw new HarnessError('APPROVAL_REQUIRED','Managed child approval belongs to another parent owner binding.');
  const existing=this.store.all<ManagedChildWorkspaceBindingV1>('managedChildWorkspace').find(item=>item.workId===input.workId||item.childThreadId===input.childThreadId);
  if(existing){
   const parsed=managedChildWorkspaceBindingV1Schema.parse(existing);
   if(parsed.workId!==input.workId||parsed.childThreadId!==input.childThreadId||parsed.parentThreadId!==input.parentThreadId||parsed.projectId!==input.projectId||parsed.approvalId!==input.approvalId||parsed.backendProofRef!==input.backendProofRef||parsed.profileDigest!==input.profileDigest||digest(parsed.owner)!==digest(input.owner)||(parsed.repositoryGroupDigest??null)!==(input.repositoryGroup?digest(input.repositoryGroup):null)||(parsed.provisioning?.manifestId??null)!==(input.provisionManifest?.id??null))
    throw new HarnessError('STALE_AGENT_AUTHORITY','A conflicting managed child workspace allocation already exists.');
   const binding=storedWorkspaceBinding(this.store,parsed.workspaceId);
   if(!binding||binding.threadId!==input.childThreadId||binding.projectId!==input.projectId||binding.path!==parsed.path)throw new HarnessError('CAPABILITY_DENIED','The managed child worktree binding is unavailable.');
   return parsed;
  }
  const rawApproval=this.store.get('approval',input.approvalId);
  let approval;try{approval=approvalSchema.parse(rawApproval);}catch{throw new HarnessError('APPROVAL_REQUIRED','Managed child allocation approval is unavailable or malformed.');}
  const operation=this.store.get<Operation>('operation',approval.operationId);
  const exactOperation=operation&&operation.threadId===input.parentThreadId&&operation.kind===managedChildAllocationOperationKind&&operation.approved&&operation.status==='prepared'
   &&digest(operation.args)===digest(managedChildAllocationOperationArgs(input));
  const exactApprovalBinding=exactOperation&&approval.operationId===operation!.id
   &&digest(approval.targetPreconditions)===digest(Object.entries(operation!.preconditions).map(([key,value])=>key+'='+value))
   &&(approval.hostAuthenticator!==undefined||approval.actionCommitment===operationActionCommitment(operation!,parent));
  if(digest(approval.owner)!==digest(input.owner)||approval.remainingUses<1||approval.expiresAt<=new Date().toISOString()||!exactApprovalBinding)
   throw new HarnessError('APPROVAL_REQUIRED','Managed child allocation requires the exact current parent approval.');
  return this.exclusive(input.projectId,async()=>{
   const base=await this.binding(input.projectId);
   const parentWorkspace=await this.binding(input.projectId,input.parentThreadId);
   const family=await importGitFamily(this.store,input.projectId,base.path,base.workspace,this.gitExecutable(),new AbortController().signal);
   const allocationId=randomUUID(),workspaceId=randomUUID(),path=join(this.store.dataDir,'worktrees',workspaceId),branch='gen/child-'+input.childThreadId.replace(/[^a-zA-Z0-9_-]/g,'-')+'-'+workspaceId.slice(0,8);
   await mkdir(dirname(path),{recursive:true});
   const controller=new AbortController();let added=false,bound=false;
   try{
    await withPathGuard([{path:family.commonDirectory,leaf:false,allowChildWrites:true},{path:join(family.commonDirectory,'config'),leaf:true,readOnly:true,allowChildWrites:true,childWriteRoot:family.commonDirectory}],controller.signal,async()=>{
     if(!sameIdentity(await directoryIdentity(family.commonDirectory),family.commonDirectoryIdentity))throw new HarnessError('CAPABILITY_DENIED','Private Git family changed.');
     const head=(await nativeGit(this.gitExecutable(),family.commonDirectory,undefined,['rev-parse','HEAD'],controller.signal)).trim();
     if(!/^[0-9a-f]{40}$/.test(head))throw new HarnessError('CAPABILITY_DENIED','Private Git HEAD is unavailable.');
     await nativeGit(this.gitExecutable(),family.commonDirectory,undefined,['worktree','add','-b',branch,path,head],controller.signal);
     added=true;
    },()=>controller.abort());
    const pointer=(await readBoundFile(join(path,'.git'),4096)).toString('utf8').trim().replace(/^gitdir: /,'');
    const binding:WorkspaceBinding={id:workspaceId,threadId:input.childThreadId,projectId:input.projectId,familyId:family.projectId,path,branch,gitDirectory:resolve(pointer),commonDirectory:family.commonDirectory,identity:await identity(path),gitDirectoryIdentity:await identity(resolve(pointer)),commonDirectoryIdentity:await identity(family.commonDirectory)};
    await this.validateRepository(path,binding);
    if(input.repositoryGroup){
     const selected=new CheckpointService(this.store).selectRepository(input.repositoryGroup,{repositoryId:input.projectId});
     if(selected.length!==1||selected[0]!.repositoryId!==input.projectId)throw new HarnessError('CAPABILITY_DENIED','Managed child allocation selects exactly one granted repository.');
     const selectedBinding=selected[0]!;
     if(!parentWorkspace.workspace)throw new HarnessError('CAPABILITY_DENIED','The selected parent managed worktree is unavailable.');
     if(digest(parentWorkspace.workspace)!==selectedBinding.worktreeBinding||digest(parentWorkspace.workspace.commonDirectoryIdentity)!==digest(selectedBinding.commonDirectoryIdentity))throw new HarnessError('CAPABILITY_DENIED','The approved repository group binding does not match the selected parent worktree.');
    }
    let provisioning:ManagedChildWorkspaceBindingV1['provisioning'];
    if(input.provisionManifest){
     const provisioned=await new CheckpointService(this.store).provisionManifest(input.provisionManifest,parentWorkspace.path,path,controller.signal);
     if(provisioned.entries.some(entry=>!entry.copied))throw new HarnessError('PROVISIONING_FAILED','The approved managed child setup manifest could not be copied completely.');
     provisioning={manifestId:input.provisionManifest.id,copied:provisioned.copied,entries:provisioned.entries};
    }
    const now=new Date().toISOString();
    const allocation:ManagedChildWorkspaceBindingV1=managedChildWorkspaceBindingV1Schema.parse({version:1,allocationId,workId:input.workId,parentThreadId:input.parentThreadId,childThreadId:input.childThreadId,projectId:input.projectId,workspaceId,branch,path,owner:input.owner,approvalId:input.approvalId,approvalCommitment:approval.actionCommitment,backendProofRef:input.backendProofRef,profileDigest:input.profileDigest,state:'ALLOCATED',createdAt:now,updatedAt:now,...(input.repositoryGroup?{repositoryGroupDigest:digest(input.repositoryGroup)}:{}),...(provisioning?{provisioning}:{}) ,revision:1});
    this.store.internal('workspace.managed-child.allocated',input.parentThreadId,()=>{
     if(storedWorkspaceCustodyThread(this.store,input.childThreadId))throw new HarnessError('INVALID_INPUT','The managed child thread already exists.');
     if(this.store.get<ManagedChildWorkspaceBindingV1>('managedChildWorkspace',allocationId))throw new HarnessError('INVALID_INPUT','The managed child allocation already exists.');
     const current=this.store.get('approval',input.approvalId);
     const exact=approvalSchema.parse(current);
     if(digest(exact.owner)!==digest(input.owner)||exact.remainingUses<1||exact.expiresAt<=new Date().toISOString()||exact.actionCommitment!==approval.actionCommitment)throw new HarnessError('APPROVAL_REQUIRED','Managed child allocation approval changed before allocation.');
     const currentOperation=this.store.get<Operation>('operation',approval.operationId);
     if(!currentOperation||currentOperation.status!=='prepared'||!currentOperation.approved||digest(currentOperation.args)!==digest(operation!.args))throw new HarnessError('APPROVAL_REQUIRED','Managed child allocation operation changed before allocation.');
     this.store.put('approval',input.approvalId,input.parentThreadId,{...exact,remainingUses:0});
     this.store.put('operation',currentOperation.id,input.parentThreadId,{...currentOperation,status:'succeeded',result:{managedChildAllocationId:allocationId,workspaceId}});
     this.store.put('workspaceBinding',workspaceId,input.childThreadId,binding);
     this.store.put('managedChildWorkspace',allocationId,input.parentThreadId,allocation);
    });
    bound=true;
    return allocation;
   }finally{
    if(!bound)await discardUnboundWorktree(this.gitExecutable(),family.commonDirectory,path,added?branch:undefined);
   }
  });
 }
 private managedChildAllocation(workId:string){
  const allocation=this.store.all<ManagedChildWorkspaceBindingV1>('managedChildWorkspace').find(item=>item.workId===workId);
  if(!allocation)throw new HarnessError('NOT_FOUND','Managed child worktree allocation is unavailable.');
  return managedChildWorkspaceBindingV1Schema.parse(allocation);
 }
 private async withManagedChildGit<T>(allocation:ManagedChildWorkspaceBindingV1,action:(git:(args:string[],worktree?:string)=>Promise<string>,path:string,commonDirectory:string)=>Promise<T>){
  const binding=storedWorkspaceBinding(this.store,allocation.workspaceId);
  if(!binding||binding.threadId!==allocation.childThreadId||binding.projectId!==allocation.projectId||binding.path!==allocation.path)throw new HarnessError('CAPABILITY_DENIED','The managed child worktree binding is unavailable.');
  await this.validateRepository(binding.path,binding);
  const attestation=privateFamilyForBinding(this.store,binding);
  if(!attestation)throw new HarnessError('CAPABILITY_DENIED','The managed child Git family is unavailable.');
  return withPrivateGitFamily(attestation,new AbortController().signal,(metadata,path,signal)=>action((args,worktree=path)=>nativeGit(this.gitExecutable(),metadata,worktree,args,signal),path,binding.commonDirectory));
 }
 private async refreshManagedChildRetention(allocation:ManagedChildWorkspaceBindingV1){
  const work=this.store.get<{state:string}>('agentWork',allocation.workId);
  const terminal=work?['CANCELLED','INTERRUPTED','FAILED','COMPLETED_REPORTED','VERIFIED'].includes(work.state):false;
  const result=await this.withManagedChildGit(allocation,async(git)=>{
   const raw=await git(['status','--porcelain=v1','-z','--untracked-files=all']);
   const entries=raw.split(' ').filter(Boolean);
   const stat=await git(['diff','--stat','--full-index','--no-ext-diff','--no-textconv']).catch(()=> '');
   return{dirty:entries.length>0,files:entries.slice(0,100).map(entry=>entry.length>3?entry.slice(3):entry),changeCount:entries.length,diffStat:stat.trim()};
  });
  if(terminal&&allocation.state==='ALLOCATED'){
   const next={...allocation,state:(result.dirty?'RETAINED_DIRTY':'TEARDOWN_CONFIRMED') as ManagedChildWorkspaceBindingV1['state'],updatedAt:new Date().toISOString(),revision:allocation.revision+1};
   this.store.internal('workspace.managed-child.retained',allocation.parentThreadId,()=>this.store.put('managedChildWorkspace',allocation.allocationId,allocation.parentThreadId,next));
   return{allocation:next,...result,terminal};
  }
  return{allocation,...result,terminal};
 }
 /** Open metadata for a retained managed child. This is read-only and never
  * infers authority to write or delete the worktree. */
 async openManagedChildWorkspace(workId:string){
  const allocation=this.managedChildAllocation(workId);
  const binding=storedWorkspaceBinding(this.store,allocation.workspaceId);
  if(!binding)throw new HarnessError('CAPABILITY_DENIED','The managed child worktree binding is unavailable.');
  await this.validateRepository(binding.path,binding);
  return{allocation,repositoryId:allocation.projectId,branch:allocation.branch,worktreeId:allocation.workspaceId,path:allocation.path,ownerThreadId:allocation.childThreadId};
 }
 /** Review the exact retained child checkout and refresh its durable retention
  * state from real Git status; untracked files count as dirty. */
 async reviewManagedChildWorkspace(workId:string){
  return this.refreshManagedChildRetention(this.managedChildAllocation(workId));
 }
 /** Release one retained child only after the caller has confirmed child
  * teardown. The exact confirmation and allocation revision are required so a
  * stale UI cannot delete a newly changed retention record. */
 async releaseManagedChildWorkspace(input:{workId:string;confirm:string;expectedRevision:number}){
  if(input.confirm!=='DELETE')throw new HarnessError('APPROVAL_REQUIRED','Type explicit DELETE confirmation before releasing the retained child worktree.');
  let allocation=this.managedChildAllocation(input.workId);
  if(allocation.revision!==input.expectedRevision)throw new HarnessError('STALE_REVISION','The retained child worktree changed; review it again.');
  const work=this.store.get<{state:string}>('agentWork',allocation.workId);
  if(!work||!['CANCELLED','INTERRUPTED','FAILED','COMPLETED_REPORTED','VERIFIED'].includes(work.state))throw new HarnessError('APPROVAL_REQUIRED','The managed child is not terminal; stop it before deletion.');
  allocation=(await this.refreshManagedChildRetention(allocation)).allocation;
  if(allocation.revision!==input.expectedRevision)throw new HarnessError('STALE_REVISION','Review the refreshed dirty state before deletion.');
  if(allocation.state!=='RETAINED_DIRTY'&&allocation.state!=='TEARDOWN_CONFIRMED')throw new HarnessError('APPROVAL_REQUIRED','The managed child teardown is not durably confirmed.');
  const binding=storedWorkspaceBinding(this.store,allocation.workspaceId);
  if(!binding)throw new HarnessError('CAPABILITY_DENIED','The managed child worktree binding is unavailable.');
  await this.withManagedChildGit(allocation,async()=>{});
  if(!inside(join(this.store.dataDir,'worktrees'),allocation.path))throw new HarnessError('CAPABILITY_DENIED','Managed child deletion stays inside the managed worktree root.');
  await rm(allocation.path,{recursive:true,force:true,maxRetries:5});
  const signal=new AbortController().signal;
  await nativeGit(this.gitExecutable(),binding.commonDirectory,undefined,['worktree','prune'],signal);
  await nativeGit(this.gitExecutable(),binding.commonDirectory,undefined,['branch','-D',allocation.branch],signal);
  await lstat(allocation.path).then(()=>{throw new HarnessError('VERIFICATION_FAILED','The retained child worktree still exists after removal.');},error=>{if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;});
  const released={...allocation,state:'RELEASED' as const,updatedAt:new Date().toISOString(),revision:allocation.revision+1};
  this.store.internal('workspace.managed-child.released',allocation.parentThreadId,()=>this.store.put('managedChildWorkspace',allocation.allocationId,allocation.parentThreadId,released));
  return{allocation:released,released:true};
 }
 private async withGitOperation<T>(projectId:string,threadId:string|undefined,write:boolean,action:(metadata:string,path:string,signal:AbortSignal,managed:boolean,owner?:string)=>Promise<T>,requestSignal?:AbortSignal):Promise<T>{
  const binding=await this.binding(projectId,threadId),family=binding.workspace?privateFamilyForBinding(this.store,binding.workspace):undefined,signal=requestSignal??new AbortController().signal;
  if(family){const workspace=binding.workspace!;const owner=hash('gen-viewed-owner:v1\0'+JSON.stringify(['managed',projectId,workspace.id,workspace.familyId??'',workspace.identity.dev,workspace.identity.ino]));return withPrivateGitFamily(family,signal,(metadata,path,active)=>action(metadata,path,active,true,owner));}
  if(write)throw new HarnessError('CAPABILITY_DENIED','This project is a plain local folder — Git changes need a managed working copy. Choose "Prepare workspace" or reconnect the project as a managed copy.');
  if(!binding.workspace){
   // A plain folder without ordinary Git metadata is not a repository. Refuse
   // it before the recoverable import/copy path so read-only project context
   // cannot spend a cold filesystem-guard startup scanning nothing.
   try{const dot=await lstat(join(binding.path,'.git'));if(!dot.isDirectory()||dot.isSymbolicLink())throw new HarnessError('CAPABILITY_DENIED','Only ordinary repositories and verified application-managed worktrees are supported.');}
   catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')throw new HarnessError('CAPABILITY_DENIED','Only ordinary repositories and verified application-managed worktrees are supported.');throw error;}
  }
  const imported=await importGitFamily(this.store,projectId,binding.path,binding.workspace,this.gitExecutable(),signal);
  const expected=binding.workspace?.identity??storedWorkspaceProjectRoot(this.store,projectId)?.identity;
  if(!expected)throw new HarnessError('CAPABILITY_DENIED','Project identity is unavailable.');
  const owner=hash('gen-viewed-owner:v1\0'+JSON.stringify(['legacy',projectId,expected.dev,expected.ino]));
  return withLegacyGitView(imported,binding.path,binding.workspace,this.gitExecutable(),signal,(metadata,path,active)=>action(metadata,path,active,false,owner),expected);
 }
 private async fileReview(file:GitFile,index:Map<string,{mode:string;sha:string;stage:number}>,headIndex:Map<string,{mode:string;sha:string;stage:number}>,root:string,signal:AbortSignal,worktreeOutcome?:WorktreeDigestOutcome):Promise<{staged?:FileReviewIdentity;unstaged?:FileReviewIdentity}>{
  if(signal.aborted)throw new HarnessError('CANCELLED','Git review cancelled.');
  const review:{staged?:FileReviewIdentity;unstaged?:FileReviewIdentity}={};
  const conflict=unmerged(file);
  const blob=(entry:{mode:string;sha:string;stage:number}|undefined):[string,string]|undefined=>entry&&entry.stage===0&&entry.mode!=='160000'?[entry.mode,entry.sha]:undefined;
  if(file.index!==' '&&file.index!=='?'){
   if(conflict)review.staged={unavailable:'Unmerged changes cannot be marked viewed.'};
   else{
    const head=headIndex.get(file.oldPath??file.path),indexed=index.get(file.path);
    if(head?.mode==='160000'||indexed?.mode==='160000')review.staged={unavailable:'Submodule entries cannot be marked viewed.'};
    else review.staged={fingerprint:reviewFingerprint('staged',file.path,file.oldPath,blob(head),indexed&&indexed.stage===0?blob(indexed):undefined)};
   }
  }
  if(file.worktree!==' '&&file.worktree!=='?'){
   if(conflict)review.unstaged={unavailable:'Unmerged changes cannot be marked viewed.'};
   else{
    const indexed=index.get(file.path);
    if(!indexed||indexed.stage!==0)review.unstaged={unavailable:'Index entry is unavailable.'};
    else if(indexed.mode==='160000')review.unstaged={unavailable:'Submodule entries cannot be marked viewed.'};
    else{
     let result:[string,string]|undefined;
     if(file.worktree!=='D'){try{
      if(worktreeOutcome){
       if('error'in worktreeOutcome)throw worktreeOutcome.error;
       result=worktreeOutcome.result;
      }else result=await worktreeDigest(root,file.path,signal);
     }catch(error){if(error instanceof HarnessError&&error.code==='CANCELLED')throw error;review.unstaged={unavailable:reviewReason(error)};}}
     if(!review.unstaged)review.unstaged={fingerprint:reviewFingerprint('unstaged',file.path,undefined,blob(indexed),result)};
    }
   }
  }
  return review;
 }
 private async fileReviews(files:GitFile[],index:Map<string,{mode:string;sha:string;stage:number}>,headIndex:Map<string,{mode:string;sha:string;stage:number}>,root:string,signal:AbortSignal):Promise<Map<GitFile,{staged?:FileReviewIdentity;unstaged?:FileReviewIdentity}>>{
  const digestFiles=files.filter(file=>{
   if(file.worktree===' '||file.worktree==='?'||file.worktree==='D'||unmerged(file))return false;
   const indexed=index.get(file.path);
   return Boolean(indexed&&indexed.stage===0&&indexed.mode!=='160000');
  }),outcomes=await worktreeDigests(root,digestFiles.map(file=>file.path),signal),positions=new Map(digestFiles.map((file,i)=>[file,outcomes[i]])),reviews=new Map<GitFile,{staged?:FileReviewIdentity;unstaged?:FileReviewIdentity}>();
  for(const file of files)reviews.set(file,await this.fileReview(file,index,headIndex,root,signal,positions.get(file)));
  return reviews;
 }
 private async status(metadata:string,path:string,signal:AbortSignal,managed:boolean,owner?:string,retryDrift=false):Promise<GitStatus>{
  const git=(args:string[])=>nativeGit(this.gitExecutable(),metadata,path,args,signal);
  const head=(await git(['rev-parse','HEAD'])).trim(),raw=await git(['status','--porcelain=v1','-b','-z',managed?'--untracked-files=all':'--untracked-files=no']),diff=await git(['diff','--full-index','--no-ext-diff','--no-textconv']),stagedDiff=await git(['diff','--cached','--full-index','--no-ext-diff','--no-textconv']),files:GitFile[]=[],untracked:string[]=[];
  const entries=raw.split('\0'),header=entries[0]??'';entries.shift();
  const branch=statusBranch(header);
  const pending:{name:string,item:GitFile}[]=[];for(let i=0;i<entries.length;i++){
   const entry=entries[i]!;if(!entry)continue;const index=entry[0]!,worktree=entry[1]!,name=entry.slice(3),oldPath=/[RC]/.test(index+worktree)?entries[++i]:undefined;
   if(!pathName.safeParse(name).success)throw new HarnessError('UNSUPPORTED_PATH',`The Git entry ${JSON.stringify(name.slice(0,80))} is not a supported project path.`);
   if(name.split('/').at(-1)==='.harness-directory-guard')continue;
   const item:GitFile={path:name,...(oldPath?{oldPath}:{}),index,worktree,staged:index!==' '&&index!=='?',untracked:index==='?',binary:false,added:null,removed:null};files.push(item);
   if(item.untracked)pending.push({name,item});
  }
  const digests=await untrackedDigests(pending.map(({name})=>join(path,name)),signal);
  pending.forEach(({name,item},i)=>{const data=digests[i]!;item.binary=data.binary;untracked.push(name+':'+data.hash);});
  const stats=(await git(['diff','--numstat','-z','--no-ext-diff','--no-textconv','HEAD'])).split('\0');
  for(let i=0;i<stats.length;i++){const row=stats[i];if(!row)continue;const[added,removed,...parts]=row.split('\t');let name=parts.join('\t');if(!name){i++;name=stats[++i]??'';}const item=files.find(item=>item.path===name);if(item){item.binary=added==='-';item.added=item.binary?null:Number(added);item.removed=item.binary?null:Number(removed);}}
  let review:GitStatus['review'];
  if(owner)try{
   review={version:1,owner};
   const tracked=files.filter(file=>!file.untracked);
   if(tracked.length){
    const lsFiles=await git(['ls-files','-s','-z']),index=lsEntries(lsFiles,1,2),headIndex=lsEntries(await git(['ls-tree','-r','-z','--full-tree','HEAD']),2);
    const initialReviews=await this.fileReviews(tracked,index,headIndex,path,signal);
    for(const file of tracked)file.review=initialReviews.get(file);
    const[rawAgain,lsAgain,diffAgain,stagedDiffAgain,headAgain]=await Promise.all([git(['status','--porcelain=v1','-b','-z',managed?'--untracked-files=all':'--untracked-files=no']),git(['ls-files','-s','-z']),git(['diff','--full-index','--no-ext-diff','--no-textconv']),git(['diff','--cached','--full-index','--no-ext-diff','--no-textconv']),git(['rev-parse','HEAD'])]);
    const before={trackedStatus:trackedStatusPorcelain(raw),diff,stagedDiff,index:lsFiles},after={trackedStatus:trackedStatusPorcelain(rawAgain),diff:diffAgain,stagedDiff:stagedDiffAgain,index:lsAgain};
    const drifted=reviewSnapshotDrift(before,after)||headAgain.trim()!==head;
    if(drifted&&retryDrift)throw new HarnessError('GIT_STATUS_CHANGED','Git status changed while reading.');
    // The clean second Git snapshot is the verification pass. Re-hashing every file
    // after it doubles refresh cost without closing the unavoidable race that follows
    // the final snapshot; per-file stability checks cover mutation during digest reads.
    if(drifted)review=undefined;
   }
  }catch(error){if(error instanceof HarnessError&&(error.code==='GIT_STATUS_CHANGED'||error.code==='CANCELLED'))throw error;review=undefined;}
  return{head,branch,revision:hash(JSON.stringify([head,branch,raw,diff,stagedDiff,untracked])),files,diff,stagedDiff,truncated:false,mode:managed?'managed':'legacy',gitWrite:managed,untrackedIncluded:managed,...(review?{review}:{})};
 }
 async gitStatus(projectId:string,threadId?:string):Promise<GitStatus>{return this.exclusive(projectId,()=>this.withGitOperation(projectId,threadId,false,async(metadata,path,signal,managed,owner)=>{
  try{return await this.status(metadata,path,signal,managed,owner,true);}
  catch(error){if(error instanceof HarnessError&&error.code==='GIT_STATUS_CHANGED')return this.status(metadata,path,signal,managed,owner,false);throw error;}
 }));}
 /** Lazy guarded read of the working copy's package.json for the scripts picker; never throws for content problems. */
 async scriptSuggestions(projectId:string,threadId?:string):Promise<ProjectScriptSuggestions>{
  const bound=await this.binding(projectId,threadId),path=bound.path,target=join(path,'package.json'),signal=new AbortController().signal;
  const saved=scanWorkspaceProjectScripts(this.store).map(item=>item.script).filter(item=>item.projectId===bound.project.id).map(item=>item.command);
  const lockfiles={pnpm:await lstat(join(path,'pnpm-lock.yaml')).then(()=>true,()=>false),yarn:await lstat(join(path,'yarn.lock')).then(()=>true,()=>false),npm:await lstat(join(path,'package-lock.json')).then(()=>true,()=>false)||await lstat(join(path,'npm-shrinkwrap.json')).then(()=>true,()=>false),count:0};
  lockfiles.count=[lockfiles.pnpm,lockfiles.yarn,lockfiles.npm].filter(Boolean).length;
  const missing:ProjectScriptSuggestions={status:'missing',runner:'npm',runnerSource:'default',multipleLockfiles:false,suggestions:[],skipped:0},unreadable=(reason?:ProjectScriptSuggestions['reason']):ProjectScriptSuggestions=>({status:'unreadable',...(reason?{reason}:{}) ,runner:'npm',runnerSource:'default',multipleLockfiles:false,suggestions:[],skipped:0});
  let data:Buffer;
  try{
   const resolved=await realpath(target);
   if(!inside(path,resolved))return unreadable('outside-working-copy');
   const info=await lstat(resolved);
   if(!info.isFile())return unreadable('not-a-file');
   data=await withPathGuard([{path:resolved,leaf:true,readOnly:true}],signal,()=>readBoundFile(resolved,256*1024));
  }catch(error){
   if((error as NodeJS.ErrnoException).code==='ENOENT')return missing;
   return unreadable(error instanceof HarnessError&&error.code==='RESOURCE_LIMIT'?'too-large':undefined);
  }
  let pkg:unknown;
  try{pkg=JSON.parse(data.toString('utf8').replace(/^﻿/,''));if(typeof pkg!=='object'||pkg===null||Array.isArray(pkg))throw Error('invalid');}catch{return unreadable('invalid-json');}
  const detected=detectRunner(pkg,lockfiles),result=suggestScripts(pkg,detected.runner,saved);
  return{status:'ok',runner:detected.runner,runnerSource:detected.runnerSource,multipleLockfiles:detected.multipleLockfiles,suggestions:result.suggestions,skipped:result.skipped};
 }
 private readonly lastFetched=new Map<string,string>();
 /** Local-only remote sync read (plan #1626 R1/R2/R5): never runs fetch or touches the network. */
 private async sync(projectId:string,metadata:string,path:string,signal:AbortSignal,managed:boolean,bound:{workspace?:WorkspaceBinding},threadId?:string):Promise<GitSyncResult>{
  const current=await this.status(metadata,path,signal,managed),git=(args:string[])=>nativeGit(this.gitExecutable(),metadata,path,args,signal);
  const family=bound.workspace?privateFamilyForBinding(this.store,bound.workspace)?.privateFamily:storedWorkspaceGitFamily(this.store,projectId),origin=/^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(family?.origin??'')?.[1];
  const remote=origin?{name:'origin' as const,repo:origin}:null;
  let upstream:GitSyncResult['upstream']=null;
  if(current.branch){
   const pairs=(await git(['config','--get-regexp','^branch\\.'+current.branch.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\.(remote|merge)$']).catch(()=>'')).trim().split('\n').filter(Boolean),config=Object.fromEntries(pairs.map(line=>{const[key,...rest]=line.split(/\s+/);return[key,rest.join(' ')];}));
   const candidates:string[]=[];
   if(config['branch.'+current.branch+'.remote']==='origin'&&config['branch.'+current.branch+'.merge']?.startsWith('refs/heads/'))candidates.push('refs/remotes/origin/'+config['branch.'+current.branch+'.merge'].slice('refs/heads/'.length));
   candidates.push('refs/remotes/origin/'+current.branch);
   const remoteRefs=(await git(['for-each-ref','--format=%(refname) %(objectname)','refs/remotes/origin']).catch(()=>'')).split('\n').filter(Boolean),oids=Object.fromEntries(remoteRefs.map(line=>{const[ref,oid]=line.split(' ');return[ref,oid];}));
   for(const ref of candidates){const oid=oids[ref];if(oid&&/^[a-f0-9]{40}$/.test(oid)){upstream={ref,short:ref.slice('refs/remotes/'.length),oid};break;}}
  }
  let ahead:number|null=null,behind:number|null=null;
  if(upstream){const[left,right]=(await git(['rev-list','--left-right','--count',upstream.oid+'...'+current.head])).trim().split(/\s+/);behind=Number(left);ahead=Number(right);}
  const state:GitSyncResult['state']=!current.branch?'detached':!remote?'no-remote':!upstream?'no-upstream':ahead===0&&behind===0?'up-to-date':behind===0?'ahead':ahead===0?'behind':'diverged';
  const blockers:GitSyncBlocker[]=[];
  if(threadId){const thread=storedWorkspaceCustodyThread(this.store,threadId);if(thread&&(thread.runId||thread.status==='working'||thread.status==='awaiting_input'))blockers.push('RUN_ACTIVE');}
  if(!managed)blockers.push('READ_ONLY');
  if(!remote)blockers.push('NO_REMOTE');
  if(state==='detached')blockers.push('DETACHED');
  if(state==='no-upstream')blockers.push('NO_UPSTREAM');
  if(state==='up-to-date')blockers.push('UP_TO_DATE');
  if(state==='ahead')blockers.push('AHEAD_ONLY');
  if(state==='diverged')blockers.push('DIVERGED');
  if(state==='behind'&&upstream){
   const changed=(await git(['-c','diff.renames=false','diff','--name-only','-z',current.head,upstream.oid])).split('\0').filter(Boolean),fold=(p:string)=>process.platform==='win32'?p.toLowerCase():p,remoteChanged=new Set(changed.map(fold)),dirty=new Set(current.files.flatMap(file=>[file.path,...(file.oldPath?[file.oldPath]:[])].map(fold)));
   // Ignored untracked files are absent from status files but a fast-forward still overwrites them.
   for(const ignored of (await git(['ls-files','-z','--others','--ignored','--exclude-standard','--',...changed]).catch(()=>'')).split('\0').filter(Boolean))dirty.add(fold(ignored));
   // Prefix match in both directions: upstream file vs local directory (and the reverse) still collides.
   // Sorted prefix lookup keeps the overlap scan O((m+n) log n) instead of O(m*n), which would block the server event loop on large upstream diffs.
   const dirtySorted=[...dirty].sort(),overlaps=(remotePath:string)=>{
    if(dirty.has(remotePath))return true;
    // Upstream path below a dirty file: any proper ancestor of remotePath that is itself dirty blocks the fast-forward.
    for(let i=remotePath.indexOf('/');i>0;i=remotePath.indexOf('/',i+1))if(dirty.has(remotePath.slice(0,i)))return true;
    // Dirty path below the upstream path: binary-search the first dirty entry at or after remotePath+'/'; siblings like 'a-b' sort before it and must not mask a hit.
    const bound=remotePath+'/';let lo=0,hi=dirtySorted.length;while(lo<hi){const mid=(lo+hi)>>1;if(dirtySorted[mid]<bound)lo=mid+1;else hi=mid;}
    const next=dirtySorted[lo];return next!==undefined&&next.startsWith(bound);
   };
   if([...remoteChanged].some(overlaps))blockers.push('DIRTY_OVERLAP');
  }
  return{branch:current.branch||null,head:current.head,revision:current.revision,remote,upstream,ahead,behind,state,lastFetchedAt:this.lastFetched.get(bound.workspace?.id??projectId)??null,blockers};
 }
 async gitSync(projectId:string,threadId?:string):Promise<GitSyncResult>{const bound=await this.binding(projectId,threadId);return this.exclusive(projectId,()=>this.withGitOperation(projectId,threadId,false,(metadata,path,signal,managed)=>this.sync(projectId,metadata,path,signal,managed,bound,threadId)));}
 /** User-triggered fetch into the private family (R3): moves only refs/remotes/origin/*, never branches, index or tree. */
 async gitFetch(projectId:string,threadId:string|undefined,remoteUrl:string,credentialConfig:string[],environment:NodeJS.ProcessEnv):Promise<GitSyncResult>{
  const bound=await this.binding(projectId,threadId);
  return this.exclusive(projectId,()=>this.withGitOperation(projectId,threadId,true,async(metadata,path,signal,managed)=>{
   await nativeGit(this.gitExecutable(),metadata,path,[...credentialConfig,'fetch','--no-tags','--prune','--no-write-fetch-head','--no-recurse-submodules','--',remoteUrl,'+refs/heads/*:refs/remotes/origin/*'],signal,environment);
   this.lastFetched.set(bound.workspace?.id??projectId,new Date().toISOString());
   return this.sync(projectId,metadata,path,signal,managed,bound,threadId);
  }));
 }
 /** Pull (R4): re-resolve after the fetch, refuse unless strictly behind, then fast-forward. */
 async gitFastForward(projectId:string,threadId:string|undefined,expected:{revision:string;head:string}):Promise<GitSyncResult>{
  const bound=await this.binding(projectId,threadId);
  return this.exclusive(projectId,()=>this.withGitOperation(projectId,threadId,true,async(metadata,path,signal,managed)=>{
   const current=await this.sync(projectId,metadata,path,signal,managed,bound,threadId);
   if(current.revision!==expected.revision||current.head!==expected.head)throw new HarnessError('REVISION_CHANGED','The working copy changed. Refresh, then pull again.');
   if(current.blockers.length)throw new HarnessError('PULL_BLOCKED','Pull is not available for this working copy.',{blockers:current.blockers});
   await nativeGit(this.gitExecutable(),metadata,path,['merge','--ff-only','--no-edit','--no-verify',current.upstream!.oid],signal);
   return this.sync(projectId,metadata,path,signal,managed,bound,threadId);
  }));
 }
 /** Read-only undo eligibility shared by the context preview and the write-time recheck. */
 private async undoEligibility(git:(args:string[])=>Promise<string>,managed:boolean,busy:boolean):Promise<{eligible:boolean;reason?:string;head?:string;branch?:string;subject?:string}>{
  if(!managed)return{eligible:false,reason:'Undo needs a managed working copy.'};
  let head='';try{head=(await git(['rev-parse','--verify','HEAD'])).trim();}catch{return{eligible:false,reason:'Refresh project details to check the last commit.'};}
  const branch=(await git(['branch','--show-current'])).trim();
  if(!branch)return{eligible:false,reason:'Detached HEAD cannot be undone here.'};
  const parents=(await git(['rev-list','--parents','-n','1','HEAD'])).trim().split(/\s+/);
  if(parents.length===1)return{eligible:false,reason:"The first commit can't be undone."};
  if(parents.length>2)return{eligible:false,reason:"Merge commits can't be undone."};
  // Local-only: any remote-tracking ref containing HEAD blocks undo, whatever its name.
  if((await git(['for-each-ref','--format=%(refname)','--contains',head,'refs/remotes'])).trim())return{eligible:false,reason:'This commit is on a remote-tracking branch.'};
  if(busy)return{eligible:false,reason:'Wait for the run to finish.'};
  const subject=(await git(['log','-1','--format=%s',head])).trim().slice(0,500);
  return{eligible:true,head,branch,subject};
 }
 private workspaceBusy(binding:{workspace?:WorkspaceBinding}):boolean{
  const workspace=binding.workspace;if(!workspace)return false;
  const owner=storedWorkspaceCustodyThread(this.store,workspace.threadId);
  return Boolean(owner&&(owner.runId||owner.status==='working'));
 }
 /** Read-only origin through the same attested managed/legacy Git boundary. */
 async gitReviewOrigin(projectId:string,threadId?:string){return this.exclusive(projectId,async()=>{
  const binding=await this.binding(projectId,threadId),signal=new AbortController().signal;
  if(binding.workspace&&privateFamilyForBinding(this.store,binding.workspace))return this.git(binding.path,['remote','get-url','origin'],signal);
  // Once enrolled, the Store-attested origin needs no source checkout or tracked-file projection.
  const family=await importGitFamily(this.store,projectId,binding.path,binding.workspace,this.gitExecutable(),signal);
  return withPathGuard([{path:family.commonDirectory,leaf:false}],signal,async()=>{
   if(!sameIdentity(await directoryIdentity(family.commonDirectory),family.commonDirectoryIdentity))throw new HarnessError('CAPABILITY_DENIED','Private Git family changed.');
   if(!family.origin)throw new HarnessError('GITHUB_REMOTE_REQUIRED','Use an enrolled origin hosted on github.com.',family.foreignOrigin?{foreignOrigin:true}:undefined);return family.origin;
  });
 });}
 async gitComparison(projectId:string,threadId:string|undefined,input:unknown):Promise<ComparisonRead>{
  const{scope}=ComparisonScopeSchema.parse(input),binding=await this.binding(projectId,threadId);
  return this.exclusive(projectId,()=>this.withGitOperation(projectId,threadId,false,async(metadata,path,signal,managed)=>{
   const owner=JSON.stringify([projectId,threadId??null,binding.path]);
   try{const value=await readLocalComparison({git:args=>nativeGit(this.gitExecutable(),metadata,path,args,signal),path,signal,managed,owner},scope);this.reviewComparisons.save(owner,value);return comparisonResult(value);}catch(error){return comparisonError(error);}
  }));
 }
 async gitComparisonFile(projectId:string,threadId:string|undefined,input:unknown){
  const request=ComparisonFileRequestSchema.parse(input),binding=await this.binding(projectId,threadId);
  return this.exclusive(projectId,()=>this.withGitOperation(projectId,threadId,false,async(metadata,path,signal,managed)=>{
   const owner=JSON.stringify([projectId,threadId??null,binding.path]),entry=this.reviewComparisons.get(owner,request.comparisonId);
   return readLocalComparisonFile({git:args=>nativeGit(this.gitExecutable(),metadata,path,args,signal),path,signal,managed,owner},entry.value,request.path);
  }));
 }
 /** Read-only commit history through the same attested managed/legacy Git boundary. */
 async gitHistory(projectId:string,threadId:string|undefined,input:{cursor?:string}):Promise<GitHistoryPage>{
  const binding=await this.binding(projectId,threadId);
  return this.exclusive(projectId,()=>this.withGitOperation(projectId,threadId,false,(metadata,path,signal)=>{
   const owner=JSON.stringify([projectId,threadId??null,binding.path]);
   return readHistoryPage({git:args=>nativeGit(this.gitExecutable(),metadata,path,args,signal),signal,owner},this.historySnapshots,input.cursor);
  }));
 }
 async gitHistoryCommit(projectId:string,threadId:string|undefined,input:{snapshotId:string;oid:string}):Promise<GitHistoryCommitDetail>{
  const binding=await this.binding(projectId,threadId);
  return this.exclusive(projectId,()=>this.withGitOperation(projectId,threadId,false,(metadata,path,signal)=>{
   const owner=JSON.stringify([projectId,threadId??null,binding.path]);
   return readHistoryCommit({git:args=>nativeGit(this.gitExecutable(),metadata,path,args,signal),signal,owner},this.historySnapshots,input.snapshotId,input.oid);
  }));
 }
 async gitHistoryFile(projectId:string,threadId:string|undefined,input:{comparisonId:string;path:string}):Promise<GitHistoryPatch>{
  const binding=await this.binding(projectId,threadId);
  return this.exclusive(projectId,()=>this.withGitOperation(projectId,threadId,false,(metadata,path,signal)=>{
   const owner=JSON.stringify([projectId,threadId??null,binding.path]);
   return readHistoryFile({git:args=>nativeGit(this.gitExecutable(),metadata,path,args,signal),signal,owner},this.historySnapshots,input.comparisonId,input.path);
  }));
 }
 async gitAction(projectId:string,threadId:string|undefined,input:{type:string;revision:string;paths?:string[];message?:string;name?:string;operationId?:string;secretApprovalId?:string},beforeWrite?:()=>void){
  const binding=await this.binding(projectId,threadId);
  return this.exclusive(projectId,()=>this.withGitOperation(projectId,threadId,true,async(metadata,path,signal,managed)=>{
   const current=await this.status(metadata,path,signal,managed);if(input.revision!==current.revision)throw new HarnessError('REVISION_CHANGED','The worktree changed. Refresh the review before applying this action.');const paths=z.array(pathName).min(1).max(1000).optional().parse(input.paths),git=(args:string[])=>nativeGit(this.gitExecutable(),metadata,path,args,signal);
   if(input.type==='stage'){if(!paths)throw new HarnessError('INVALID_INPUT','Choose files to stage.');beforeWrite?.();await git(['add','--',...paths]);}
   else if(input.type==='unstage'){if(!paths)throw new HarnessError('INVALID_INPUT','Choose files to unstage.');beforeWrite?.();await git(['restore','--staged','--',...paths]);}
   else if(input.type==='commit'){
    const message=z.string().trim().min(1).max(4000).parse(input.message),scanHost=this.secretScanHost();
    // A secret approval is meaningless when the host capability is off.
    if(input.secretApprovalId!==undefined&&!capabilityEnabled('workspace.secretScanV1'))throw new HarnessError('CAPABILITY_DENIED','Secret scanning is not available on this host.');
    // §3: scan the staged diff after the revision fence and before the write
    // when enforcement is active; the approval retry re-scans the same bytes.
    if(scanHost.active()){
     let scanResult;
     try{scanResult=scanDiff(current.stagedDiff,{scope:'commit',fingerprintKey:scanHost.key()});}
     catch(error){throw new HarnessError('SECRET_SCAN_FAILED','The secret check failed before anything was written.',{cause:String(error)});}
     scanHost.enforce({projectId,threadId:threadId??'',scope:'commit',binding:{revision:current.revision},result:scanResult,...(input.secretApprovalId!==undefined?{secretApprovalId:input.secretApprovalId}:{})});
    }
    beforeWrite?.();await git(['-c','commit.gpgsign=false','commit','-m',message]);
   }
   else if(input.type==='branch'){const branch=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9/_-]{0,150}$/).refine(value=>!value.endsWith('/')&&!value.includes('//')).parse(input.name);beforeWrite?.();await git(['switch','-c',branch]);}
   else if(input.type==='discard')await this.discardFile(projectId,threadId,paths,current,input.operationId,signal,path,git);
   else if(input.type==='undo'){
    const eligibility=await this.undoEligibility(git,managed,this.workspaceBusy(binding));
    if(!eligibility.eligible)throw new HarnessError('CAPABILITY_DENIED',eligibility.reason??'The last commit cannot be undone.');
    const message=(await git(['log','-1','--format=%B',eligibility.head!])).trim();
    if(!undoneCommitResultSchema.shape.message.safeParse(message).success)throw new HarnessError('INVALID_INPUT','The commit message is too large to restore here.');
    // Runs are admitted without this lock, so re-fence right before and right
    // after the reset; a run that landed in between rolls the pointer back.
    if(this.workspaceBusy(binding))throw new HarnessError('RUN_ACTIVE','Wait for the run to finish.');
    beforeWrite?.();
    await git(['reset','--soft','HEAD^']);
    if(this.workspaceBusy(binding)){await git(['reset','--soft',eligibility.head!]).catch(()=>{});throw new HarnessError('RUN_ACTIVE','Wait for the run to finish.');}
    // A patch larger than the read cap would fail status after the write;
    // keep the confirmed receipt with the fresh head instead.
    let after:GitStatus;try{after=await this.status(metadata,path,signal,managed);}catch{after={...current,head:(await git(['rev-parse','--verify','HEAD'])).trim()};}
    return{...after,undo:{undoneHead:eligibility.head!,head:after.head,message}};
   }
   else throw new HarnessError('INVALID_INPUT','Unknown Git action.');return this.status(metadata,path,signal,managed);
  }));
 }
 private async discardFile(projectId:string,threadId:string|undefined,paths:string[]|undefined,current:GitStatus,operationId:string|undefined,signal:AbortSignal,worktree:string,git:(args:string[])=>Promise<string>):Promise<void>{
  const literal=(path:string)=>':(literal)'+path;
  if(!paths||paths.length!==1)throw new HarnessError('INVALID_INPUT','Choose one file to discard.');
  const file=current.files.find(item=>item.path===paths[0]);
  if(!file)throw new HarnessError('REVISION_CHANGED','That file has no changes. Refresh the review.');
  // A run admitted to this working copy can be writing these files right now.
  const thread=threadId?storedWorkspaceCustodyThread(this.store,threadId):undefined;
  if(isRunActive(thread))throw new HarnessError('RUN_ACTIVE','Stop the run before discarding files.');
  if(file.index==='U'||file.worktree==='U'||file.index+file.worktree==='AA'||file.index+file.worktree==='DD')throw new HarnessError('CONFLICTED_PATH','Resolve the conflict in this file first.');
  // Git links (submodule entries) are never restorable one-file writes.
  // Literal pathspecs: Git treats '[]*?' as globs, which would let one row's
  // discard rewrite unrelated matching files the backup never covered.
  const entries=[...(await git(['ls-files','-s','--',literal(file.path)])).split('\n'),...(await git(['ls-tree','HEAD','--',literal(file.path)])).split('\n')];
  if(entries.some(line=>line.startsWith('160000')))throw new HarnessError('UNSUPPORTED_PATH','Submodule entries cannot be discarded one file at a time.');
  const target=join(worktree,...file.path.split('/'));
  // Only live working-copy bytes need a checkpoint; absent paths (a deleted
  // file, the renamed-away original) are restored from HEAD and a checkpoint
  // would only record them as skipped.
  const backup:string[]=[];
  for(const name of file.oldPath?[file.path,file.oldPath]:[file.path])if(await lstat(join(worktree,...name.split('/'))).then(info=>info.isFile()&&!info.isSymbolicLink(),()=>false))backup.push(name);
  // A deleted file whose index still holds staged edits would lose them to a
  // HEAD restore with no possible backup; a clean unstaged deletion is fine.
  if(!backup.includes(file.path)&&file.index!==' '&&file.index!=='?'&&file.index!=='D')throw new HarnessError('UNSUPPORTED_PATH','The staged edits in this file cannot be backed up. Commit or unstage them before discarding.');
  if(this.options.beforeDiscard&&backup.length)await this.options.beforeDiscard({projectId,threadId,paths:backup,worktree,operationId:operationId??'discard'});
  const trash=this.options.trash??moveToRecycleBin;
  // The bin helper is an outside process: a leaf pin would deny its delete,
  // so instead every ancestor directory is pinned. A directory guard denies
  // delete opens on the directory itself, which stops a junction swap from
  // retargeting the move outside the worktree, while deleting the unpinned
  // leaf file still works.
  const ancestors:string[]=[];
  for(let dir=dirname(target);dir!==worktree&&inside(worktree,dir);dir=dirname(dir))ancestors.push(dir);
  const moveToBin=async()=>{if(ancestors.length)await withPathGuard(ancestors.map(path=>({path,leaf:false})),signal,async()=>trash(target,signal));else await trash(target,signal);};
  if(file.untracked)await moveToBin();
  else{
   if(file.oldPath)await git(['restore','--source=HEAD','--staged','--worktree','--',literal(file.oldPath)]);
   if(file.index==='A'||file.oldPath){
    await git(['rm','--cached','--quiet','--',literal(file.path)]);
    if(await lstat(target).then(()=>true,()=>false))await moveToBin();
   }
   else await git(['restore','--source=HEAD','--staged','--worktree','--',literal(file.path)]);
  }
 }
 async context(projectId:string,threadId?:string):Promise<ProjectContext>{
  const admitted=await this.binding(projectId,threadId),project=admitted.project,captured=threadId?storedWorkspaceCustodyThread(this.store,threadId):undefined,threadRevision=captured?threadNavigationRevision(captured):undefined;
  const allLineage=scanWorkspaceCustodyThreads(this.store).map(item=>item.thread).filter(item=>item.projectId===project.id).map(item=>({id:item.id,title:item.title,status:item.status,parentThreadId:item.parentThreadId,kind:item.kind})),allScripts=scanWorkspaceProjectScripts(this.store).map(item=>({key:item.id,script:item.script})).filter(item=>item.script.projectId===project.id).map(item=>{if(item.script.id===undefined||item.script.name===undefined)invalidWorkspaceCustody();return{id:item.script.id,name:item.script.name,command:item.script.command};}),lineage=allLineage.slice(0,1000),scripts=allScripts.slice(0,500),lineageTruncated=allLineage.length-lineage.length,scriptsTruncated=allScripts.length-scripts.length;
  let status:GitStatus|undefined,error:string|undefined;try{status=await this.gitStatus(projectId,threadId);}catch(reason){error=reason instanceof Error?reason.message:'Project status is unavailable.';}
  let undo:ProjectContext['undo'];if(status?.gitWrite){try{undo=await this.exclusive(projectId,()=>this.withGitOperation(projectId,threadId,false,async(metadata,path,signal,managed)=>this.undoEligibility(args=>nativeGit(this.gitExecutable(),metadata,path,args,signal),managed,this.workspaceBusy(admitted))));}catch{undo={eligible:false,reason:'Refresh project details to check the last commit.'};}}
  const current=await this.binding(projectId,threadId),latest=threadId?storedWorkspaceCustodyThread(this.store,threadId):undefined;
  if(current.path!==admitted.path||current.workspace?.id!==admitted.workspace?.id||threadId&&(!captured||!latest||threadNavigationRevision(latest)!==threadRevision))throw new HarnessError('REVISION_CHANGED','Conversation metadata changed. Retry the current thread.');
  return{project,...(threadId?{threadId,threadRevision}:{}),...(admitted.workspace?{workingCopy:{id:admitted.workspace.id,path:admitted.path}}:{}),machineName:hostname(),editor:{available:true,label:'Default editor'},branch:status?.branch??null,head:status?.head??null,...(status?{revision:status.revision}:{}),changes:{added:status?status.files.reduce((sum,file)=>sum+(file.added??0),0):null,removed:status?status.files.reduce((sum,file)=>sum+(file.removed??0),0):null,files:status?.files.length??null},lineage,scripts,...(lineageTruncated?{lineageTruncated}:{}),...(scriptsTruncated?{scriptsTruncated}:{}),...(undo?{undo}:{}) ,capabilities:{git:!!status,gitWrite:status?.gitWrite??false,untrackedIncluded:status?.untrackedIncluded??false,terminal:!!project.rootPath,pullRequests:!!status?.gitWrite},...(error?{error}:{})};
 }
 async files(projectId:string,threadId:string|undefined,relativePath='',terminalLaunch=false){
  const admitted=await this.binding(projectId,threadId),path=admitted.path,root=resolve(path),target=relativePath?resolve(root,pathName.parse(relativePath)):root;
  if(!target.startsWith(root))throw new HarnessError('CAPABILITY_DENIED','Files stay inside the selected worktree.');
  if(target!==root&&!target.startsWith(root+sep))throw new HarnessError('CAPABILITY_DENIED','Files stay inside the selected worktree.');
  const resolved=await realpath(target);if(!inside(path,resolved)||gitSegment(relative(path,resolved))||gitSegment(relativePath))throw new HarnessError('CAPABILITY_DENIED','Files stay inside the selected worktree.');
  const bindingId=this.filesBindingId(admitted);
  return withPathGuard([{path:target,leaf:false}],new AbortController().signal,async()=>{if(!target.startsWith(root))throw new HarnessError('CAPABILITY_DENIED','Files stay inside the selected worktree.');if(target!==root&&!target.startsWith(root+sep))throw new HarnessError('CAPABILITY_DENIED','Files stay inside the selected worktree.');const{readdir}=await import('node:fs/promises'),entries:{name:string;path:string;kind:string;terminalDirectoryProof?:string}[]=[];for(const item of(await readdir(target,{withFileTypes:true})).slice(0,500)){if(item.name.toLowerCase()==='.git'||item.name==='.harness-directory-guard'||item.isSymbolicLink())continue;entries.push({name:item.name,path:relativePath?relativePath+'/'+item.name:item.name,kind:item.isDirectory()?'directory':'file'});}
   const result:{path:string;bindingId:string;entries:typeof entries;terminalDirectoryProof?:string}={path:relativePath,bindingId,entries};
   if(terminalLaunch){
    const proofs=terminalDirectoryProofs(),mint=async(targetPath:string,entryPath:string)=>{
     const candidate=resolve(targetPath);if(!candidate.startsWith(root))return undefined;
     if(candidate!==root&&!candidate.startsWith(root+sep))return undefined;
     const info=await lstat(candidate,{bigint:true});if(info.isSymbolicLink()||!info.isDirectory())return undefined;
     return proofs.mint({projectId,threadId,bindingStamp:bindingId,path:entryPath,dev:String(info.dev),ino:String(info.ino)});
    };
    // Bounded parallel stats under the same guard; raced or unavailable
    // children simply carry no proof rather than failing the listing.
    const queue=entries.filter(entry=>entry.kind==='directory');let index=0;
    await Promise.all(Array.from({length:8},async()=>{while(index<queue.length){const entry=queue[index++]!;try{entry.terminalDirectoryProof=await mint(join(target,entry.name),entry.path);}catch{entry.terminalDirectoryProof=undefined;}}}));
    try{result.terminalDirectoryProof=await mint(target,relativePath);}catch{result.terminalDirectoryProof=undefined;}
   }
   return result;});
 }
 /** Opaque digest of the admitted checkout binding: managed worktree identity or the enrolled root identity. Excludes HEAD, content and browsed directory so ordinary edits and browsing do not change it. */
 private filesBindingId(admitted:{project:ProjectSummary;workspace?:WorkspaceBinding}):string{
  const root=storedWorkspaceProjectRoot(this.store,admitted.project.id);
  return hash('gen-files-binding:v1 '+JSON.stringify(admitted.workspace?['managed',admitted.project.id,admitted.workspace.id,admitted.workspace.identity.dev,admitted.workspace.identity.ino]:['legacy',admitted.project.id,root?.identity.dev??'',root?.identity.ino??'']));
 }
 /** Proof binding stamp for terminal directory launches: the same opaque
  * checkout identity as the files binding, so a listing proof pins the exact
  * admitted worktree. */
 terminalDirectoryStamp(_projectId:string,binding:{project:ProjectSummary;workspace?:WorkspaceBinding}):string{
  return this.filesBindingId(binding);
 }
 async file(projectId:string,threadId:string|undefined,relativePath:string){const admitted=await this.binding(projectId,threadId),path=admitted.path,target=join(path,pathName.parse(relativePath)),resolved=await realpath(target);if(!inside(path,resolved)||gitSegment(relative(path,resolved))||gitSegment(relativePath))throw new HarnessError('CAPABILITY_DENIED','Choose a source file inside this worktree.');const bindingId=this.filesBindingId(admitted);return withPathGuard([{path:target,leaf:true,readOnly:true}],new AbortController().signal,async manifest=>{const entry=manifest.find(item=>item.path===target),data=await readBoundFile(target,1024*1024,entry?{dev:entry.dev,ino:entry.ino,size:entry.size}:undefined),binary=data.includes(0),result:{text:string|null;binary:boolean;sha256:string;bindingId:string;edit?:ManualEditFileStateV1;lineAttribution:LineAttributionPreview}={text:binary?null:data.toString('utf8'),binary,sha256:hash(data),bindingId,lineAttribution:this.attributionPreview(projectId,threadId,relative(path,resolved),entry,data)};if(capabilityEnabled('workspace.manualEditV1'))result.edit=manualEditState(relativePath,data,binary);return result;});}
 /** Preview metadata: text shape only. The proof binds the guarded read's identity and bytes. */
 private attributionPreview(projectId:string,threadId:string|undefined,relativePath:string,entry:{dev:string;ino:string;size:number}|undefined,data:Buffer):LineAttributionPreview{
  const lines=lineAttributionLines(data);if(lines.kind==='ineligible')return{kind:'unavailable',reason:lines.reason};
  if(!entry)return{kind:'unavailable',reason:'unavailable'};
  const canonical=relativePath.split(sep).join('/'),root=storedWorkspaceProjectRoot(this.store,projectId),workspace=threadId?storedWorkspaceCustodyThread(this.store,threadId)?.workspaceId:undefined,binding=workspace?storedWorkspaceBinding(this.store,workspace):undefined;
  const identity=binding?.identity??root?.identity;if(!identity)return{kind:'unavailable',reason:'unavailable'};
  const previewProof=mintLineAttributionProof(this.attributionSecret,{projectId,threadId:threadId??null,workspaceId:binding?.id??null,rootDev:identity.dev,rootIno:identity.ino,fileDev:entry.dev,fileIno:entry.ino,fileSize:entry.size,path:canonical,previewSha256:hash(data)});
  return{kind:'eligible',previewProof,lineCount:lines.lineCount};
 }
 private async guardedSourceRead(target:string,signal:AbortSignal){
  return withPathGuard([{path:target,leaf:true,readOnly:true}],signal,async manifest=>{
   const entry=manifest.find(item=>item.path===target);if(!entry)throw new HarnessError('CAPABILITY_DENIED','The source file is unavailable.');
   return{entry,data:await readBoundFile(target,1024*1024,{dev:entry.dev,ino:entry.ino,size:entry.size})};
  });
 }
 /** Stop waiting at the deadline, but retain admission until queued or running work has cleaned up. */
 async fileLineAttribution(projectId:string,input:LineAttributionRequest,requestSignal?:AbortSignal):Promise<LineAttributionResult>{
  const cancelled=()=>new HarnessError('CANCELLED','Line attribution was cancelled.');
  if(requestSignal?.aborted)throw cancelled();
  if(this.attributionBusy.has(projectId))return{kind:'unavailable',reason:'busy'};
  this.attributionBusy.add(projectId);
  const budget=new AbortController();
  const interrupted=new Promise<never>((_,reject)=>{
   budget.signal.addEventListener('abort',()=>reject(budget.signal.reason),{once:true});
  });
  const deadline=performance.now()+LINE_ATTRIBUTION_LIMITS.requestMs;
  let expired=false;
  const cancel=()=>{
   if(budget.signal.aborted)return;
   const error=cancelled();
   budget.abort(error);
  };
  const expire=()=>{expired=true;cancel();};
  const assertCurrent=()=>{
   if(!budget.signal.aborted&&performance.now()>=deadline)expire();
   budget.signal.throwIfAborted();
  };
  const timer=setTimeout(expire,LINE_ATTRIBUTION_LIMITS.requestMs);
  timer.unref();
  requestSignal?.addEventListener('abort',cancel,{once:true});
  const work=this.readLineAttribution(projectId,input,budget.signal,assertCurrent)
   .finally(()=>this.attributionBusy.delete(projectId));
  try{return await Promise.race([work,interrupted]);}
  catch(error){if(expired)return{kind:'unavailable',reason:'timeout'};throw error;}
  finally{clearTimeout(timer);requestSignal?.removeEventListener('abort',cancel);}
 }
 private async readLineAttribution(projectId:string,input:LineAttributionRequest,signal:AbortSignal,assertCurrent:()=>void):Promise<LineAttributionResult>{
   const runExclusive=<T>(run:()=>Promise<T>)=>{
    assertCurrent();
    return this.exclusive(projectId,()=>{assertCurrent();return run();});
   };
   assertCurrent();
   const bound=await this.binding(projectId,input.threadId);
   assertCurrent();
   const worktree=resolve(bound.path),target=resolve(worktree,pathName.parse(input.path));
   const prefix=worktree.endsWith(sep)?worktree:worktree+sep;
   if(target===worktree||!target.startsWith(prefix)||gitSegment(input.path))throw new HarnessError('CAPABILITY_DENIED','Choose a source file inside this worktree.');
   const resolved=await realpath(target);
   if(!inside(bound.path,resolved)||gitSegment(relative(bound.path,resolved)))throw new HarnessError('CAPABILITY_DENIED','Choose a source file inside this worktree.');
   assertCurrent();
   const canonical=relative(bound.path,resolved).split(sep).join('/'),source=await this.guardedSourceRead(target,signal),sourceSha=hash(source.data);
   assertCurrent();
   if(sourceSha!==input.previewSha256)return{kind:'unavailable',reason:'stale'};
   const root=storedWorkspaceProjectRoot(this.store,projectId),rootIdentity=bound.workspace?.identity??root?.identity;
   if(!rootIdentity)throw new HarnessError('CAPABILITY_DENIED','Project identity is unavailable.');
   const tuple:LineAttributionProofInput={projectId,threadId:input.threadId??null,workspaceId:bound.workspace?.id??null,rootDev:rootIdentity.dev,rootIno:rootIdentity.ino,fileDev:source.entry.dev,fileIno:source.entry.ino,fileSize:source.data.length,path:canonical,previewSha256:sourceSha};
   if(!verifyLineAttributionProof(this.attributionSecret,input.previewProof,tuple))return{kind:'unavailable',reason:'stale'};
   // A plain-folder source can still be shallow; the copied view would not carry it.
   if(!bound.workspace){
    const shallow=await withPathGuard([{path:join(bound.path,'.git'),leaf:false}],signal,async()=>{try{await lstat(join(bound.path,'.git','shallow'));return true;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}});
    if(shallow)return{kind:'unavailable',reason:'history_unavailable'};
   }
   let outcome:{value:LineAttributionResult;pin:string;managed:boolean};
   try{
    outcome=await runExclusive(()=>this.withGitOperation(projectId,input.threadId,false,(metadata,path,sig,managed)=>this.attributeInGit(metadata,path,sig,managed,input,source.data,canonical),signal));
   }catch(error){
    if(error instanceof HarnessError){
     if(error.code==='CANCELLED')throw error;
     const details=(error.details as {timedOut?:boolean}|undefined);if(error.code==='GIT_ERROR'&&details?.timedOut)return{kind:'unavailable',reason:'timeout'};
     if(error.code==='RESOURCE_LIMIT')return{kind:'unavailable',reason:'preview_limit'};
     if(error.code==='GIT_ERROR')return{kind:'unavailable',reason:'unavailable'};
    }
    throw error;
   }
   assertCurrent();
   if(outcome.value.kind!=='attributed')return outcome.value;
   // Post-read fence: binding, guarded source identity/bytes, proof and pinned HEAD
   // must all still match before the result is accepted.
   const fence=await this.binding(projectId,input.threadId);
   assertCurrent();
   if(fence.path!==bound.path||fence.workspace?.id!==bound.workspace?.id)return{kind:'unavailable',reason:'stale'};
   const re=await this.guardedSourceRead(target,signal);
   if(re.entry.dev!==source.entry.dev||re.entry.ino!==source.entry.ino||re.entry.size!==source.entry.size||!re.data.equals(source.data))return{kind:'unavailable',reason:'stale'};
   if(!verifyLineAttributionProof(this.attributionSecret,input.previewProof,tuple))return{kind:'unavailable',reason:'stale'};
   if(!outcome.managed){
    const head=await runExclusive(()=>this.withGitOperation(projectId,input.threadId,false,async(metadata,path,sig)=>(await nativeGit(this.gitExecutable(),metadata,path,['rev-parse','HEAD'],sig)).trim(),signal));
    if(head!==outcome.pin)return{kind:'unavailable',reason:'stale'};
   }
   assertCurrent();
   return outcome.value;
 }
 private async attributeInGit(metadata:string,path:string,signal:AbortSignal,managed:boolean,input:LineAttributionRequest,sourceBytes:Buffer,canonical:string):Promise<{value:LineAttributionResult;pin:string;managed:boolean}>{
  const git=(args:string[])=>nativeGit(this.gitExecutable(),metadata,path,args,signal);
  const pin=(await git(['rev-parse','--verify','HEAD^{commit}'])).trim();
  if(!/^[0-9a-f]{40}$/.test(pin))return{value:{kind:'unavailable',reason:'history_unavailable'},pin,managed};
  if(managed&&(await git(['rev-parse','--is-shallow-repository'])).trim()==='true')return{value:{kind:'unavailable',reason:'history_unavailable'},pin,managed};
  const entry=parseLsTreeEntry(await git(['--literal-pathspecs','ls-tree','-z','--full-tree',pin,'--',canonical]),canonical);
  if(!entry)return{value:{kind:'unavailable',reason:'untracked'},pin,managed};
  const size=Number((await git(['cat-file','-s',entry.oid])).trim());
  if(!Number.isSafeInteger(size))return{value:{kind:'unavailable',reason:'unavailable'},pin,managed};
  if(size===0)return{value:{kind:'unavailable',reason:'empty'},pin,managed};
  if(size>LINE_ATTRIBUTION_LIMITS.previewBytes)return{value:{kind:'unavailable',reason:'preview_limit'},pin,managed};
  let blob:Buffer;try{blob=await nativeGitBytes(this.gitExecutable(),metadata,path,['cat-file','blob',entry.oid],signal,{},LINE_ATTRIBUTION_LIMITS.previewBytes+1);}catch(error){if(error instanceof HarnessError&&error.code==='RESOURCE_LIMIT')return{value:{kind:'unavailable',reason:'preview_limit'},pin,managed};throw error;}
  if(!blob.equals(sourceBytes))return{value:{kind:'unavailable',reason:'changed'},pin,managed};
  const lines=lineAttributionLines(blob);
  if(lines.kind==='ineligible')return{value:{kind:'unavailable',reason:lines.reason},pin,managed};
  if(input.line>lines.lineCount)return{value:{kind:'unavailable',reason:'line_unavailable'},pin,managed};
  // Protocols are hard-disabled for this read; blame stays local and read-only.
  const porcelain=await nativeGit(this.gitExecutable(),metadata,path,['--literal-pathspecs','blame','--root','--line-porcelain','--encoding=UTF-8','--no-textconv','--ignore-revs-file','','-L',`${input.line},${input.line}`,pin,'--',canonical],signal,{GIT_PROTOCOL_FROM_USER:'0'},undefined,LINE_ATTRIBUTION_LIMITS.porcelainBytes);
  const parsed=parseLinePorcelain(porcelain,input.line);
  if(!parsed)return{value:{kind:'unavailable',reason:'line_unavailable'},pin,managed};
  const authorDateUtc=lineAttributionIsoUtc(parsed.authorTime);
  if(!authorDateUtc)return{value:{kind:'unavailable',reason:'unavailable'},pin,managed};
  if(managed&&(await git(['rev-parse','HEAD'])).trim()!==pin)return{value:{kind:'unavailable',reason:'stale'},pin,managed};
  return{value:{kind:'attributed',sha:parsed.sha,author:sanitizeCommitText(parsed.author,LINE_ATTRIBUTION_LIMITS.authorCodePoints,'Unknown author'),authorDateUtc,subject:sanitizeCommitText(parsed.subject,LINE_ATTRIBUTION_LIMITS.subjectCodePoints,'No commit subject')},pin,managed};
 }
 // Manual edit save (issue #1344): SHA-256 precondition + guarded atomic replace.
 // Mirrors the file.replace write sequence in packages/capabilities/index.ts.
 async saveFile(projectId:string,threadId:string|undefined,relativePath:string,text:string,expectedSha256:string,preWrite?:(preimage:Buffer,identity:Identity)=>Promise<void>){
  const{path}=await this.binding(projectId,threadId),root=resolve(path),target=resolve(root,pathName.parse(relativePath)),targetOffset=relative(root,target);
  if(targetOffset==='..'||targetOffset.startsWith('..'+sep)||isAbsolute(targetOffset))throw new HarnessError('CAPABILITY_DENIED','Choose a source file inside this worktree.');
  const resolved=await realpath(target),offset=relative(root,resolved);
  if(offset==='..'||offset.startsWith('..'+sep)||isAbsolute(offset)||gitSegment(offset)||gitSegment(relativePath)||protectedPath(relativePath))throw new HarnessError('CAPABILITY_DENIED','Choose a source file inside this worktree.');
  const data=Buffer.from(text,'utf8');
  if(data.length>1024*1024)throw new HarnessError('RESOURCE_LIMIT','Manual edits are capped at 1 MiB.');
  if(data.includes(0))throw new HarnessError('CAPABILITY_DENIED','Text cannot contain NUL characters.');
  const signal=new AbortController().signal;
  // Guard the parent for child writes; pinning the destination leaf blocks atomic rename.
  return withPathGuard([{path:dirname(target),leaf:false,allowChildWrites:true}],signal,async()=>{
   const current=await readBoundFile(target,1024*1024),diskSha=hash(current);
   if(diskSha!==expectedSha256)throw new HarnessError('PRECONDITION_FAILED','File changed on disk.',{sha256:diskSha});
   const info=await lstat(target,{bigint:true});if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1n)throw new HarnessError('CAPABILITY_DENIED','Manual edits require an ordinary file.');
   const temp=join(dirname(target),'.'+basename(target)+'.gen-'+randomUUID().replaceAll('-','').slice(0,8)+'.tmp'),handle=await open(temp,'wx',Number(info.mode)&0o777),tempId=await handle.stat({bigint:true});
   let moved=false;
   try{
    await handle.writeFile(data);await handle.sync();await handle.close();
    await preWrite?.(current,{dev:String(info.dev),ino:String(info.ino)});
    await replaceOwnedFile(temp,target,tempId,hash(data),signal,expectedSha256);moved=true;
   }finally{await handle.close().catch(()=>{});if(!moved)await removeOwnedFile(temp,tempId,new AbortController().signal).catch(()=>{});}
   return{sha256:hash(data),bytes:data.length};
  });
 }
 async fileImage(projectId:string,threadId:string|undefined,relativePath:string){
  const type=IMAGE_TYPES[extname(relativePath).toLowerCase()];if(!type)throw new HarnessError('INVALID_INPUT','This file type has no image preview.');
  const{path}=await this.binding(projectId,threadId),root=resolve(path),target=resolve(root,pathName.parse(relativePath)),targetOffset=relative(root,target);
  if(targetOffset==='..'||targetOffset.startsWith('..'+sep)||isAbsolute(targetOffset))throw new HarnessError('CAPABILITY_DENIED','Choose a source file inside this worktree.');
  const resolved=await realpath(target),resolvedOffset=relative(root,resolved);if(!inside(path,resolved)||resolvedOffset==='..'||resolvedOffset.startsWith('..'+sep)||isAbsolute(resolvedOffset)||gitSegment(resolvedOffset)||gitSegment(relativePath))throw new HarnessError('CAPABILITY_DENIED','Choose a source file inside this worktree.');
  return withPathGuard([{path:target,leaf:true,readOnly:true}],new AbortController().signal,async()=>{const data=await readBoundFile(target,10*1024*1024);if(!type.signature(data))throw new HarnessError('UNSUPPORTED','This file is not a valid '+type.label+' image.');const ext=extname(relativePath).toLowerCase(),dimensions=sniffImageDimensions(ext,data);if(!dimensions&&ext!=='.svg')throw new HarnessError('UNSUPPORTED','The dimensions of this image could not be verified for safe decoding.');if(dimensions&&(dimensions.width>16384||dimensions.height>16384||dimensions.width*dimensions.height>64000000))throw new HarnessError('RESOURCE_LIMIT','This image is too large to decode safely.');if(dimensions&&dimensions.animated&&ext==='.png')throw new HarnessError('UNSUPPORTED','Animated PNG images are not previewed.');return{bytes:data,mime:type.mime,sha256:hash(data)};});
 }
 /** Desktop reveal/open resolves a real file or directory under the selected working copy. */
 async desktopPath(projectId:string,threadId:string|undefined,relativePath:string):Promise<{path:string;kind:'file'|'directory';openable:boolean}>{
  const{path}=await this.binding(projectId,threadId);
  let input:string;try{input=pathName.parse(relativePath);}catch{throw new HarnessError('CAPABILITY_DENIED','Choose a file or folder inside this project.');}
  if(gitSegment(input)||input.split(/[\\/]/).includes('.harness-directory-guard'))throw new HarnessError('CAPABILITY_DENIED','Choose a file or folder inside this project.');
  const target=join(path,input),resolved=await realpath(target).catch((error:NodeJS.ErrnoException)=>{if(error?.code==='ENOENT')throw new HarnessError('NOT_FOUND','This file is no longer in the project. Refresh Files.');throw error;});
  if(!inside(path,resolved)||gitSegment(relative(path,resolved)))throw new HarnessError('CAPABILITY_DENIED','Choose a file or folder inside this project.');
  return withPathGuard([{path:target,leaf:true,readOnly:true}],new AbortController().signal,async()=>{
   const info=await stat(resolved);
   return{path:resolved,kind:info.isDirectory()?'directory':'file',openable:info.isDirectory()||!desktopOpenBlocked(basename(resolved))};
  });
 }
 async githubFileLink(projectId:string,threadId:string|undefined,relativePath:string,sha256:string):Promise<GitHubFileLink>{
  const bound=await this.binding(projectId,threadId),root=resolve(bound.path),unvalidated=resolve(root,pathName.parse(relativePath)),targetOffset=relative(root,unvalidated);
  if(targetOffset==='..'||targetOffset.startsWith('..'+sep)||isAbsolute(targetOffset))throw new HarnessError('CAPABILITY_DENIED','Choose a source file inside this worktree.');
  // targetOffset is validated above as a non-escaping root-relative path; re-derive the
  // operative path from it so every filesystem sink below uses only validated components.
  const target=join(root,targetOffset);
  let resolved:string|null=null;
  try{resolved=await realpath(target);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  if(resolved!==null&&(!inside(bound.path,resolved)||gitSegment(relative(bound.path,resolved))||gitSegment(relativePath)))throw new HarnessError('CAPABILITY_DENIED','Choose a source file inside this worktree.');
  let origin:string|undefined;try{origin=await this.gitReviewOrigin(projectId,threadId);}catch(error){
   const code=error instanceof HarnessError?error.code:undefined;
   if(code==='GITHUB_REMOTE_REQUIRED')return{state:'unavailable',reason:(error as HarnessError).details&&(error as HarnessError).details!==null&&(error as {details?:{foreignOrigin?:boolean}}).details?.foreignOrigin?'origin-not-github':'no-origin'};
   if(code==='GIT_ERROR')return{state:'unavailable',reason:'no-origin'};
   if(code==='CAPABILITY_DENIED'||code==='NOT_FOUND'||code==='PROJECT_NOT_CONNECTED'||code==='CANCELLED')throw error;
   return{state:'unavailable',reason:'check-failed'};
  }
  const parsed=origin?parseGitHubOrigin(origin):undefined;
  if(!parsed)return{state:'unavailable',reason:'origin-not-github'};
  return this.exclusive(projectId,()=>this.withGitOperation(projectId,threadId,false,async(metadata,worktree,signal)=>{
   const git=(args:string[])=>nativeGit(this.gitExecutable(),metadata,worktree,args,signal);
   try{
    let head:string;try{head=(await git(['rev-parse','--verify','--quiet','HEAD^{commit}'])).trim();}catch{return{state:'unavailable',reason:'unborn-head'};}
    let symbolic:string;try{symbolic=(await git(['rev-parse','--symbolic-full-name','HEAD'])).trim();}catch{return{state:'unavailable',reason:'unborn-head'};}
    if(symbolic==='HEAD')return{state:'unavailable',reason:'detached-head'} as GitHubFileLink;
    const branch=symbolic.startsWith('refs/heads/')?symbolic.slice('refs/heads/'.length):symbolic;
    const listing=await git(['config','--list','--null']),config:{remote?:string;merge?:string}={};
    for(const entry of listing.split('\0')){const line=entry.split('\n'),name=line[0]??'',value=line.slice(1).join('\n');
     if(name==='branch.'+branch+'.remote')config.remote=value;else if(name==='branch.'+branch+'.merge')config.merge=value;}
    const resolution=upstreamRef(branch,config);
    if('reason' in resolution)return{state:'unavailable',reason:resolution.reason,detail:{branch}};
    let upstreamOid:string|undefined;
    for(const row of (await git(['for-each-ref','--format=%(refname)%00%(objectname)','refs/remotes/origin/'])).split('\n')){
     const[refname,oid]=row.split('\0');if(refname===resolution.ref&&oid)upstreamOid=oid;}
    if(!upstreamOid)return{state:'unavailable',reason:'no-upstream',detail:{branch}};
    const ahead=(await git(['rev-list','--max-count=1',upstreamOid+'..'+head])).trim();
    if(ahead)return{state:'unavailable',reason:'not-on-upstream',detail:{branch,commit:head.slice(0,7),upstream:resolution.refname}};
    const tree=await git(['--literal-pathspecs','ls-tree','-z','--full-tree',head,'--',relativePath]);
    let entryOid:string|undefined,entryMode:string|undefined;
    for(const row of tree.split('\0')){const meta=row.split('\t');if(meta.length===2&&meta[1]===relativePath){const parts=meta[0]!.split(' ');entryMode=parts[0];entryOid=parts[2];}}
    if(!entryOid||resolved===null)return{state:'unavailable',reason:'untracked'};
    if(entryMode==='120000'||entryMode==='160000')return{state:'unavailable',reason:'not-regular-file'};
    const bytes=await withPathGuard([{path:target,leaf:true,readOnly:true}],signal,()=>readBoundFile(target,1024*1024));
    if(hash(bytes)!==sha256.toLowerCase())return{state:'unavailable',reason:'preview-stale'};
    if(bytes.includes(0))return{state:'unavailable',reason:'binary'};
    if(!Buffer.from(bytes.toString('utf8'),'utf8').equals(bytes))return{state:'unavailable',reason:'not-utf8'};
    if(gitBlobId(bytes)!==entryOid)return{state:'unavailable',reason:'changed'};
    const headNow=(await git(['rev-parse','--verify','--quiet','HEAD^{commit}'])).trim();
    let upstreamNow:string|undefined;
    for(const row of (await git(['for-each-ref','--format=%(refname)%00%(objectname)','refs/remotes/origin/'])).split('\n')){
     const[refname,oid]=row.split('\0');if(refname===resolution.ref&&oid)upstreamNow=oid;}
    if(headNow!==head||upstreamNow!==upstreamOid)return{state:'unavailable',reason:'changed-during-check'};
    return{state:'ready',url:githubBlobUrl(parsed.owner,parsed.repo,head,relativePath),commit:head,repository:parsed.owner+'/'+parsed.repo,upstream:resolution.refname,path:relativePath};
   }catch(error){
    if(error instanceof HarnessError&&['CAPABILITY_DENIED','NOT_FOUND','PROJECT_NOT_CONNECTED','CANCELLED','UNSUPPORTED_PATH','RESOURCE_LIMIT'].includes(error.code))throw error;
    return{state:'unavailable',reason:'check-failed'};
   }
  }));
 }
 async dispose(){await Promise.allSettled([...this.queues.values()]);}
}
