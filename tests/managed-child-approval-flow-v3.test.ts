import {afterEach,expect,it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {Store,digest} from '../packages/storage/store.ts';
import {ProjectTools} from '../packages/workspace/tools.ts';
import {createManagedChildWorkspaceHooks,managedChildExecutionProfile,selectManagedChildBackend} from '../packages/workspace/managed-child.ts';
import {createWindowsContainerBackend,type WindowsContainerApprovedBackendConfiguration} from '../packages/core/windows-container-backend.ts';
import type {ObservedVerificationBackend} from '../packages/core/verification-executor-binding.ts';
import {Service} from '../packages/core/service.ts';
import {__setCapabilityFlagForTests} from '../packages/core/capability-flags.ts';
import {testEffectAuthenticator} from './fixtures/effect-authenticator.ts';
import type {RuntimeAdapter,Thread} from '../packages/contracts/index.ts';

const cleanups:(()=>Promise<void>)[]=[];
afterEach(async()=>{
 try{for(const close of cleanups.splice(0).reverse())await close();}
 finally{__setCapabilityFlagForTests('agents.workV1',undefined);__setCapabilityFlagForTests('workspace.writeDelegateV1',undefined);}
});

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
 const root=await mkdtemp(join(tmpdir(),'gen-managed-child-flow-')),source=join(root,'source');await mkdir(source);
 const backend=createWindowsContainerBackend({backendId:configuration.backendId,dockerPath:configuration.dockerPath,dockerHost:configuration.dockerHost,imageReference:configuration.imageReference,isolation:configuration.isolation,stagingRoot:join(root,'backend-staging'),installed:true,approved:true,approvedConfiguration:configuration,proof:{platform:'win32',status:'PASS',recordedAt:proofArtifact.endedAt,platformProofRef:configuration.platformProofRef,backendId:configuration.backendId,backendConfigurationSha256:configurationSha256,backendSourceBlobSha:configuration.backendSourceBlobSha,proofScriptBlobSha:configuration.proofScriptBlobSha}});
 const git=(...args:string[])=>execFileSync('git',['-C',source,...args],{windowsHide:true,encoding:'utf8'}).trim();
 git('init');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
 await writeFile(join(source,'one.txt'),'one\n');git('add','.');git('commit','-m','Initial');
 const store=new Store(join(root,'data')),projects=new ProjectTools(store);
 const connected=await projects.connect({id:randomUUID(),type:'workspace.project.connect',payload:{name:'Fixture',path:source}}),projectId=(connected.result as {projects:{id:string}[]}).projects[0]!.id;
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
 const service=new Service(store,runtime,{
  toolEffectFlags:{'audit.effectsV1':true,'security.authorityV1':true},toolEffectAuthenticator:testEffectAuthenticator(),
  managedChildProfile:()=>managedChildExecutionProfile(options),agentWorkRoleProofs:{codeWorktree:hooks.prove},agentWorkRoleHandlers:{codeWorktree:hooks.handle},
  agentWorkRuntimeFactory:()=>({supportsLiveSteer:false,send:async input=>({inputId:input.inputId,owner:input.owner,receiptId:'fixture-receipt',entered:true as const}),cancel:async()=>{},dispose:async()=>{}}),
 });
 cleanups.push(async()=>{await service.dispose();await projects.dispose();store.close();await rm(root,{recursive:true,force:true,maxRetries:5});});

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
