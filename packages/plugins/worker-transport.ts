import {spawn,type ChildProcess} from 'node:child_process';
import {dirname} from 'node:path';
import {HarnessError} from '../contracts/index.ts';
import {digestFileSha256,type ExecutionBackend} from '../core/execution-policy.ts';
import type {InteractiveBackendProcess,InteractiveExecutionBackend} from '../core/windows-container-backend.ts';
import {canonical,inside} from '../core/security.ts';
import {windowsSystemTool} from '../capabilities/windows-system-tools.ts';
import type {WorkerFrameV1} from '../contracts/plugin-worker.ts';
import {WorkerFrameDecoder,encodeWorkerFrame} from './worker-frame.ts';

/* ------------------------------------------------------------------ */
/* WorkerTransport — the owned channel to one worker process tree.       */
/* onFrame/onExit REPLACE the current handler. A production transport is  */
/* created by the proven backend's confined launch over host-created      */
/* pipes; terminate() kills the exact owned process tree and reports      */
/* whether termination was confirmed.                                   */
/* ------------------------------------------------------------------ */

/** How a worker process ended: its exit code or terminating signal, either
 * possibly null. */
/** `cleanupConfirmed:false` marks an exit whose owned-process cleanup the
 * transport could not confirm; callers must still treat cleanup as pending. */
export interface WorkerExit{code:number|null;signal:string|null;cleanupConfirmed?:false}
/** The owned channel to one worker process tree. `onFrame`/`onExit` REPLACE
 * the current handler. */
export interface WorkerTransport{
 /** Write one frame to the worker; throws once the worker has exited. */
 send(frame:WorkerFrameV1):void;
 /** Replace the frame handler. */
 onFrame(handler:(frame:WorkerFrameV1)=>void):void;
 /** Replace the exit handler; invoked immediately if the exit already happened. */
 onExit(handler:(exit:WorkerExit)=>void):void;
 /** Kill the exact owned process tree. Resolves true only when termination
  * is confirmed; false means cleanup is uncertain. */
 terminate():Promise<boolean>;
}

/** Everything a launcher needs to start one generation: the verified package
 * directory, the plug-in's private data directory and the generation it runs
 * under. */
interface WorkerLaunchSpec{
 packageDir:string;dataDir:string;generation:number;
 /** Child environment built from the host allowlist, never process.env. */
 env:Record<string,string|undefined>;
}
/** Starts one worker generation on an owned transport; the returned transport
 * is the only channel the session ever uses. */
export interface WorkerLauncher{launch(spec:WorkerLaunchSpec):Promise<WorkerTransport>}

const WORKER_TERMINATE_DEADLINE_MS=5_000;
const WORKER_TASKKILL_TIMEOUT_MS=3_000;

function terminateWindowsTree(pid:number,timeoutMs:number):Promise<boolean>{
 return new Promise<boolean>(resolve=>{
  const killer=spawn(windowsSystemTool('taskkill.exe'),['/pid',String(pid),'/T','/F'],{stdio:'ignore',windowsHide:true,shell:false});
  let done=false;
  const finish=(ok:boolean)=>{if(done)return;done=true;clearTimeout(timer);resolve(ok);};
  const timer=setTimeout(()=>{try{killer.kill('SIGKILL');}catch{/* already gone */}finish(false);},timeoutMs);
  timer.unref();
  killer.once('error',()=>finish(false));
  killer.once('close',code=>finish(code===0));
 });
}

/** Real private-pipe transport over a spawned child process' stdio. The pipes
 * are created by the host for exactly this child; nothing is shared. */
class PipeWorkerTransport implements WorkerTransport{
 private frameHandler:((frame:WorkerFrameV1)=>void)|undefined;
 private exitHandler:((exit:WorkerExit)=>void)|undefined;
 private exitInfo:WorkerExit|undefined;
 private readonly exited:Promise<WorkerExit>;
 constructor(private readonly child:ChildProcess){
  const decoder=new WorkerFrameDecoder();
  this.exited=new Promise<WorkerExit>(resolve=>this.child.once('exit',(code,signal)=>{this.exitInfo={code,signal};this.exitHandler?.(this.exitInfo);resolve(this.exitInfo);}));
  this.child.once('error',()=>{this.exitInfo??={code:null,signal:null};this.exitHandler?.(this.exitInfo);});
  this.child.stdout?.on('data',(chunk:Buffer)=>{
   let frames:WorkerFrameV1[];
   try{frames=decoder.push(chunk);}catch{void this.terminate();return;}
   for(const frame of frames)this.frameHandler?.(frame);
  });
  this.child.stdin?.on('error',()=>{});
 }
 send(frame:WorkerFrameV1):void{
  if(this.exitInfo)throw new HarnessError('WORKER_EXITED','The isolated extension exited.');
  this.child.stdin!.write(encodeWorkerFrame(frame));
 }
 onFrame(handler:(frame:WorkerFrameV1)=>void):void{this.frameHandler=handler;}
 onExit(handler:(exit:WorkerExit)=>void):void{this.exitHandler=handler;if(this.exitInfo)handler(this.exitInfo);}
 /** SIGKILL the exact owned process tree (process group on POSIX, tree on
  * Windows) and confirm the exit inside a bounded wait without blocking the event loop. */
 async terminate():Promise<boolean>{
  if(this.exitInfo)return true;
  try{
   if(this.child.pid){
    if(process.platform==='win32'){
     const stopped=await terminateWindowsTree(this.child.pid,WORKER_TASKKILL_TIMEOUT_MS);
     if(!stopped&&!this.exitInfo)this.child.kill('SIGKILL');
    }else process.kill(-this.child.pid,'SIGKILL');
   }else this.child.kill('SIGKILL');
  }catch{try{this.child.kill('SIGKILL');}catch{/* already gone */}}
  if(this.exitInfo)return true;
  let timer:ReturnType<typeof setTimeout>|undefined;
  await Promise.race([
   this.exited,
   new Promise<void>(resolve=>{timer=setTimeout(resolve,WORKER_TERMINATE_DEADLINE_MS);timer.unref();}),
  ]);
  clearTimeout(timer);
  return this.exitInfo!==undefined;
 }
}

/** Process-launch configuration for the development/test isolated-worker launcher. */
export interface SpawnWorkerOptions{
 /** Absolute path of packages/plugins/worker-entry.ts (or its built output). */
 entryPath:string;
 genVersion:string;
 execPath?:string;
 /** ESM loader URL (tsx) passed as --import when running the TypeScript entry. */
 importLoader?:string;
}
/** Development/test launcher: spawns the worker entry on private stdio pipes
 * with the allowlisted environment. Production confined launch binds the M03
 * backend's launch to the same WorkerTransport shape. */
export function createSpawnWorkerLauncher(options:SpawnWorkerOptions):WorkerLauncher{
 return{async launch(spec){
  const args=[...(options.importLoader?['--import',options.importLoader]:[]),options.entryPath,spec.packageDir,spec.dataDir,options.genVersion];
  // Discard private diagnostics without buffering or forwarding them in the host.
  const child=spawn(options.execPath??process.execPath,args,{cwd:spec.dataDir,env:spec.env,stdio:['pipe','pipe','ignore'],detached:process.platform!=='win32',windowsHide:true});
  return new PipeWorkerTransport(child);
 }};
}

/** WorkerFrameV1 transport over backend-owned interactive pipes. The byte
 * streams have the same privacy and schema boundary as direct child pipes;
 * process cleanup remains the backend's responsibility. */
class BackendPipeWorkerTransport implements WorkerTransport{
 private frameHandler:((frame:WorkerFrameV1)=>void)|undefined;
 private exitHandler:((exit:WorkerExit)=>void)|undefined;
 private exitInfo:WorkerExit|undefined;
 constructor(private readonly process:InteractiveBackendProcess){
  const decoder=new WorkerFrameDecoder();
  process.onExit(exit=>{this.exitInfo=exit;this.exitHandler?.(exit);});
  process.stdout.on('data',(chunk:Buffer)=>{
   let frames:WorkerFrameV1[];
   try{frames=decoder.push(chunk);}catch{void this.terminate();return;}
   for(const frame of frames)this.frameHandler?.(frame);
  });
  process.stdin.on('error',()=>{});
 }
 send(frame:WorkerFrameV1):void{
  if(this.exitInfo)throw new HarnessError('WORKER_EXITED','The isolated extension exited.');
  this.process.stdin.write(encodeWorkerFrame(frame));
 }
 onFrame(handler:(frame:WorkerFrameV1)=>void):void{this.frameHandler=handler;}
 onExit(handler:(exit:WorkerExit)=>void):void{this.exitHandler=handler;if(this.exitInfo)handler(this.exitInfo);}
 terminate():Promise<boolean>{return this.process.terminate();}
}

/** Production confined-launcher configuration. `entryPath` must be the plain
 * JavaScript worker bundle staged with the host runtime, not the TypeScript
 * source file. */
export interface BackendWorkerOptions{
 backend:ExecutionBackend;
 entryPath:string;
 genVersion:string;
 executable?:string;
}
const containerWorkerEnvironment=():Record<string,string>=>({
 // Docker's Windows env-file transport does not preserve backslash path
 // bytes reliably; forward slashes are accepted Win32 path separators here.
 SystemRoot:'C:/Windows',WINDIR:'C:/Windows',PATH:'C:/Windows/System32;C:/Windows',
 TEMP:'C:/m03/write0',TMP:'C:/m03/write0',
 GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',
});
const overlapKey=(path:string)=>process.platform==='win32'?path.toLowerCase():path;
export async function assertWritableNamespaceDisjoint(readRoots:readonly string[],writeRoots:readonly string[]):Promise<void>{
 const reads=await Promise.all(readRoots.map(path=>canonical(path)));
 const writes=await Promise.all(writeRoots.map(path=>canonical(path)));
 for(const read of reads)for(const write of writes){
  const readKey=overlapKey(read),writeKey=overlapKey(write);
  if(inside(readKey,writeKey)||inside(writeKey,readKey))throw new HarnessError('CAPABILITY_DENIED','The isolated extension writable data namespace overlaps a read-only package or runtime root.');
 }
}
/** Production launcher bound to the approved M03 Windows container backend.
 * Returns undefined for a backend that does not expose an interactive pipe
 * launch, so activation remains fail-closed instead of silently falling back
 * to direct spawn. The confined worker receives the exact package as a
 * read-only root, only its private data directory as a writable root and a
 * fixed nonsecret container environment — never process.env or host user
 * profile paths. */
export function createBackendWorkerLauncher(options:BackendWorkerOptions):WorkerLauncher|undefined{
 const backend=options.backend as ExecutionBackend&Partial<InteractiveExecutionBackend>;
 if(backend.backendId!=='windows-docker-container-v1'||typeof backend.launchInteractive!=='function')return undefined;
 return{async launch(spec){
  const executable=options.executable??process.execPath;
  const runtimeRoot=dirname(options.entryPath);
  await assertWritableNamespaceDisjoint([spec.packageDir,runtimeRoot],[spec.dataDir]);
  const launched=await backend.launchInteractive!({
   profileId:'ISOLATED_EXTENSION_NO_NETWORK',profileVersion:1,
   executable,executableSha256:await digestFileSha256(executable),executableIdentity:null,
   argv:[options.entryPath,spec.packageDir,spec.dataDir,options.genVersion],cwd:spec.dataDir,
   readRoots:[spec.packageDir,runtimeRoot],writeRoots:[spec.dataDir],rootIdentities:[],
   networkPolicy:{mode:'none'},secretRefs:[],
   environment:containerWorkerEnvironment(),
  });
  return new BackendPipeWorkerTransport(launched);
 }};
}
