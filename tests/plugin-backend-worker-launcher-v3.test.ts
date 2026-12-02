import {PassThrough} from 'node:stream';
import {describe,expect,it} from 'vitest';
import {WORKER_PROTOCOL_VERSION,type WorkerFrameV1} from '../packages/contracts/plugin-worker.ts';
import type {ApprovedLaunch,ExecutionBackend,PlatformProof} from '../packages/core/execution-policy.ts';
import type {InteractiveBackendProcess} from '../packages/core/windows-container-backend.ts';
import {IsolatedWorkerSession,createBackendWorkerLauncher,encodeWorkerFrame,WorkerFrameDecoder} from '../packages/plugins/isolated-host.ts';

const baseBackend=(interactive?:(request:ApprovedLaunch&{environment:Readonly<Record<string,string>>})=>Promise<InteractiveBackendProcess>):ExecutionBackend&{launchInteractive?:typeof interactive}=>({
 backendId:'windows-docker-container-v1',platform:'win32',installed:true,approved:true,
 proof:{platformProofRef:'proof',platform:'win32',status:'PASS',recordedAt:new Date().toISOString()} satisfies PlatformProof,
 configurationDigest:'0'.repeat(64),
 launch:async()=>{throw new Error('batch launch is not the worker lane')},
 ...(interactive?{launchInteractive:interactive}:{}),
});

describe('M13 backend-bound worker launcher',()=>{
 it('returns no launcher for a backend without interactive confined pipes',()=>{
  expect(createBackendWorkerLauncher({backend:baseBackend(undefined),entryPath:'C:/host/dist/plugin-worker/worker-entry.mjs',genVersion:'0.6.5'})).toBeUndefined();
  expect(createBackendWorkerLauncher({backend:{...baseBackend(undefined),backendId:'other-backend'},entryPath:'C:/host/dist/plugin-worker/worker-entry.mjs',genVersion:'0.6.5'})).toBeUndefined();
 });

 it('binds the exact package, runtime, private data roots and bounded container environment',async()=>{
  const stdin=new PassThrough(),stdout=new PassThrough(),stderr=new PassThrough();
  let launchRequest:(ApprovedLaunch&{environment:Readonly<Record<string,string>>})|undefined;
  let exitHandler:((exit:{code:number|null;signal:string|null})=>void)|undefined;
  const workerProcess:InteractiveBackendProcess={stdin,stdout,stderr,onExit(handler){exitHandler=handler},terminate:async()=>{exitHandler?.({code:0,signal:null});return true}};
  const backend=baseBackend(async request=>{launchRequest=request;return workerProcess});
  const entry='C:/host/dist/plugin-worker/worker-entry.mjs';
  const launcher=createBackendWorkerLauncher({backend,entryPath:entry,genVersion:'0.6.5',executable:process.execPath});
  expect(launcher).toBeDefined();
  const transport=await launcher!.launch({packageDir:'C:/plugins/sample/1.0.0',dataDir:'C:/plugins/data/sample',generation:4,env:{}});
  expect(launchRequest).toMatchObject({
   profileId:'ISOLATED_EXTENSION_NO_NETWORK',profileVersion:1,executable:process.execPath,
   argv:[entry,'C:/plugins/sample/1.0.0','C:/plugins/data/sample','0.6.5'],cwd:'C:/plugins/data/sample',
   readRoots:['C:/plugins/sample/1.0.0','C:/host/dist/plugin-worker'],writeRoots:['C:/plugins/data/sample'],
   networkPolicy:{mode:'none'},secretRefs:[],
  });
  expect(launchRequest?.environment.PATH).toBe('C:/Windows/System32;C:/Windows');
  expect(launchRequest?.environment.USERPROFILE).toBeUndefined();
  expect(launchRequest?.environment.APPDATA).toBeUndefined();

  const decoder=new WorkerFrameDecoder();
  stdin.on('data',chunk=>{
   for(const frame of decoder.push(chunk)){
    if(frame.kind==='HELLO')stdout.write(encodeWorkerFrame({protocolVersion:WORKER_PROTOCOL_VERSION,requestId:0,generation:4,kind:'READY',payload:{nonce:(frame.payload as {nonce:string}).nonce,pluginId:'sample-ext',version:'1.0.0',packageDigest:'a'.repeat(64),operations:['echo']}}));
    if(frame.kind==='REQUEST')stdout.write(encodeWorkerFrame({protocolVersion:WORKER_PROTOCOL_VERSION,requestId:frame.requestId,generation:4,kind:'RESPONSE',payload:{ok:true,value:{echoed:true}}}));
    if(frame.kind==='SHUTDOWN')exitHandler?.({code:0,signal:null});
   }
  });
  const {session}=await IsolatedWorkerSession.connect(transport,{pluginId:'sample-ext',packageDigest:'a'.repeat(64),dataNamespace:'sample-ext',generation:4},1_000);
  await expect(session.request('echo',{ok:true})).resolves.toEqual({echoed:true});
  await expect(session.shutdown(100)).resolves.toBe('stopped');
 });
});
