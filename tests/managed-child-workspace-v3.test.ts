import {afterEach,expect,it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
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
 const operation={id:'operation-'+approvalId,threadId:input.parentThreadId,revision:1,kind:managedChildAllocationOperationKind,description:'Allocate managed child worktree',args:managedChildAllocationOperationArgs(input),resourceIds:[],preconditions:{},status:'prepared' as const,approved:true,createdAt:new Date(Date.now()-1000).toISOString()};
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


it.runIf(process.platform==='win32')('retains a dirty cancelled child, requires review/teardown confirmation, then releases it explicitly',async()=>{
 const f=await fixture(),input={...f.inputBase,approvalId:'approval-lifecycle'};
 insertApproval(f.store,input,input.approvalId);
 const allocation=await f.projects.allocateManagedChildWorkspace(input);
 await writeFile(join(allocation.path,'dirty.txt'),'dirty\n');
 f.store.internal('fixture.terminal',f.thread.id,()=>{
  storeThread(f.store,input.childThreadId,allocation.workspaceId,f.projectId);
  f.store.put('agentWork',input.workId,f.thread.id,{workId:input.workId,state:'CANCELLED'});
 });
 const opened=await f.projects.openManagedChildWorkspace(input.workId);
 expect(opened).toMatchObject({path:allocation.path,branch:allocation.branch,ownerThreadId:input.childThreadId});
 const review=await f.projects.reviewManagedChildWorkspace(input.workId);
 expect(review).toMatchObject({dirty:true,terminal:true});
 expect(review.allocation).toMatchObject({state:'RETAINED_DIRTY',revision:allocation.revision+1});
 await expect(f.projects.releaseManagedChildWorkspace({workId:input.workId,confirm:'delete',expectedRevision:review.allocation.revision})).rejects.toMatchObject({code:'APPROVAL_REQUIRED'});
 await expect(f.projects.releaseManagedChildWorkspace({workId:input.workId,confirm:'DELETE',expectedRevision:allocation.revision})).rejects.toMatchObject({code:'STALE_REVISION'});
 const released=await f.projects.releaseManagedChildWorkspace({workId:input.workId,confirm:'DELETE',expectedRevision:review.allocation.revision});
 expect(released).toMatchObject({released:true});
 expect(released.allocation).toMatchObject({state:'RELEASED'});
 await expect(mkdir(join(allocation.path,'probe'),{recursive:false})).rejects.toThrow();
},30000);


it.runIf(process.platform==='win32')('copies only the exact approved non-secret provisioning manifest and refuses secret entries with zero allocation',async()=>{
 const f=await fixture();
 const text='{"node":"24"}'+String.fromCharCode(10)+'',tracked='provisioned tracked bytes'+String.fromCharCode(10),bytes=Buffer.byteLength(text),trackedBytes=Buffer.byteLength(tracked),sha=createHash('sha256').update(text).digest('hex'),trackedSha=createHash('sha256').update(tracked).digest('hex');
 await writeFile(join(f.parentBinding.path,'toolchain.json'),text);
 await writeFile(join(f.parentBinding.path,'one.txt'),tracked);
 await writeFile(join(f.parentBinding.path,'.env'),'SECRET=1'+String.fromCharCode(10));
 const manifest={version:1 as const,id:'setup-manifest',entries:[{path:'toolchain.json',digest:sha,bytes},{path:'one.txt',digest:trackedSha,bytes:trackedBytes}],approvedBy:'parent'};
 const input={...f.inputBase,approvalId:'approval-provision',provisionManifest:manifest};
 insertApproval(f.store,input,input.approvalId);
 const allocation=await f.projects.allocateManagedChildWorkspace(input);
 expect(allocation.provisioning).toMatchObject({manifestId:'setup-manifest',copied:['toolchain.json','one.txt']});
 const copied=await import('node:fs/promises').then(fs=>fs.readFile(join(allocation.path,'toolchain.json'),'utf8'));
 expect(copied).toBe(text);
 expect(await import('node:fs/promises').then(fs=>fs.readFile(join(allocation.path,'one.txt'),'utf8'))).toBe(tracked);

 const denied={...f.inputBase,workId:'work-denied',childThreadId:'child-denied',approvalId:'approval-denied',provisionManifest:{...manifest,entries:[{path:'.env',digest:sha,bytes}]}};
 insertApproval(f.store,denied,denied.approvalId);
 await expect(f.projects.allocateManagedChildWorkspace(denied)).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
 expect(f.store.all<{workId:string}>('managedChildWorkspace').filter(item=>item.workId===denied.workId)).toHaveLength(0);
 expect(f.store.get<{remainingUses:number}>('approval',denied.approvalId)?.remainingUses).toBe(1);
},30000);


it.runIf(process.platform==='win32')('binds an exact multi-repository group selection without inferring sibling grants',async()=>{
 const f=await fixture();
 const sibling={repositoryId:'repo-sibling',worktreeBinding:'b'.repeat(64),commonDirectoryIdentity:{dev:'0',ino:'0'}};
 const selected={repositoryId:f.projectId,worktreeBinding:digest(f.parentBinding),commonDirectoryIdentity:f.parentBinding.commonDirectoryIdentity};
 const group={version:1 as const,id:'repo-group',repositories:[selected,sibling]};
 const input={...f.inputBase,approvalId:'approval-group',repositoryGroup:group};
 insertApproval(f.store,input,input.approvalId);
 const allocation=await f.projects.allocateManagedChildWorkspace(input);
 expect(allocation.repositoryGroupDigest).toBe(digest(group));

 const deniedInput={...f.inputBase,workId:'work-sibling-denied',childThreadId:'child-sibling-denied',approvalId:'approval-sibling-denied',repositoryGroup:{...group,repositories:[sibling]}};
 insertApproval(f.store,deniedInput,deniedInput.approvalId);
 await expect(f.projects.allocateManagedChildWorkspace(deniedInput)).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
 expect(f.store.get<{remainingUses:number}>('approval',deniedInput.approvalId)?.remainingUses).toBe(1);

 const wrongDigest={...group,repositories:[{...selected,worktreeBinding:'c'.repeat(64)},sibling]};
 const mismatched={...f.inputBase,workId:'work-mismatch-denied',childThreadId:'child-mismatch-denied',approvalId:'approval-mismatch-denied',repositoryGroup:wrongDigest};
 insertApproval(f.store,mismatched,mismatched.approvalId);
 await expect(f.projects.allocateManagedChildWorkspace(mismatched)).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
 expect(f.store.get<{remainingUses:number}>('approval',mismatched.approvalId)?.remainingUses).toBe(1);
},30000);


it.runIf(process.platform==='win32')('allocates two exact approvals into distinct isolated child worktrees',async()=>{
 const f=await fixture();
 const first={...f.inputBase,workId:'work-first',childThreadId:'child-first',approvalId:'approval-first'},second={...f.inputBase,workId:'work-second',childThreadId:'child-second',approvalId:'approval-second'};
 insertApproval(f.store,first,first.approvalId);insertApproval(f.store,second,second.approvalId);
 const a=await f.projects.allocateManagedChildWorkspace(first),b=await f.projects.allocateManagedChildWorkspace(second);
 expect(a.workspaceId).not.toBe(b.workspaceId);expect(a.path).not.toBe(b.path);expect(a.branch).not.toBe(b.branch);
 await writeFile(join(a.path,'first-only.txt'),'first');
 await expect(import('node:fs/promises').then(fs=>fs.readFile(join(b.path,'first-only.txt'),'utf8'))).rejects.toMatchObject({code:'ENOENT'});
},30000);

function storeThread(store:Store,childThreadId:string,workspaceId:string,projectId:string){
 store.put('thread',childThreadId,childThreadId,{id:childThreadId,title:'child',projectId,projectName:'Fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'stopped',epoch:1,runId:null,modelId:'fixture/model',sessionPath:null,kind:'delegate',workspaceId});
}
