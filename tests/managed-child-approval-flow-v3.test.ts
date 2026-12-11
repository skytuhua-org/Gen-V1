import {afterEach,expect,it,vi} from 'vitest';
import {lstat,mkdtemp,readdir,readFile,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {Store,digest} from '../packages/storage/store.ts';
import {ProjectTools} from '../packages/workspace/tools.ts';
import {createManagedChildWorkspaceHooks,managedChildExecutionProfile,selectManagedChildBackend,type ManagedChildProvenBackendLoader} from '../packages/workspace/managed-child.ts';
import {createWindowsContainerBackend,type WindowsContainerApprovedBackendConfiguration} from '../packages/core/windows-container-backend.ts';
import type {ObservedVerificationBackend} from '../packages/core/verification-executor-binding.ts';
import {Service} from '../packages/core/service.ts';
import {__setCapabilityFlagForTests} from '../packages/core/capability-flags.ts';
import {testEffectAuthenticator} from './fixtures/effect-authenticator.ts';
import {HarnessError,type RuntimeAdapter,type Thread} from '../packages/contracts/index.ts';
import type {AgentWorkV1} from '../packages/contracts/agent-work.ts';
import {gitProjectFixture} from './fixtures/git-project.ts';
import type {GuardEntry} from '../packages/core/file-access.ts';

// Linux CI does not provide the native file-access broker used by production
// Git imports. On non-Windows hosts only, this fixture supplies the real
// manifest entries for the temporary fixture tree so the approval/admission
// regression remains executable there. Windows keeps the production guard path
// unchanged, including the native opt-in proof lane; this mock is not evidence
// of native file custody or backend isolation.
vi.mock('../packages/core/file-access.ts',async original=>{
 const actual=await original<typeof import('../packages/core/file-access.ts')>();
 if(process.platform==='win32')return actual;
 return{
  ...actual,
  removeOwnedFile:async(path:string,_identity:unknown,_signal:AbortSignal,_empty?:boolean,directory?:boolean)=>{await rm(path,{recursive:directory===true,force:true});},
  withPathGuard:async(paths:readonly {path:string;leaf:boolean;tree?:boolean}[],signal:AbortSignal,action:(manifest:readonly GuardEntry[])=>Promise<unknown>)=>{
   signal.throwIfAborted();
   const manifest:GuardEntry[]=[];
   const push=async(path:string)=>{const current=await lstat(path,{bigint:true});manifest.push({path,directory:current.isDirectory(),dev:String(current.dev),ino:String(current.ino),size:Number(current.size)});};
   for(const entry of paths){
    try{
     if(entry.leaf===false&&entry.tree!==true)continue;
     if(entry.leaf!==false)await push(entry.path);
     if(entry.leaf===false){
      const walk=async(dir:string)=>{for(const item of await readdir(dir,{withFileTypes:true})){const path=join(dir,item.name);await push(path);if(item.isDirectory())await walk(path);}};
      if((await stat(entry.path)).isDirectory())await walk(entry.path);
     }
    }catch{/* Missing leaves produce no manifest entry. */}
   }
   return action(manifest);
  },
 };
});

afterEach(()=>{__setCapabilityFlagForTests('agents.workV1',undefined);__setCapabilityFlagForTests('workspace.writeDelegateV1',undefined);});

const runtime:RuntimeAdapter={configure(){},models:async()=>[],start:async()=>{},followUp:async()=>{},cancel:async()=>{},compact:async()=>{},history:async()=>[],dispose:async()=>{}};

/** Pure admission regressions; no native backend is selected, installed or launched. */
it('requires independent host backend selection and exact proof custody',()=>{
 const expected={backendId:'windows-docker-container-v1' as const,configurationSha256:'a'.repeat(64),platformProofRef:'fixture-proof',backendSourceBlobSha:'b'.repeat(40),proofScriptBlobSha:'c'.repeat(40)};
 const backend:ObservedVerificationBackend={
  backendId:expected.backendId,platform:process.platform,installed:true,approved:true,configurationDigest:expected.configurationSha256,
  proof:{platformProofRef:expected.platformProofRef,platform:process.platform,status:'PASS',recordedAt:'2026-01-01T00:00:00.000Z',backendId:expected.backendId,backendConfigurationSha256:expected.configurationSha256,backendSourceBlobSha:expected.backendSourceBlobSha,proofScriptBlobSha:expected.proofScriptBlobSha},
  launch:async()=>{throw new Error('offline decision test must not launch');},launchObserved:async()=>{throw new Error('offline decision test must not launch');},
 };
 const select=(backends:readonly import('../packages/core/execution-policy.ts').ExecutionBackend[],approvedBackendId:string|null=expected.backendId)=>selectManagedChildBackend({approvedBackendId,backends},expected);
 expect(select([backend])).toBe(backend);
 expect(select([backend],null)).toBeNull();
 expect(select([backend],'wrong-id')).toBeNull();
 expect(select([])).toBeNull();
 expect(select([{...backend,approved:false}])).toBeNull();
 expect(select([{...backend,installed:false}])).toBeNull();
 expect(select([backend,backend])).toBeNull();
 expect(select([{...backend,configurationDigest:undefined}])).toBeNull();
 expect(select([{...backend,configurationDigest:'d'.repeat(64)}])).toBeNull();
 expect(select([{...backend,proof:{...backend.proof!,status:'FAIL'}}])).toBeNull();
 expect(select([{...backend,proof:{...backend.proof!,platformProofRef:'other-proof'}}])).toBeNull();
 expect(select([{...backend,proof:{...backend.proof!,backendSourceBlobSha:'d'.repeat(40)}}])).toBeNull();
 expect(select([{...backend,proof:{...backend.proof!,proofScriptBlobSha:'d'.repeat(40)}}])).toBeNull();
 const {launchObserved:_,...notObserved}=backend;
 expect(select([notObserved])).toBeNull();
});

const offlineDecisionBackend=():ObservedVerificationBackend=>({
 backendId:'windows-docker-container-v1',platform:process.platform,installed:true,approved:true,configurationDigest:'a'.repeat(64),
 proof:{platformProofRef:'fixture-proof',platform:process.platform,status:'PASS',recordedAt:'2026-01-01T00:00:00.000Z',backendId:'windows-docker-container-v1',backendConfigurationSha256:'a'.repeat(64),backendSourceBlobSha:'b'.repeat(40),proofScriptBlobSha:'c'.repeat(40)},
 launch:async()=>{throw new Error('offline proof-artifact test must not launch');},launchObserved:async()=>{throw new Error('offline proof-artifact test must not launch');},
});
const offlineProofOptions=(proofPath:string)=>({store:{} as Store,projects:{} as ProjectTools,approvedBackendId:'windows-docker-container-v1',backends:[offlineDecisionBackend()],proofPath});

/** Synthetic ordering fixture: this proves approval, allocation and lifecycle
 * ordering only. It is not native Windows-container isolation proof and never
 * launches an effect. */
const syntheticProofBinding={backendId:'windows-docker-container-v1' as const,configurationSha256:'a'.repeat(64),platformProofRef:'synthetic-ordering-proof-not-native-isolation',backendSourceBlobSha:'b'.repeat(40),proofScriptBlobSha:'c'.repeat(40)};
const syntheticOrderingBackend=(overrides:Partial<ObservedVerificationBackend>={}):ObservedVerificationBackend=>({
 backendId:syntheticProofBinding.backendId,platform:process.platform,installed:true,approved:true,configurationDigest:syntheticProofBinding.configurationSha256,
 proof:{platformProofRef:syntheticProofBinding.platformProofRef,platform:process.platform,status:'PASS',recordedAt:'2026-01-01T00:00:00.000Z',backendId:syntheticProofBinding.backendId,backendConfigurationSha256:syntheticProofBinding.configurationSha256,backendSourceBlobSha:syntheticProofBinding.backendSourceBlobSha,proofScriptBlobSha:syntheticProofBinding.proofScriptBlobSha},
 launch:async()=>{throw new Error('synthetic approval ordering regression must not launch');},
 launchObserved:async()=>{throw new Error('synthetic approval ordering regression does not prove native effects');},
 ...overrides,
});
const syntheticProvenBackendLoader=():ManagedChildProvenBackendLoader=>async options=>{
 const approved=selectManagedChildBackend(options,syntheticProofBinding);
 if(!approved)return null;
 const assertBackendCurrent=()=>{if(selectManagedChildBackend(options,syntheticProofBinding)!==approved)throw new HarnessError('PLATFORM_PROOF_REQUIRED','The independently approved managed child backend is no longer current.');};
 const nodeExecutable=options.nodeExecutable??process.execPath,nodeSha256=createHash('sha256').update(await readFile(nodeExecutable)).digest('hex');
 const profileDigest=digest({kind:'synthetic-managed-child-ordering-profile-v1',backendConfigurationSha256:syntheticProofBinding.configurationSha256,nodeSha256,argv:['synthetic-no-native-effect'],networkPolicy:{mode:'none'}});
 assertBackendCurrent();
 return{backend:approved,nodeExecutable,nodeSha256,profileDigest,backendProofRef:syntheticProofBinding.platformProofRef,assertBackendCurrent};
};

async function syntheticApprovalFixture(backend=syntheticOrderingBackend()){
 let service:Service|undefined;
 const fixture=await gitProjectFixture('gen-managed-child-synthetic-',{beforeClose:async()=>{await service?.dispose();}});
 const {store,tools:projects,projectId}=fixture;
 const thread:Thread={id:'parent',title:'Parent',projectId,projectName:'Fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'working',epoch:3,runId:'run-parent',modelId:'fixture/model',sessionPath:null,kind:'main'};
 store.internal('fixture',thread.id,()=>store.put('thread',thread.id,thread.id,thread));
 await projects.prepareWorkspace(thread);
 const options={store,projects,stagingRoot:join(fixture.root,'managed-child-staging'),approvedBackendId:syntheticProofBinding.backendId,backends:[backend],provenBackendLoader:syntheticProvenBackendLoader()};
 const hooks=createManagedChildWorkspaceHooks(options);
 __setCapabilityFlagForTests('agents.workV1',true);__setCapabilityFlagForTests('workspace.writeDelegateV1',true);
 service=new Service(store,runtime,{
  toolEffectFlags:{'audit.effectsV1':true,'security.authorityV1':true},toolEffectAuthenticator:testEffectAuthenticator(),
  managedChildProfile:()=>managedChildExecutionProfile(options),agentWorkRoleProofs:{codeWorktree:hooks.prove},agentWorkRoleHandlers:{codeWorktree:hooks.handle},
  agentWorkRuntimeFactory:()=>({supportsLiveSteer:false,send:async input=>({inputId:input.inputId,owner:input.owner,receiptId:'fixture-receipt',entered:true as const}),cancel:async()=>{},dispose:async()=>{}}),
 });
 return{...fixture,store,projects,projectId,thread,backend,options,hooks,service};
}

async function prepareSyntheticAllocation(fixture:Awaited<ReturnType<typeof syntheticApprovalFixture>>){
 const parentBinding=(await fixture.projects.binding(fixture.projectId,fixture.thread.id)).workspace!;
 const setupText='{"node":"24"}'+String.fromCharCode(10);
 await writeFile(join(parentBinding.path,'toolchain.json'),setupText);
 const provisionManifest={version:1 as const,id:'synthetic-setup-manifest',entries:[{path:'toolchain.json',digest:createHash('sha256').update(setupText).digest('hex'),bytes:Buffer.byteLength(setupText)}],approvedBy:'parent'};
 const repositoryGroup={version:1 as const,id:'synthetic-repository-group',repositories:[{repositoryId:fixture.projectId,worktreeBinding:digest(parentBinding),commonDirectoryIdentity:parentBinding.commonDirectoryIdentity},{repositoryId:'repo-sibling',worktreeBinding:'b'.repeat(64),commonDirectoryIdentity:{dev:'0',ino:'0'}}]};
 const admission={commandId:'admit-allocation',workId:'work-child',role:'CODE_WORKTREE' as const,childThreadId:'child-worker',prompt:'Use only the allocated child worktree.',expectedOutputSchema:{type:'object'},grantSubset:[],budget:{tokens:100,ms:5000},allocationOperationId:'',provisionManifest,repositoryGroup};
 const prepare=await fixture.service.command({id:'prepare-allocation',type:'agentWork.prepareChildAllocation',threadId:fixture.thread.id,payload:{workId:'work-child',childThreadId:'child-worker',provisionManifest,repositoryGroup}});
 const prepared=(prepare.result as {operationId:string;revision:number;profileDigest:string});
 admission.allocationOperationId=prepared.operationId;
 return{prepared,admission,setupText};
}

it('runs the synthetic approved allocation regression without native opt-in and preserves lifecycle ordering',async()=>{
 const fixture=await syntheticApprovalFixture(),{prepared,admission,setupText}=await prepareSyntheticAllocation(fixture);
 expect(prepared.profileDigest).toMatch(/^[a-f0-9]{64}$/);
 expect(fixture.store.get<{approved:boolean}>('operation',prepared.operationId)).toMatchObject({approved:false,status:'prepared'});
 await fixture.service.command({id:'approve-allocation',type:'operation.approve',threadId:fixture.thread.id,payload:{operationId:prepared.operationId,revision:prepared.revision}});
 const approvalRow=fixture.store.all<{approvalId:string;operationId:string;remainingUses:number}>('approval').find(item=>item.operationId===prepared.operationId);
 expect(approvalRow).toMatchObject({remainingUses:1});
 expect(fixture.store.get<{status:string}>('operation',prepared.operationId)).toMatchObject({status:'prepared'});

 const work=await fixture.service.command({id:'admit-allocation',type:'agentWork.admit',threadId:fixture.thread.id,payload:admission});
 expect(work.result).toMatchObject({workId:'work-child'});
 await expect.poll(()=>fixture.store.get<{state:string}>('agentWork','work-child')?.state,{timeout:5000}).toBe('RUNNING');
 const allocations=fixture.store.all<{workId:string;workspaceId:string;path:string;profileDigest:string;backendProofRef:string}>('managedChildWorkspace').filter(item=>item.workId==='work-child');
 expect(allocations).toHaveLength(1);
 const allocation=allocations[0]!;
 expect(allocation.profileDigest).toBe(prepared.profileDigest);
 expect(allocation.backendProofRef).toBe(syntheticProofBinding.platformProofRef);
 expect(await readFile(join(allocation.path,'toolchain.json'),'utf8')).toBe(setupText);
 expect(fixture.store.get<Thread>('thread','child-worker')).toMatchObject({workspaceId:allocation.workspaceId});
 expect(fixture.store.get<{remainingUses:number}>('approval',approvalRow!.approvalId)).toMatchObject({remainingUses:0});
 expect(fixture.store.get<{status:string}>('operation',prepared.operationId)).toMatchObject({status:'succeeded'});

 const replay=await fixture.service.command({id:'admit-allocation',type:'agentWork.admit',threadId:fixture.thread.id,payload:admission});
 expect(replay.result).toEqual(work.result);
 expect(fixture.store.all('agentWork')).toHaveLength(1);
 expect(fixture.store.all('managedChildWorkspace')).toHaveLength(1);
},30000);

it('fails closed for malformed injected proof-loader descriptors',async()=>{
 const backend=syntheticOrderingBackend();
 const base={store:{} as Store,projects:{} as ProjectTools,approvedBackendId:syntheticProofBinding.backendId,backends:[backend]};
 const valid=await syntheticProvenBackendLoader()(base);
 expect(valid).not.toBeNull();
 for(const proven of [
  {...valid!,backend:{...backend}},
  {...valid!,nodeSha256:'not-a-sha'},
  {...valid!,profileDigest:'not-a-sha'},
  {...valid!,backendProofRef:''},
 ])await expect(managedChildExecutionProfile({...base,provenBackendLoader:async()=>proven})).resolves.toBeNull();
});

it('denies synthetic backend identity or configuration drift before allocation',async()=>{
 const backend=syntheticOrderingBackend();
 const fixture=await syntheticApprovalFixture(backend);
 await expect(managedChildExecutionProfile({...fixture.options,approvedBackendId:'wrong-backend'})).resolves.toBeNull();
 (backend as {configurationDigest?:string}).configurationDigest='9'.repeat(64);
 backend.proof!.backendConfigurationSha256='9'.repeat(64);
 await expect(managedChildExecutionProfile(fixture.options)).resolves.toBeNull();
 expect(fixture.store.all('managedChildWorkspace')).toHaveLength(0);
});

it('denies unapproved admission and lifecycle corruption in the synthetic regression',async()=>{
 const fixture=await syntheticApprovalFixture(),{prepared,admission}=await prepareSyntheticAllocation(fixture);
 await expect(fixture.service.command({id:'admit-allocation',type:'agentWork.admit',threadId:fixture.thread.id,payload:admission})).rejects.toMatchObject({code:'APPROVAL_REQUIRED'});
 expect(fixture.store.all('managedChildWorkspace')).toHaveLength(0);

 await fixture.service.command({id:'approve-allocation',type:'operation.approve',threadId:fixture.thread.id,payload:{operationId:prepared.operationId,revision:prepared.revision}});
 await fixture.service.command({id:'admit-allocation',type:'agentWork.admit',threadId:fixture.thread.id,payload:admission});
 await expect.poll(()=>fixture.store.get<{state:string}>('agentWork','work-child')?.state,{timeout:5000}).toBe('RUNNING');
 const child=fixture.store.get<Thread>('thread','child-worker')!;
 fixture.store.internal('fixture.corrupt-child-workspace',fixture.thread.id,()=>fixture.store.put('thread',child.id,child.id,{...child,workspaceId:'corrupt-workspace'}));
 const work=fixture.store.get<AgentWorkV1>('agentWork','work-child')!;
 await expect(fixture.hooks.handle({name:'worktree.read',args:{path:'toolchain.json'}},work)).rejects.toMatchObject({code:'STALE_AGENT_AUTHORITY'});
},30000);

it.skipIf(process.platform!=='win32')('fails closed instead of throwing for malformed or bounded proof artifacts',async()=>{
 const root=await mkdtemp(join(tmpdir(),'gen-managed-child-proof-')),proofPath=join(root,'proof.json');
 try{
  for(const content of [
   'null',
   '{}',
   '[]',
   JSON.stringify({overall:'PASS',proofKind:'WINDOWS_CONTAINER_PROCESS_NO_NETWORK',source:null}),
   JSON.stringify({overall:'PASS',proofKind:'WINDOWS_CONTAINER_PROCESS_NO_NETWORK',source:{worktreeCleanBeforeProof:true}}),
  ]){
   await writeFile(proofPath,content);
   await expect(managedChildExecutionProfile(offlineProofOptions(proofPath))).resolves.toBeNull();
  }
  await writeFile(proofPath,' '.repeat(257*1024));
  await expect(managedChildExecutionProfile(offlineProofOptions(proofPath))).resolves.toBeNull();
 }finally{await rm(root,{recursive:true,force:true});}
});

it.skipIf(process.platform!=='win32')('does not follow a symlinked proof artifact',async()=>{
 const root=await mkdtemp(join(tmpdir(),'gen-managed-child-proof-link-')),target=join(root,'target.json'),proofPath=join(root,'proof.json');
 try{
  await writeFile(target,'null');
  await symlink(target,proofPath,'file');
  await expect(managedChildExecutionProfile(offlineProofOptions(proofPath))).resolves.toBeNull();
 }finally{await rm(root,{recursive:true,force:true});}
});

/** End-to-end host approval regression for issue #2038. This intentionally
 * requires the real M03 Windows-container proof; it never substitutes a
 * synthetic profile. Run with GEN_MANAGED_CHILD_NATIVE=1 on the qualified
 * Windows host only after the operator supplies the exact independently approved
 * GEN_MANAGED_CHILD_APPROVED_BACKEND_ID and GEN_MANAGED_CHILD_APPROVED_CONFIGURATION_SHA256. */
it.runIf(process.platform==='win32'&&process.env.GEN_MANAGED_CHILD_NATIVE==='1')('prepares, approves and admits one exact managed child allocation without receipt or lifecycle corruption',async()=>{
 const proofArtifact=JSON.parse(await readFile(new URL('../docs/implementation/v3/m03-windows-container-proof.json',import.meta.url),'utf8')) as {overall:string;endedAt:string;backend:WindowsContainerApprovedBackendConfiguration&{configurationSha256:string}};
 const {backendId,dockerPath,dockerHost,dockerCliSha256,serverVersion,daemonId,imageReference,imageId,isolation,backendSourceBlobSha,proofScriptBlobSha,platformProofRef,configurationSha256}=proofArtifact.backend;
 const configuration:WindowsContainerApprovedBackendConfiguration={backendId,dockerPath,dockerHost,dockerCliSha256,serverVersion,daemonId,imageReference,imageId,isolation,backendSourceBlobSha,proofScriptBlobSha,platformProofRef};
 expect(proofArtifact.overall).toBe('PASS');
 expect(process.env.GEN_MANAGED_CHILD_APPROVED_BACKEND_ID).toBe(configuration.backendId);
 expect(process.env.GEN_MANAGED_CHILD_APPROVED_CONFIGURATION_SHA256).toBe(configurationSha256);
 let service:Service|undefined;
 const {root,store,tools:projects,projectId}=await gitProjectFixture('gen-managed-child-flow-',{beforeClose:async()=>{await service?.dispose();}});
 const backend=createWindowsContainerBackend({backendId:configuration.backendId,dockerPath:configuration.dockerPath,dockerHost:configuration.dockerHost,imageReference:configuration.imageReference,isolation:configuration.isolation,stagingRoot:join(root,'backend-staging'),installed:true,approved:true,approvedConfiguration:configuration,proof:{platform:'win32',status:'PASS',recordedAt:proofArtifact.endedAt,platformProofRef:configuration.platformProofRef,backendId:configuration.backendId,backendConfigurationSha256:configurationSha256,backendSourceBlobSha:configuration.backendSourceBlobSha,proofScriptBlobSha:configuration.proofScriptBlobSha}});
 const thread:Thread={id:'parent',title:'Parent',projectId,projectName:'Fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'working',epoch:3,runId:'run-parent',modelId:'fixture/model',sessionPath:null,kind:'main'};
 store.internal('fixture',thread.id,()=>store.put('thread',thread.id,thread.id,thread));
 await projects.prepareWorkspace(thread);
 const parentBinding=(await projects.binding(projectId,thread.id)).workspace!;
 const setupText='{"node":"24"}'+String.fromCharCode(10);
 await writeFile(join(parentBinding.path,'toolchain.json'),setupText);
 const provisionManifest={version:1 as const,id:'native-setup-manifest',entries:[{path:'toolchain.json',digest:createHash('sha256').update(setupText).digest('hex'),bytes:Buffer.byteLength(setupText)}],approvedBy:'parent'};
 const repositoryGroup={version:1 as const,id:'native-repository-group',repositories:[{repositoryId:projectId,worktreeBinding:digest(parentBinding),commonDirectoryIdentity:parentBinding.commonDirectoryIdentity},{repositoryId:'repo-sibling',worktreeBinding:'b'.repeat(64),commonDirectoryIdentity:{dev:'0',ino:'0'}}]};
 const options={store,projects,stagingRoot:join(root,'managed-child-staging'),approvedBackendId:configuration.backendId,backends:[backend]},hooks=createManagedChildWorkspaceHooks(options);
 expect(await managedChildExecutionProfile({...options,approvedBackendId:null})).toBeNull();
 __setCapabilityFlagForTests('agents.workV1',true);__setCapabilityFlagForTests('workspace.writeDelegateV1',true);
 service=new Service(store,runtime,{
  toolEffectFlags:{'audit.effectsV1':true,'security.authorityV1':true},toolEffectAuthenticator:testEffectAuthenticator(),
  managedChildProfile:()=>managedChildExecutionProfile(options),agentWorkRoleProofs:{codeWorktree:hooks.prove},agentWorkRoleHandlers:{codeWorktree:hooks.handle},
  agentWorkRuntimeFactory:()=>({supportsLiveSteer:false,send:async input=>({inputId:input.inputId,owner:input.owner,receiptId:'fixture-receipt',entered:true as const}),cancel:async()=>{},dispose:async()=>{}}),
 });

 const prepare=await service.command({id:'prepare-allocation',type:'agentWork.prepareChildAllocation',threadId:thread.id,payload:{workId:'work-child',childThreadId:'child-worker',provisionManifest,repositoryGroup}});
 const prepared=(prepare.result as {operationId:string;revision:number;profileDigest:string});
 expect(prepared.profileDigest).toMatch(/^[a-f0-9]{64}$/);
 const beforeApprove=store.get<{approved:boolean}>('operation',prepared.operationId)!;
 expect(beforeApprove.approved).toBe(false);
 await service.command({id:'approve-allocation',type:'operation.approve',threadId:thread.id,payload:{operationId:prepared.operationId,revision:prepared.revision}});
 const approval=store.all<{operationId:string;remainingUses:number}>('approval').find(item=>item.operationId===prepared.operationId);
 expect(approval).toMatchObject({remainingUses:1});
 expect(store.get<{status:string}>('operation',prepared.operationId)).toMatchObject({status:'prepared'});

 const admission={commandId:'admit-allocation',workId:'work-child',role:'CODE_WORKTREE' as const,childThreadId:'child-worker',prompt:'Use only the allocated child worktree.',expectedOutputSchema:{type:'object'},grantSubset:[],budget:{tokens:100,ms:5000},allocationOperationId:prepared.operationId,provisionManifest,repositoryGroup};
 const work=await service.command({id:'admit-allocation',type:'agentWork.admit',threadId:thread.id,payload:admission});
 expect(work.result).toMatchObject({workId:'work-child'});
 await expect.poll(()=>store.get<{state:string}>('agentWork','work-child')?.state,{timeout:5000}).toBe('RUNNING');
 const allocation=store.all<{workId:string;workspaceId:string;path:string}>('managedChildWorkspace').find(item=>item.workId==='work-child');
 expect(allocation).toBeTruthy();
 expect(await import('node:fs/promises').then(fs=>fs.readFile(join(allocation!.path,'toolchain.json'),'utf8'))).toBe(setupText);
 expect(store.get<Thread>('thread','child-worker')).toMatchObject({workspaceId:allocation!.workspaceId});
 expect(store.get<{remainingUses:number}>('approval',store.all<{approvalId:string;operationId:string}>('approval').find(item=>item.operationId===prepared.operationId)!.approvalId)).toMatchObject({remainingUses:0});
 expect(store.get<{status:string}>('operation',prepared.operationId)).toMatchObject({status:'succeeded'});

 const replay=await service.command({id:'admit-allocation',type:'agentWork.admit',threadId:thread.id,payload:admission});
 expect(replay.result).toEqual(work.result);
 expect(store.all('agentWork')).toHaveLength(1);
},60000);
