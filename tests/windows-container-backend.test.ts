import {link,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {afterEach,describe,expect,it} from 'vitest';
import {createWindowsContainerBackend,windowsContainerConfigurationSha256,type BackendCommandResult,type BackendCommandRunner,type WindowsContainerApprovedBackendConfiguration} from '../packages/core/windows-container-backend.ts';
import {hasCurrentPlatformProof} from '../packages/core/execution-policy.ts';

const IMAGE='mcr.microsoft.com/windows/servercore@sha256:'+'a'.repeat(64);
const roots:string[]=[];
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true,maxRetries:5})));});
const IMAGE_ID='sha256:'+'b'.repeat(64);
const SERVER_VERSION='29.9.2';
const SOURCE_SHA='c'.repeat(64),PROOF_SHA='d'.repeat(64),PROOF_REF='unit-container-proof';
function approvedConfiguration(dockerPath='C:/docker.exe',dockerCliSha256='e'.repeat(64),overrides:Partial<WindowsContainerApprovedBackendConfiguration>={}):WindowsContainerApprovedBackendConfiguration{
 return{backendId:'windows-docker-container-v1',dockerPath,dockerHost:'npipe:////./pipe/docker_m03',dockerCliSha256,serverVersion:SERVER_VERSION,daemonId:'daemon-test-id',imageReference:IMAGE,imageId:IMAGE_ID,isolation:'hyperv',backendSourceBlobSha:SOURCE_SHA,proofScriptBlobSha:PROOF_SHA,platformProofRef:PROOF_REF,...overrides};
}
const baseOptions={
 backendId:'windows-docker-container-v1',dockerPath:'C:/docker.exe',dockerHost:'npipe:////./pipe/docker_m03',imageReference:IMAGE,isolation:'hyperv' as const,installed:true,approved:true,proof:null,approvedConfiguration:approvedConfiguration(),
};
function ok(stdout=''):BackendCommandResult{return{exitCode:0,stdout:Buffer.from(stdout),stderr:Buffer.alloc(0),truncated:false,terminationConfirmed:true};}
function fakeDocker(calls:string[][]):BackendCommandRunner{
 return async(_file:string,args:readonly string[])=>{
  calls.push([...args]);
  const command=args[2];
  if(command==='version')return ok(JSON.stringify({Version:SERVER_VERSION,Os:'windows'})+'\n');
  if(command==='image')return ok(IMAGE_ID+'\n');
  if(command==='info')return ok('daemon-test-id\n');
  if(command==='create')return ok('a'.repeat(64)+'\n');
  if(command==='inspect'){
   if(args.includes('{{.Id}}'))return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('Error: No such container'),truncated:false,terminationConfirmed:true};
   return ok(args.includes('{{.State.Status}}')?'running\n':'4321\n');
  }
  if(command==='wait')return ok('0\n');
  if(command==='logs')return ok('log-text\n');
  if(command==='top')return ok('PID\n4321\n');
  return ok();
 };
}
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'windows-container-backend-'));roots.push(root);
 const workspace=join(root,'workspace'),staging=join(root,'staging'),executable=join(root,'tool.exe');
 await writeFile(join(root,'input'),'x');
 await writeFile(executable,'self-contained-test-bytes');
 const dockerPath=join(root,'docker.exe');await writeFile(dockerPath,'fake-docker-cli');
 await import('node:fs/promises').then(fs=>fs.mkdir(workspace));
 return{root,workspace,staging,executable,dockerPath,sha256:createHash('sha256').update(await readFile(executable)).digest('hex'),dockerSha256:createHash('sha256').update('fake-docker-cli').digest('hex')};
}

function backendOptions(f:Awaited<ReturnType<typeof fixture>>,overrides:Record<string,unknown>={}){
 const configuration=approvedConfiguration(f.dockerPath,f.dockerSha256);
 return{...baseOptions,dockerPath:f.dockerPath,approvedConfiguration:configuration,...overrides};
}
function request(f:Awaited<ReturnType<typeof fixture>>,over:Record<string,unknown>={}){
 return{profileId:'WORKSPACE_EXECUTE_NO_NETWORK',profileVersion:1,executable:f.executable,executableSha256:f.sha256,argv:['probe.js'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace],networkPolicy:{mode:'none' as const},secretRefs:[],environment:{},timeoutMs:1000,rootIdentities:[],executableIdentity:{dev:'',ino:''},signal:new AbortController().signal,assertCurrent:()=>{},...over};
}

describe('Windows Docker container backend',()=>{
 it('rejects mutable image references before any Docker call',()=>{
   expect(()=>createWindowsContainerBackend({...baseOptions,stagingRoot:'C:/staging',imageReference:'mcr.microsoft.com/windows/servercore:ltsc2022'})).toThrow(/pinned by digest/i);
 });
 it('fails closed for uncertified network allowlists',async()=>{
   const f=await fixture(),calls:string[][]=[];
   const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:fakeDocker(calls)});
   await expect(backend.launchObserved(request(f,{networkPolicy:{mode:'allowlist',origins:['https://example.com']}}))).rejects.toMatchObject({code:'UNSUPPORTED_BACKEND'});
   expect(calls).toEqual([]);
 });
 it.skipIf(process.platform!=='win32')('creates a Hyper-V no-network container with exact mounts and bounded observation',async()=>{
   const f=await fixture(),calls:string[][]=[];
   const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:fakeDocker(calls)});
   const process=await backend.launchObserved(request(f));
   expect(process.pid).toBe(4321);
   expect(await process.tree()).toEqual([4321]);
   expect(await process.wait()).toEqual({exitCode:0,termination:'NONE'});
   expect((await process.log()).text).toBe('log-text\n');
   await process.terminate();
   const create=calls.find(args=>args[2]==='create')!;
   expect(create).toContain('--isolation');expect(create).toContain('hyperv');
   expect(create).toContain('--network');expect(create).toContain('none');
   const volumes=create.flatMap((value,index)=>value==='--volume'?[create[index+1]!]:[]);
   expect(volumes.some(value=>value.endsWith(':rw'))).toBe(true);
   expect(volumes.some(value=>value.endsWith(':ro'))).toBe(true);
   expect(calls.some(args=>args[2]==='rm'&&args.includes('--force'))).toBe(true);
 });
 it.skipIf(process.platform!=='win32')('refuses hardlinked mount content before container creation',async()=>{
   const f=await fixture(),calls:string[][]=[];
   const source=join(f.root,'source.txt'),alias=join(f.workspace,'alias.txt');
   await writeFile(source,'aliased bytes');await link(source,alias);
   const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:fakeDocker(calls)});
   await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
   expect(calls).toEqual([]);
 });
 it.skipIf(process.platform!=='win32')('rejects a hardlink introduced during the asynchronous backend probe before create',async()=>{
   const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
   const protectedSource=join(f.root,'protected-outside.txt'),alias=join(f.workspace,'probe-time-alias.txt');
   await writeFile(protectedSource,'protected host bytes');
   const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
     if(args[2]==='version')await link(protectedSource,alias);
     return base(file,args,options);
   }});
   await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
   expect(calls.some(args=>args[2]==='create'||args[2]==='start')).toBe(false);
 });
 it.skipIf(process.platform!=='win32')('rejects a hardlink introduced during create before start',async()=>{
   const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
   const protectedSource=join(f.root,'protected-outside.txt'),alias=join(f.workspace,'create-time-alias.txt');
   await writeFile(protectedSource,'protected host bytes');
   const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
     if(args[2]==='create')await link(protectedSource,alias);
     return base(file,args,options);
   }});
   await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
   expect(calls.some(args=>args[2]==='create')).toBe(true);
   expect(calls.some(args=>args[2]==='start')).toBe(false);
 });
 it.skipIf(process.platform!=='win32')('rejects observed daemon drift after create before start',async()=>{
   const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);let infoCalls=0;
   const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
     if(args[2]==='info'&&++infoCalls===2)return ok('replacement-daemon\n');
     return base(file,args,options);
   }});
   await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'EXECUTION_BINDING_CHANGED'});
   expect(calls.some(args=>args[2]==='create')).toBe(true);
   expect(calls.some(args=>args[2]==='start')).toBe(false);
 });
 it.skipIf(process.platform!=='win32')('cleans an interactive container when post-start custody validation fails',async()=>{
   const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);let versionCalls=0;
   const dockerPath=process.execPath,dockerSha256=createHash('sha256').update(await readFile(dockerPath)).digest('hex');
   const configuration=approvedConfiguration(dockerPath,dockerSha256);
   const backend=createWindowsContainerBackend({...backendOptions(f,{approvedConfiguration:configuration}),dockerPath,stagingRoot:f.staging,runner:async(file:string,args:readonly string[],options?:{limitBytes?:number;timeoutMs?:number})=>{
     if(args[2]==='version'&&++versionCalls===3)return ok(JSON.stringify({Version:'replacement-server',Os:'windows'})+'\n');
     return base(file,args,options);
   }});
   await expect(backend.launchInteractive(request(f))).rejects.toMatchObject({code:'EXECUTION_BINDING_CHANGED'});
   expect(calls.some(args=>args[2]==='create')).toBe(true);
   expect(calls.some(args=>args[2]==='rm'&&args.includes('--force'))).toBe(true);
 });
 it.skipIf(process.platform!=='win32')('rejects a hardlink introduced during the second configuration probe before start',async()=>{
   const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);let versionCalls=0;
   const protectedSource=join(f.root,'protected-outside.txt'),alias=join(f.workspace,'second-probe-alias.txt');
   await writeFile(protectedSource,'protected host bytes');
   const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
     if(args[2]==='version'&&++versionCalls===2)await link(protectedSource,alias);
     return base(file,args,options);
   }});
   await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
   expect(calls.some(args=>args[2]==='create')).toBe(true);
   expect(calls.some(args=>args[2]==='start')).toBe(false);
   expect(calls.some(args=>args[2]==='rm'&&args.includes('--force'))).toBe(true);
 });
 it('rejects a different approved isolation before any Docker call',async()=>{
   const f=await fixture(),calls:string[][]=[];
   const configuration=approvedConfiguration(f.dockerPath,f.dockerSha256,{isolation:'process'});
   expect(()=>createWindowsContainerBackend({...backendOptions(f,{approvedConfiguration:configuration}),stagingRoot:f.staging,runner:fakeDocker(calls)})).toThrow(/does not match/);
   expect(calls).toEqual([]);
 });
 it.skipIf(process.platform!=='win32')('rejects a changed launch executable digest before any Docker call',async()=>{
   const f=await fixture(),calls:string[][]=[];
   const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:fakeDocker(calls)});
   await expect(backend.launchObserved(request(f,{executableSha256:'0'.repeat(64)}))).rejects.toMatchObject({code:'EXECUTION_BINDING_CHANGED'});
   expect(calls).toEqual([]);
 });
 it.skipIf(process.platform!=='win32')('fails closed before create when observed daemon, image, or Docker CLI identity mismatches',async()=>{
   for(const kind of ['server','image','cli','daemon'] as const){
     const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
     const configuration=approvedConfiguration(f.dockerPath,kind==='cli'?'0'.repeat(64):f.dockerSha256);
     const backend=createWindowsContainerBackend({...backendOptions(f,{approvedConfiguration:configuration}),stagingRoot:f.staging,runner:async(file:string,args:readonly string[],options?:{limitBytes?:number;timeoutMs?:number})=>{
       if(kind==='server'&&args[2]==='version')return ok(JSON.stringify({Version:'other',Os:'windows'})+'\n');
       if(kind==='image'&&args[2]==='image')return ok('sha256:'+'0'.repeat(64)+'\n');
       if(kind==='daemon'&&args[2]==='info')return ok('other-daemon\n');
       return base(file,args,options);
     }});
     await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'EXECUTION_BINDING_CHANGED'});
     expect(calls.some(args=>args[2]==='create'||args[2]==='start')).toBe(false);
   }
 });
 it.skipIf(process.platform!=='win32')('fails closed before create when the backend probe is absent',async()=>{
   const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
   const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file:string,args:readonly string[],options?:{limitBytes?:number;timeoutMs?:number})=>{
     if(args[2]==='version')return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('daemon unavailable'),truncated:false};
     return base(file,args,options);
   }});
   await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'EXECUTION_BINDING_CHANGED'});
   expect(calls.some(args=>args[2]==='create'||args[2]==='start')).toBe(false);
 });
 it('binds proof reference, source hashes, and configuration digest to the selected backend',async()=>{
   const f=await fixture(),calls:string[][]=[];
   const configuration=approvedConfiguration(f.dockerPath,f.dockerSha256);
   const proof={
     platformProofRef:PROOF_REF,platform:'win32',status:'PASS' as const,recordedAt:'2026-11-30T00:00:00.000Z',
     backendId:'windows-docker-container-v1',backendConfigurationSha256:windowsContainerConfigurationSha256(configuration),
     backendSourceBlobSha:SOURCE_SHA,proofScriptBlobSha:PROOF_SHA,
   };
   const positive=createWindowsContainerBackend({...backendOptions(f,{proof}),stagingRoot:f.staging,runner:fakeDocker(calls)});
   expect(positive.configurationDigest).toBe(windowsContainerConfigurationSha256(configuration));
   expect(hasCurrentPlatformProof(positive)).toBe(process.platform==='win32');
   expect(hasCurrentPlatformProof({...positive,proof:{...proof,backendConfigurationSha256:'0'.repeat(64)}})).toBe(false);
   for(const mutate of [
     (value:typeof proof)=>{value.platformProofRef='other-proof';},
     (value:typeof proof)=>{value.backendSourceBlobSha='0'.repeat(64);},
     (value:typeof proof)=>{value.proofScriptBlobSha='0'.repeat(64);},
     (value:typeof proof)=>{value.backendConfigurationSha256='0'.repeat(64);},
   ]){
     const changed={...proof};mutate(changed);
     expect(()=>createWindowsContainerBackend({...backendOptions(f,{proof:changed}),stagingRoot:f.staging,runner:fakeDocker(calls)})).toThrow(/not bound/);
   }
   expect(calls).toEqual([]);
 });

 it.skipIf(process.platform!=='win32')('rejects truncated or unconfirmed probe responses before create',async()=>{
   for(const kind of ['truncated-version','unconfirmed-info','missing-image-confirmation'] as const){
     const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
     const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file:string,args:readonly string[],options?:{limitBytes?:number;timeoutMs?:number})=>{
       if(kind==='truncated-version'&&args[2]==='version')return{...ok(JSON.stringify({Version:SERVER_VERSION,Os:'windows'})+'\n'),truncated:true};
       if(kind==='unconfirmed-info'&&args[2]==='info')return{...ok('daemon-test-id\n'),terminationConfirmed:false};
       if(kind==='missing-image-confirmation'&&args[2]==='image'){const result=ok(IMAGE_ID+'\n');delete result.terminationConfirmed;return result;}
       return base(file,args,options);
     }});
     await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'EXECUTION_BINDING_CHANGED'});
     expect(calls.some(args=>args[2]==='create'||args[2]==='start')).toBe(false);
   }
 });
 it.skipIf(process.platform!=='win32')('snapshots approved launch settings and proof metadata at construction',async()=>{
   const f=await fixture(),calls:string[][]=[];
   const configuration=approvedConfiguration(f.dockerPath,f.dockerSha256);
   const proof={
     platformProofRef:PROOF_REF,platform:'win32',status:'PASS' as const,recordedAt:'2026-11-30T00:00:00.000Z',
     backendId:'windows-docker-container-v1',backendConfigurationSha256:windowsContainerConfigurationSha256(configuration),
     backendSourceBlobSha:SOURCE_SHA,proofScriptBlobSha:PROOF_SHA,
   };
   const options=backendOptions(f,{approvedConfiguration:configuration,proof,stagingRoot:f.staging,runner:fakeDocker(calls)});
   const backend=createWindowsContainerBackend({...options,stagingRoot:f.staging});
   (options as {isolation:string}).isolation='process';
   (options as {dockerPath:string}).dockerPath=join(f.root,'replacement-docker.exe');
   configuration.isolation='process';
   (proof as {status:string}).status='FAIL';
   await new Promise(resolve=>setTimeout(resolve,10));
   const process=await backend.launchObserved(request(f));
   await process.terminate();
   const create=calls.find(args=>args[2]==='create')!;
   expect(create).toContain('hyperv');
   expect(create).not.toContain('process');
   expect(hasCurrentPlatformProof(backend)).toBe(true);
   expect(Object.isFrozen(backend)).toBe(true);
   expect(()=>{(backend as {proof:unknown}).proof=null;}).toThrow(TypeError);
 });
});
