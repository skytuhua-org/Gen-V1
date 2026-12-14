import {link,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {describe,expect,it} from 'vitest';
import {createWindowsContainerBackend,windowsContainerConfigurationSha256} from '../packages/core/windows-container-backend.ts';
import {hasCurrentPlatformProof} from '../packages/core/execution-policy.ts';
import {approvedConfiguration,backendFixture as fixture,backendOptions,baseOptions,fakeDocker,IMAGE_ID,ok,PROOF_REF,PROOF_SHA,request,SERVER_VERSION,SOURCE_SHA} from './fixtures/windows-container-backend.ts';
import { sha256Hex } from '../packages/core/hash.ts';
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
   const dockerPath=process.execPath,dockerSha256=sha256Hex(await readFile(dockerPath));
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
   // Mutations above are synchronous object writes; no settling window is needed.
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
