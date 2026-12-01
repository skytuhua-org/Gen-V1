import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {afterEach,describe,expect,it} from 'vitest';
import {createWindowsContainerBackend,runBackendCommand,type BackendCommandResult,type BackendCommandRunner,type WindowsContainerApprovedBackendConfiguration} from '../packages/core/windows-container-backend.ts';

const IMAGE='mcr.microsoft.com/windows/servercore@sha256:'+'a'.repeat(64);
const roots:string[]=[];
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true,maxRetries:5})));});
const IMAGE_ID='sha256:'+'b'.repeat(64);
const SERVER_VERSION='29.9.2';
function approvedConfiguration(dockerPath='C:/docker.exe',dockerCliSha256='e'.repeat(64),overrides:Partial<WindowsContainerApprovedBackendConfiguration>={}):WindowsContainerApprovedBackendConfiguration{
 return{backendId:'windows-docker-container-v1',dockerPath,dockerHost:'npipe:////./pipe/docker_m03',dockerCliSha256,serverVersion:SERVER_VERSION,daemonId:'daemon-test-id',imageReference:IMAGE,imageId:IMAGE_ID,isolation:'hyperv',backendSourceBlobSha:'c'.repeat(64),proofScriptBlobSha:'d'.repeat(64),platformProofRef:'unit-container-proof',...overrides};
}
const baseOptions={
 backendId:'windows-docker-container-v1',dockerPath:'C:/docker.exe',dockerHost:'npipe:////./pipe/docker_m03',imageReference:IMAGE,isolation:'hyperv' as const,installed:true,approved:true,proof:null,approvedConfiguration:approvedConfiguration(),
};
function ok(stdout=''):BackendCommandResult{return{exitCode:0,stdout:Buffer.from(stdout),stderr:Buffer.alloc(0),truncated:false,terminationConfirmed:true};}
function fakeDocker(calls:string[][]):BackendCommandRunner{
 return async(_file,args)=>{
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
 const root=await mkdtemp(join(tmpdir(),'windows-container-backend-runner-'));roots.push(root);
 const workspace=join(root,'workspace'),staging=join(root,'staging'),executable=join(root,'tool.exe');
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

describe('Windows container backend command settlement',()=>{
 it.skipIf(process.platform!=='win32')('rejects an unconfirmed timed-out start instead of claiming launch evidence',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='start')return{exitCode:124,stdout:Buffer.alloc(0),stderr:Buffer.alloc(0),truncated:true,terminationConfirmed:false};
    return base(file,args,options);
  }});
  await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'VERIFICATION_BACKEND_FAILED'});
  expect(calls.some(args=>args[2]==='rm'&&args.includes('--force'))).toBe(true);
 });
 it.skipIf(process.platform!=='win32')('fails cleanup when teardown absence cannot be confirmed',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='inspect'&&args.includes('{{.Id}}'))return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('daemon unavailable'),truncated:false};
    if(args[2]==='rm')return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('remove failed'),truncated:false};
    return base(file,args,options);
  }});
  const process=await backend.launchObserved(request(f));
  await expect(process.terminate()).rejects.toMatchObject({code:'CLEANUP_FAILED'});
 });
 it.skipIf(process.platform!=='win32')('allows cleanup retry after uncertain teardown while preserving owned identity',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);let failRemove=true;
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='inspect'&&args.includes('{{.Id}}')&&failRemove)return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('daemon unavailable'),truncated:false};
    if(args[2]==='rm'&&failRemove)return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('remove failed'),truncated:false};
    return base(file,args,options);
  }});
  const process=await backend.launchObserved(request(f));
  await expect(process.terminate()).rejects.toMatchObject({code:'CLEANUP_FAILED',details:{containerId:'a'.repeat(64)}});
  failRemove=false;
  await expect(process.terminate()).resolves.toBeUndefined();
 });
 it.skipIf(process.platform!=='win32')('preserves cleanup custody on daemon endpoint drift and allows same-daemon retry',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);let drift=false;
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='info'&&drift)return ok('replacement-daemon\n');
    return base(file,args,options);
  }});
  const process=await backend.launchObserved(request(f));
  drift=true;
  await expect(process.terminate()).rejects.toMatchObject({code:'CLEANUP_FAILED',details:{containerId:'a'.repeat(64)}});
  expect(calls.some(args=>args[2]==='rm')).toBe(false);
  drift=false;
  await expect(process.terminate()).resolves.toBeUndefined();
  expect(calls.some(args=>args[2]==='rm'&&args.includes('--force'))).toBe(true);
 });
 it.skipIf(process.platform!=='win32')('preserves cleanup custody when post-inspect daemon identity becomes ambiguous',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);let inspected=false,driftedOnce=false;
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='inspect'&&args.includes('{{.Id}}'))inspected=true;
    if(args[2]==='info'&&inspected&&!driftedOnce){driftedOnce=true;return{...ok('ambiguous-daemon\n'),terminationConfirmed:false};}
    return base(file,args,options);
  }});
  const process=await backend.launchObserved(request(f));
  await expect(process.terminate()).rejects.toMatchObject({code:'CLEANUP_FAILED',details:{containerId:'a'.repeat(64)}});
  expect(calls.some(args=>args[2]==='rm'&&args.includes('--force'))).toBe(true);
  await expect(process.terminate()).resolves.toBeUndefined();
 });
 it.skipIf(process.platform!=='win32')('does not treat uncertain inspection output as teardown absence',async()=>{
  for(const inspection of [
    {exitCode:1,terminationConfirmed:false},
    {exitCode:124,terminationConfirmed:true},
  ]){
    const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
    const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
      if(args[2]==='inspect'&&args.includes('{{.Id}}'))return{exitCode:inspection.exitCode,stdout:Buffer.alloc(0),stderr:Buffer.from('Error: No such container'),truncated:false,terminationConfirmed:inspection.terminationConfirmed};
      if(args[2]==='rm')return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('remove failed'),truncated:false};
      return base(file,args,options);
    }});
    const process=await backend.launchObserved(request(f));
    await expect(process.terminate()).rejects.toMatchObject({code:'CLEANUP_FAILED'});
  }
 });
 it.skipIf(process.platform!=='win32')('requires confirmed absence even when remove exits successfully',async()=>{
  for(const inspection of [
    {exitCode:0,stdout:Buffer.from('a'.repeat(64)+'\n'),stderr:Buffer.alloc(0),truncated:false,terminationConfirmed:true},
    {exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('Error: No such container'),truncated:true,terminationConfirmed:true},
    {exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('Error: No such container'),truncated:false},
    {exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('daemon unavailable'),truncated:false,terminationConfirmed:true},
  ]){
    const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
    const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
      if(args[2]==='inspect'&&args.includes('{{.Id}}'))return inspection;
      if(args[2]==='rm')return ok();
      return base(file,args,options);
    }});
    const process=await backend.launchObserved(request(f));
    await expect(process.terminate()).rejects.toMatchObject({code:'CLEANUP_FAILED',details:{containerId:'a'.repeat(64)}});
  }
 });
 it.skipIf(process.platform!=='win32')('fails closed when unknown-ID create-timeout teardown cannot be confirmed',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='create'){calls.push([...args]);return{exitCode:124,stdout:Buffer.alloc(0),stderr:Buffer.alloc(0),truncated:true,terminationConfirmed:false};}
    if(args[2]==='inspect'&&args.includes('{{.Id}}')){calls.push([...args]);return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('daemon unavailable'),truncated:false};}
    if(args[2]==='rm'){calls.push([...args]);return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('remove failed'),truncated:false};}
    return base(file,args,options);
  }});
  await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'CLEANUP_FAILED',details:{launchErrorCode:'VERIFICATION_BACKEND_FAILED'}});
  expect(calls.some(args=>args[2]==='rm'&&args.some(value=>value.startsWith('gen-m03-')))).toBe(true);
  expect(calls.some(args=>args[2]==='inspect'&&args.includes('{{.Id}}'))).toBe(true);
 });
 it.skipIf(process.platform!=='win32')('propagates cleanup uncertainty after a known-ID launch failure',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='start')return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('start failed'),truncated:false};
    if(args[2]==='inspect'&&args.includes('{{.Id}}'))return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('daemon unavailable'),truncated:false};
    if(args[2]==='rm')return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('remove failed'),truncated:false};
    return base(file,args,options);
  }});
  await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'CLEANUP_FAILED',details:{launchErrorCode:'VERIFICATION_BACKEND_FAILED'}});
 });
 it.skipIf(process.platform!=='win32')('bounds timeout settlement and reports unconfirmed termination',async()=>{
  let pid=0;
  const result=await runBackendCommand(process.execPath,['-e','setInterval(()=>{},1000)'],{timeoutMs:20,settlementTimeoutMs:20,terminateTree:value=>{pid=value;}});
  expect(result.exitCode).toBe(124);
  expect(result.terminationConfirmed).toBe(false);
  expect(pid).toBeGreaterThan(0);
  spawnSync('taskkill',['/pid',String(pid),'/t','/f'],{stdio:'ignore'});
 });
 it.skipIf(process.platform!=='win32')('ordinary timeout termination is confirmed without an unhandled error',async()=>{
  const result=await runBackendCommand(process.execPath,['-e','setInterval(()=>{},1000)'],{timeoutMs:20});
  expect(result.exitCode).toBe(124);
  expect(result.terminationConfirmed).toBe(true);
 });
});
