import {randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {HarnessError,type Operation} from '../contracts/index.ts';
import {Store,digest} from '../storage/store.ts';
import {readBoundFile,withPathGuard} from '../core/file-access.ts';
import {approvalSchema} from '../contracts/tool-effects.ts';
import {actionCommitment as operationActionCommitment} from '../core/tool-effects.ts';
import {managedChildAllocationOperationKind,managedChildWorkspaceBindingV1Schema,type ManagedChildAllocationInput,type ManagedChildWorkspaceBindingV1} from '../contracts/managed-child-workspace.ts';
import {managedChildAllocationOperationArgs} from '../core/managed-child-workspace-operations.ts';
import {directoryIdentity,importGitFamily,nativeGit,sameIdentity,type Identity} from './git-storage.ts';
import type {ManagedGitFamily} from '../capabilities/git-access.ts';
import {CheckpointService} from './checkpoints.ts';
import {storedWorkspaceBinding,storedWorkspaceCustodyThread} from './workspace-custody-state.ts';
type ManagedChildWorkspaceBinding=ManagedGitFamily&{id:string;threadId:string;projectId:string;familyId?:string;branch:string};

export interface ManagedChildWorkspaceHost {
 readonly store:Store;
 exclusive<T>(key:string,action:()=>Promise<T>):Promise<T>;
 binding(projectId:string,threadId?:string):Promise<{path:string;workspace?:ManagedChildWorkspaceBinding}>;
 validateRepository(path:string,workspace?:ManagedChildWorkspaceBinding):Promise<unknown>;
 gitExecutable():string;
 parseId(value:string):string;
 identity(path:string):Promise<Identity>;
 discardUnboundWorktree(executable:string,commonDirectory:string,path:string,branch?:string):Promise<void>;
}

export async function allocateManagedChildWorkspace(input:ManagedChildAllocationInput,host:ManagedChildWorkspaceHost):Promise<ManagedChildWorkspaceBindingV1>{
 const parent=storedWorkspaceCustodyThread(host.store,host.parseId(input.parentThreadId));
 if(!parent||parent.projectId!==input.projectId||parent.kind==='delegate'||parent.kind==='side'||parent.sideParentId)throw new HarnessError('CAPABILITY_DENIED','Managed child workspaces require a main parent thread in the selected project.');
 if(storedWorkspaceCustodyThread(host.store,input.childThreadId))throw new HarnessError('INVALID_INPUT','The managed child thread already exists.');
 const expectedOwner={threadId:parent.id,runId:input.owner.runId,epoch:input.owner.epoch,projectId:parent.projectId??null,workspaceId:parent.workspaceId??null,accountBinding:parent.accountId??null};
 if(digest(input.owner)!==digest(expectedOwner))throw new HarnessError('APPROVAL_REQUIRED','Managed child approval belongs to another parent owner binding.');
 const existing=host.store.all<ManagedChildWorkspaceBindingV1>('managedChildWorkspace').find(item=>item.workId===input.workId||item.childThreadId===input.childThreadId);
 if(existing){
  const parsed=managedChildWorkspaceBindingV1Schema.parse(existing);
  if(parsed.workId!==input.workId||parsed.childThreadId!==input.childThreadId||parsed.parentThreadId!==input.parentThreadId||parsed.projectId!==input.projectId||parsed.approvalId!==input.approvalId||parsed.backendProofRef!==input.backendProofRef||parsed.profileDigest!==input.profileDigest||digest(parsed.owner)!==digest(input.owner)||(parsed.repositoryGroupDigest??null)!==(input.repositoryGroup?digest(input.repositoryGroup):null)||(parsed.provisioning?.manifestId??null)!==(input.provisionManifest?.id??null))
   throw new HarnessError('STALE_AGENT_AUTHORITY','A conflicting managed child workspace allocation already exists.');
  const binding=storedWorkspaceBinding(host.store,parsed.workspaceId);
  if(!binding||binding.threadId!==input.childThreadId||binding.projectId!==input.projectId||binding.path!==parsed.path)throw new HarnessError('CAPABILITY_DENIED','The managed child worktree binding is unavailable.');
  return parsed;
 }
 const rawApproval=host.store.get('approval',input.approvalId);
 let approval;try{approval=approvalSchema.parse(rawApproval);}catch{throw new HarnessError('APPROVAL_REQUIRED','Managed child allocation approval is unavailable or malformed.');}
 const operation=host.store.get<Operation>('operation',approval.operationId);
 const exactOperation=operation&&operation.threadId===input.parentThreadId&&operation.kind===managedChildAllocationOperationKind&&operation.approved&&operation.status==='prepared'
  &&digest(operation.args)===digest(managedChildAllocationOperationArgs(input));
 const exactApprovalBinding=exactOperation&&approval.operationId===operation!.id
  &&digest(approval.targetPreconditions)===digest(Object.entries(operation!.preconditions).map(([key,value])=>key+'='+value))
  &&(approval.hostAuthenticator!==undefined||approval.actionCommitment===operationActionCommitment(operation!,parent));
 if(digest(approval.owner)!==digest(input.owner)||approval.remainingUses<1||approval.expiresAt<=new Date().toISOString()||!exactApprovalBinding)
  throw new HarnessError('APPROVAL_REQUIRED','Managed child allocation requires the exact current parent approval.');
 return host.exclusive(input.projectId,async()=>{
  const base=await host.binding(input.projectId);
  const parentWorkspace=await host.binding(input.projectId,input.parentThreadId);
  const family=await importGitFamily(host.store,input.projectId,base.path,base.workspace,host.gitExecutable(),new AbortController().signal);
  const allocationId=randomUUID(),workspaceId=randomUUID(),path=join(host.store.dataDir,'worktrees',workspaceId),branch='gen/child-'+input.childThreadId.replace(/[^a-zA-Z0-9_-]/g,'-')+'-'+workspaceId.slice(0,8);
  await mkdir(dirname(path),{recursive:true});
  const controller=new AbortController();let added=false,bound=false;
  try{
   await withPathGuard([{path:family.commonDirectory,leaf:false,allowChildWrites:true},{path:join(family.commonDirectory,'config'),leaf:true,readOnly:true,allowChildWrites:true,childWriteRoot:family.commonDirectory}],controller.signal,async()=>{
    if(!sameIdentity(await directoryIdentity(family.commonDirectory),family.commonDirectoryIdentity))throw new HarnessError('CAPABILITY_DENIED','Private Git family changed.');
    const head=(await nativeGit(host.gitExecutable(),family.commonDirectory,undefined,['rev-parse','HEAD'],controller.signal)).trim();
    if(!/^[0-9a-f]{40}$/.test(head))throw new HarnessError('CAPABILITY_DENIED','Private Git HEAD is unavailable.');
    await nativeGit(host.gitExecutable(),family.commonDirectory,undefined,['worktree','add','-b',branch,path,head],controller.signal);
    added=true;
   },()=>controller.abort());
   const pointer=(await readBoundFile(join(path,'.git'),4096)).toString('utf8').trim().replace(/^gitdir: /,'');
   const binding:ManagedChildWorkspaceBinding={id:workspaceId,threadId:input.childThreadId,projectId:input.projectId,familyId:family.projectId,path,branch,gitDirectory:resolve(pointer),commonDirectory:family.commonDirectory,identity:await host.identity(path),gitDirectoryIdentity:await host.identity(resolve(pointer)),commonDirectoryIdentity:await host.identity(family.commonDirectory)};
   await host.validateRepository(path,binding);
   if(input.repositoryGroup){
    const selected=new CheckpointService(host.store).selectRepository(input.repositoryGroup,{repositoryId:input.projectId});
    if(selected.length!==1||selected[0]!.repositoryId!==input.projectId)throw new HarnessError('CAPABILITY_DENIED','Managed child allocation selects exactly one granted repository.');
    const selectedBinding=selected[0]!;
    if(!parentWorkspace.workspace)throw new HarnessError('CAPABILITY_DENIED','The selected parent managed worktree is unavailable.');
    if(digest(parentWorkspace.workspace)!==selectedBinding.worktreeBinding||digest(parentWorkspace.workspace.commonDirectoryIdentity)!==digest(selectedBinding.commonDirectoryIdentity))throw new HarnessError('CAPABILITY_DENIED','The approved repository group binding does not match the selected parent worktree.');
   }
   let provisioning:ManagedChildWorkspaceBindingV1['provisioning'];
   if(input.provisionManifest){
    const provisioned=await new CheckpointService(host.store).provisionManifest(input.provisionManifest,parentWorkspace.path,path,controller.signal);
    if(provisioned.entries.some(entry=>!entry.copied))throw new HarnessError('PROVISIONING_FAILED','The approved managed child setup manifest could not be copied completely.');
    provisioning={manifestId:input.provisionManifest.id,copied:provisioned.copied,entries:provisioned.entries};
   }
   const now=new Date().toISOString();
   const allocation:ManagedChildWorkspaceBindingV1=managedChildWorkspaceBindingV1Schema.parse({version:1,allocationId,workId:input.workId,parentThreadId:input.parentThreadId,childThreadId:input.childThreadId,projectId:input.projectId,workspaceId,branch,path,owner:input.owner,approvalId:input.approvalId,approvalCommitment:approval.actionCommitment,backendProofRef:input.backendProofRef,profileDigest:input.profileDigest,state:'ALLOCATED',createdAt:now,updatedAt:now,...(input.repositoryGroup?{repositoryGroupDigest:digest(input.repositoryGroup)}:{}),...(provisioning?{provisioning}:{}) ,revision:1});
   host.store.internal('workspace.managed-child.allocated',input.parentThreadId,()=>{
    if(storedWorkspaceCustodyThread(host.store,input.childThreadId))throw new HarnessError('INVALID_INPUT','The managed child thread already exists.');
    if(host.store.get<ManagedChildWorkspaceBindingV1>('managedChildWorkspace',allocationId))throw new HarnessError('INVALID_INPUT','The managed child allocation already exists.');
    const current=host.store.get('approval',input.approvalId);
    const exact=approvalSchema.parse(current);
    if(digest(exact.owner)!==digest(input.owner)||exact.remainingUses<1||exact.expiresAt<=new Date().toISOString()||exact.actionCommitment!==approval.actionCommitment)throw new HarnessError('APPROVAL_REQUIRED','Managed child allocation approval changed before allocation.');
    const currentOperation=host.store.get<Operation>('operation',approval.operationId);
    if(!currentOperation||currentOperation.status!=='prepared'||!currentOperation.approved||digest(currentOperation.args)!==digest(operation!.args))throw new HarnessError('APPROVAL_REQUIRED','Managed child allocation operation changed before allocation.');
    host.store.put('approval',input.approvalId,input.parentThreadId,{...exact,remainingUses:0});
    host.store.put('operation',currentOperation.id,input.parentThreadId,{...currentOperation,status:'succeeded',result:{managedChildAllocationId:allocationId,workspaceId}});
    host.store.put('workspaceBinding',workspaceId,input.childThreadId,binding);
    host.store.put('managedChildWorkspace',allocationId,input.parentThreadId,allocation);
   });
   bound=true;
   return allocation;
  }finally{
   if(!bound)await host.discardUnboundWorktree(host.gitExecutable(),family.commonDirectory,path,added?branch:undefined);
  }
 });
}
