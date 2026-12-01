import {afterEach,expect,it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store,digest} from '../packages/storage/store.ts';
import {ProjectTools} from '../packages/workspace/tools.ts';
import {managedChildAllocationOperationArgs,managedChildAllocationOperationKind,type ManagedChildAllocationInput} from '../packages/contracts/managed-child-workspace.ts';
import {actionCommitment as operationActionCommitment} from '../packages/core/tool-effects.ts';
import type {ApprovalV1} from '../packages/contracts/tool-effects.ts';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});

async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'gen-managed-child-')),source=join(root,'source');await mkdir(source);
 const git=(...args:string[])=>execFileSync('git',['-C',source,...args],{windowsHide:true,encoding:'utf8'}).trim();
 git('init');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
 await writeFile(join(source,'one.txt'),'one\n');git('add','.');git('commit','-m','Initial');
 const store=new Store(join(root,'data')),projects=new ProjectTools(store);
 const connected=await projects.connect({id:randomUUID(),type:'workspace.project.connect',payload:{name:'Fixture',path:source}}),projectId=(connected.result as {projects:{id:string}[]}).projects[0]!.id;
 const thread={id:'parent',title:'Parent',projectId,projectName:'Fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'working' as const,epoch:3,runId:'run-parent',modelId:'fixture/model',sessionPath:null,kind:'main' as const};
 store.internal('fixture',null,()=>store.put('thread',thread.id,thread.id,thread));
 await projects.prepareWorkspace(thread);
 const parentBinding=(await projects.binding(projectId,thread.id)).workspace!;
 cleanup.push(async()=>{await projects.dispose();store.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
 const owner={threadId:thread.id,runId:'run-parent',epoch:3,projectId,workspaceId:parentBinding.id,accountBinding:null};
 const inputBase={workId:'work-child',parentThreadId:thread.id,childThreadId:'child-worker',projectId,owner,backendProofRef:'m03-windows-container-packaged-proof.json',profileDigest:'a'.repeat(64)};
 return{root,store,projects,projectId,thread,parentBinding,inputBase};
}
function insertApproval(store:Store,input:Omit<ManagedChildAllocationInput,'approvalId'>,approvalId:string,over:Partial<ApprovalV1>={}){
 const operation={id:'operation-parent',threadId:input.parentThreadId,revision:1,kind:managedChildAllocationOperationKind,description:'Allocate managed child worktree',args:managedChildAllocationOperationArgs(input),resourceIds:[],preconditions:{},status:'prepared' as const,approved:true,createdAt:new Date(Date.now()-1000).toISOString()};
 const ownerThread={id:input.parentThreadId,epoch:input.owner.epoch,projectId:input.projectId,workspaceId:input.owner.workspaceId,accountId:null};
 const approval:ApprovalV1={approvalId,operationId:operation.id,actionCommitment:operationActionCommitment(operation,ownerThread as never),owner:input.owner,targetPreconditions:[],issuedAt:operation.createdAt,expiresAt:new Date(Date.now()+60_000).toISOString(),remainingUses:1,issuer:'authenticated_user',...over};
 store.internal('fixture.approval',input.parentThreadId,()=>{
  store.put('operation',operation.id,input.parentThreadId,operation);
  store.put('approval',approvalId,input.parentThreadId,approval);
 });
 return approval;
}

it.runIf(process.platform==='win32')('allocates a distinct managed child worktree only through exact parent approval',async()=>{
 const f=await fixture(),input={...f.inputBase,approvalId:'approval-child'};
 const approved=insertApproval(f.store,input,input.approvalId);
 const allocation=await f.projects.allocateManagedChildWorkspace(input);
 expect(allocation.workspaceId).not.toBe(f.parentBinding.id);
 expect(allocation.path).not.toBe(f.parentBinding.path);
 expect(allocation).toMatchObject({workId:input.workId,parentThreadId:input.parentThreadId,childThreadId:input.childThreadId,state:'ALLOCATED',approvalCommitment:approved.actionCommitment});
 expect(f.store.get<{remainingUses:number}>('approval',input.approvalId)?.remainingUses).toBe(0);
 const binding=f.store.get<{threadId:string;projectId:string;path:string}>('workspaceBinding',allocation.workspaceId);
 expect(binding).toMatchObject({threadId:input.childThreadId,projectId:input.projectId,path:allocation.path});
 const again=await f.projects.allocateManagedChildWorkspace(input);
 expect(again).toEqual(allocation);
},30000);

it.runIf(process.platform==='win32')('refuses missing or non-exact approval before creating any child allocation',async()=>{
 const f=await fixture(),missing={...f.inputBase,approvalId:'missing-approval'};
 await expect(f.projects.allocateManagedChildWorkspace(missing)).rejects.toMatchObject({code:'APPROVAL_REQUIRED'});
 expect(f.store.all('managedChildWorkspace')).toHaveLength(0);
 const wrong={...f.inputBase,approvalId:'approval-wrong'};
 insertApproval(f.store,wrong,wrong.approvalId,{actionCommitment:digest({wrong:true})});
 await expect(f.projects.allocateManagedChildWorkspace(wrong)).rejects.toMatchObject({code:'APPROVAL_REQUIRED'});
 expect(f.store.all('managedChildWorkspace')).toHaveLength(0);
},30000);
