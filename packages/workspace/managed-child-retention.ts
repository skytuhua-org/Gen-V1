import {lstat,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {HarnessError} from '../contracts/index.ts';
import {managedChildWorkspaceBindingV1Schema,type ManagedChildWorkspaceBindingV1} from '../contracts/managed-child-workspace.ts';
import {inside} from '../core/security.ts';
import type {Store} from '../storage/store.ts';
import {nativeGit,privateFamilyForBinding,withPrivateGitFamily} from './git-storage.ts';
import {storedWorkspaceBinding} from './workspace-custody-state.ts';
import type {WorkspaceBinding} from './tools.ts';

export interface ManagedChildRetentionDependencies {
 validateRepository:(path:string,workspace:WorkspaceBinding)=>Promise<unknown>;
 gitExecutable:()=>string;
}

/** Durable managed-child retention/review/release custody. The host owns the
 * allocation record and exact revision fences; Git access still goes through
 * the private-family attestation and repository validation supplied by
 * ProjectTools. */
export class ManagedChildRetentionHost{
 constructor(private readonly store:Store,private readonly dependencies:ManagedChildRetentionDependencies){}
 allocation(workId:string){
  const allocation=this.store.all<ManagedChildWorkspaceBindingV1>('managedChildWorkspace').find(item=>item.workId===workId);
  if(!allocation)throw new HarnessError('NOT_FOUND','Managed child worktree allocation is unavailable.');
  return managedChildWorkspaceBindingV1Schema.parse(allocation);
 }
 private async withGit<T>(allocation:ManagedChildWorkspaceBindingV1,action:(git:(args:string[],worktree?:string)=>Promise<string>,path:string,commonDirectory:string)=>Promise<T>){
  const binding=storedWorkspaceBinding(this.store,allocation.workspaceId);
  if(!binding||binding.threadId!==allocation.childThreadId||binding.projectId!==allocation.projectId||binding.path!==allocation.path)throw new HarnessError('CAPABILITY_DENIED','The managed child worktree binding is unavailable.');
  await this.dependencies.validateRepository(binding.path,binding);
  const attestation=privateFamilyForBinding(this.store,binding);
  if(!attestation)throw new HarnessError('CAPABILITY_DENIED','The managed child Git family is unavailable.');
  return withPrivateGitFamily(attestation,new AbortController().signal,(metadata,path,signal)=>action((args,worktree=path)=>nativeGit(this.dependencies.gitExecutable(),metadata,worktree,args,signal),path,binding.commonDirectory));
 }
 private async refreshRetention(allocation:ManagedChildWorkspaceBindingV1){
  const work=this.store.get<{state:string}>('agentWork',allocation.workId);
  const terminal=work?['CANCELLED','INTERRUPTED','FAILED','COMPLETED_REPORTED','VERIFIED'].includes(work.state):false;
  const result=await this.withGit(allocation,async(git)=>{
   const raw=await git(['status','--porcelain=v1','-z','--untracked-files=all']);
   const entries=raw.split('\0').filter(Boolean);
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
 async open(workId:string){
  const allocation=this.allocation(workId);
  const binding=storedWorkspaceBinding(this.store,allocation.workspaceId);
  if(!binding)throw new HarnessError('CAPABILITY_DENIED','The managed child worktree binding is unavailable.');
  await this.dependencies.validateRepository(binding.path,binding);
  return{allocation,repositoryId:allocation.projectId,branch:allocation.branch,worktreeId:allocation.workspaceId,path:allocation.path,ownerThreadId:allocation.childThreadId};
 }
 /** Review the exact retained child checkout and refresh its durable retention
  * state from real Git status; untracked files count as dirty. */
 async review(workId:string){
  return this.refreshRetention(this.allocation(workId));
 }
 /** Release one retained child only after the caller has confirmed child
  * teardown. The exact confirmation and allocation revision are required so a
  * stale UI cannot delete a newly changed retention record. */
 async release(input:{workId:string;confirm:string;expectedRevision:number}){
  if(input.confirm!=='DELETE')throw new HarnessError('APPROVAL_REQUIRED','Type explicit DELETE confirmation before releasing the retained child worktree.');
  let allocation=this.allocation(input.workId);
  if(allocation.revision!==input.expectedRevision)throw new HarnessError('STALE_REVISION','The retained child worktree changed; review it again.');
  const work=this.store.get<{state:string}>('agentWork',allocation.workId);
  if(!work||!['CANCELLED','INTERRUPTED','FAILED','COMPLETED_REPORTED','VERIFIED'].includes(work.state))throw new HarnessError('APPROVAL_REQUIRED','The managed child is not terminal; stop it before deletion.');
  allocation=(await this.refreshRetention(allocation)).allocation;
  if(allocation.revision!==input.expectedRevision)throw new HarnessError('STALE_REVISION','Review the refreshed dirty state before deletion.');
  if(allocation.state!=='RETAINED_DIRTY'&&allocation.state!=='TEARDOWN_CONFIRMED')throw new HarnessError('APPROVAL_REQUIRED','The managed child teardown is not durably confirmed.');
  const binding=storedWorkspaceBinding(this.store,allocation.workspaceId);
  if(!binding)throw new HarnessError('CAPABILITY_DENIED','The managed child worktree binding is unavailable.');
  await this.withGit(allocation,async()=>{});
  if(!inside(join(this.store.dataDir,'worktrees'),allocation.path))throw new HarnessError('CAPABILITY_DENIED','Managed child deletion stays inside the managed worktree root.');
  await rm(allocation.path,{recursive:true,force:true,maxRetries:5});
  const signal=new AbortController().signal;
  await nativeGit(this.dependencies.gitExecutable(),binding.commonDirectory,undefined,['worktree','prune'],signal);
  await nativeGit(this.dependencies.gitExecutable(),binding.commonDirectory,undefined,['branch','-D',allocation.branch],signal);
  await lstat(allocation.path).then(()=>{throw new HarnessError('VERIFICATION_FAILED','The retained child worktree still exists after removal.');},error=>{if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;});
  const released={...allocation,state:'RELEASED' as const,updatedAt:new Date().toISOString(),revision:allocation.revision+1};
  this.store.internal('workspace.managed-child.released',allocation.parentThreadId,()=>this.store.put('managedChildWorkspace',allocation.allocationId,allocation.parentThreadId,released));
  return{allocation:released,released:true};
 }
}
