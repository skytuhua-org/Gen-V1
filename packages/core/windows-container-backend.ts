import {spawn,type ChildProcess} from 'node:child_process';
import {copyFile,mkdir,rm,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {basename,join,resolve,win32} from 'node:path';
import {HarnessError} from '../contracts/index.ts';
import type {ApprovedLaunch,ExecutionBackend} from './execution-policy.ts';
import type {ObservedVerificationBackend} from './verification-executor-binding.ts';
import type {LaunchedProcess} from './project-verification.ts';
import {canonical,fileSha256,inside} from './security.ts';
import {MAX_COMMAND_BYTES,backendError,runBackendCommand,text} from './windows-container-command.ts';
import {assertApprovedConfiguration,assertImageReference,assertProofCustody,dockerPipeHost,probeWindowsDockerBackend,windowsContainerConfigurationSha256,type WindowsContainerBackendOptions} from './windows-container-evidence.ts';
import {assertSingleLinkMountTree,assertSingleLinkMounts,pathExistsDirectory,type MountSpec} from './windows-container-mounts.ts';

export {runBackendCommand,type BackendCommandResult,type BackendCommandRunner} from './windows-container-command.ts';
export {parseDockerServerEvidence,probeWindowsDockerBackend,windowsContainerConfigurationSha256,type WindowsContainerApprovedBackendConfiguration,type WindowsContainerBackendOptions} from './windows-container-evidence.ts';

/** Windows Docker container execution backend. This is a separately named
 * container boundary, not native restricted-token proof. The backend never
 * self-approves: installed/approved/proof are operator/source-lock inputs, and
 * network allowlists fail closed until a separately proven filter exists. */

/** Interactive confined process channel exposed by backends that can bind a
 * long-lived worker to private host-created byte pipes. Exit reporting is
 * separate from cleanup: terminate resolves true only when backend-owned
 * teardown was confirmed. */
export interface InteractiveBackendProcess{
 stdin:NodeJS.WritableStream;
 stdout:NodeJS.ReadableStream;
 stderr:NodeJS.ReadableStream;
 onExit(handler:(exit:{code:number|null;signal:string|null})=>void):void;
 terminate():Promise<boolean>;
}
export interface InteractiveExecutionBackend extends ExecutionBackend{
 launchInteractive(request:ApprovedLaunch&{environment:Readonly<Record<string,string>>}):Promise<InteractiveBackendProcess>;
}

const MAX_LOG_BYTES=1024*1024;
const WINDOWS_ABSOLUTE=/^(?:[a-zA-Z]:[\\/]|\\\\)/;

function pause(ms:number):Promise<void>{return new Promise(resolve=>setTimeout(resolve,ms));}
function isWindowsAbsolute(value:string):boolean{return WINDOWS_ABSOLUTE.test(value);}
function normalizeContainerPath(value:string):string{return value.replaceAll('/','\\');}
function containerJoin(...parts:string[]):string{return normalizeContainerPath(win32.join(...parts));}
function quoteSafeName(value:string):string{
  if(!/^[a-zA-Z0-9_.-]{1,120}$/.test(value))backendError('INVALID_INPUT','Container object name is invalid.');
  return value;
}

interface PreparedLaunch{
  containerId:string;
  pid:number;
  interactiveProcess?:ChildProcess;
  cleanup:()=>Promise<void>;
  waitForExit:()=>Promise<number|null>;
  readLog:()=>Promise<{text:string;truncated:boolean}>;
  listPids:()=>Promise<number[]>;
}

export function createWindowsContainerBackend(options:WindowsContainerBackendOptions):ObservedVerificationBackend&InteractiveExecutionBackend{
  const runner=options.runner??runBackendCommand;
  const dockerHost=dockerPipeHost(options.dockerHost);assertImageReference(options.imageReference);
  if(options.backendId!=='windows-docker-container-v1')backendError('INVALID_INPUT','The backend id must exactly name the Windows Docker container backend.');
  if(!resolve(options.stagingRoot))backendError('INVALID_INPUT','The container staging root is invalid.');
  const approvedConfiguration=assertApprovedConfiguration(options);
  const configurationSha256=windowsContainerConfigurationSha256(approvedConfiguration);
  const dockerPath=approvedConfiguration.dockerPath,imageReference=approvedConfiguration.imageReference,isolation=approvedConfiguration.isolation,stagingRoot=options.stagingRoot;
  const proof=options.proof?Object.freeze({...options.proof}):null;
  if(proof)assertProofCustody(proof,approvedConfiguration,configurationSha256);
  const docker=(args:readonly string[],limitBytes=MAX_COMMAND_BYTES,timeoutMs=30_000)=>runner(dockerPath,['-H',dockerHost,...args],{limitBytes,timeoutMs});
  const assertObservedConfiguration=async():Promise<void>=>{
    const observed=await probeWindowsDockerBackend({dockerPath,dockerHost,imageReference,runner});
    const mismatches=[
      ['dockerCliSha256',observed.dockerCliSha256,approvedConfiguration.dockerCliSha256],
      ['serverVersion',observed.serverVersion,approvedConfiguration.serverVersion],
      ['daemonId',observed.daemonId,approvedConfiguration.daemonId],
      ['imageId',observed.imageId,approvedConfiguration.imageId],
    ].filter(([,observedValue,approvedValue])=>observedValue!==approvedValue).map(([field])=>field);
    if(!observed.installed||observed.osType!=='windows')mismatches.push('installedWindowsBackend');
    if(mismatches.length)backendError('EXECUTION_BINDING_CHANGED','Observed Docker backend configuration does not match the operator-approved configuration: '+mismatches.join(','));
  };

  async function prepareMount(hostPath:string,containerPath:string,writable:boolean,kind:MountSpec['kind'],mounts:MountSpec[]):Promise<MountSpec>{
    const canonicalPath=await canonical(hostPath);
    if(!await pathExistsDirectory(canonicalPath))backendError('CAPABILITY_DENIED','A declared execution root is unavailable.');
    if(mounts.some(mount=>mount.containerPath===containerPath))backendError('INVALID_INPUT','Container mount collision.');
    const existing=mounts.find(mount=>resolve(mount.hostPath)===resolve(canonicalPath));
    if(existing){
      if(!existing.writable&&writable){existing.writable=true;existing.kind='write';}
      return existing;
    }
    await assertSingleLinkMountTree(canonicalPath);
    const mount={hostPath:canonicalPath,containerPath,writable,kind};
    mounts.push(mount);
    return mount;
  }

  function translatePath(value:string,mounts:readonly MountSpec[]):string|null{
    if(!isWindowsAbsolute(value))return null;
    let candidate:string;
    try{candidate=resolve(value);}catch{return null;}
    const ordered=[...mounts].sort((a,b)=>b.hostPath.length-a.hostPath.length);
    for(const mount of ordered){
      if(inside(mount.hostPath,candidate)||resolve(mount.hostPath)===candidate){
        const relative=win32.relative(mount.hostPath,candidate);
        return relative?containerJoin(mount.containerPath,relative):mount.containerPath;
      }
    }
    return null;
  }

  async function launchContainer(request:ApprovedLaunch&{
    environment:Readonly<Record<string,string>>;
    timeoutMs:number;
    signal:AbortSignal;
    assertCurrent:()=>void;
    interactive?:boolean;
  }):Promise<PreparedLaunch>{
    if(process.platform!=='win32')backendError('UNSUPPORTED_BACKEND','The Windows container backend only runs on win32.');
    if(request.networkPolicy.mode!=='none')backendError('UNSUPPORTED_BACKEND','The Windows container proof covers only networkPolicy=none; allowlist filtering is not certified.');
    if(request.signal.aborted)backendError('CANCELLED','Verification was cancelled.');
    if(request.readRoots.length+request.writeRoots.length>64||request.argv.length>64)backendError('RESOURCE_LIMIT','Execution root or argv limits exceeded.');
    const launchId=`m03-${randomUUID().replaceAll('-','')}`;
    const staging=join(stagingRoot,launchId),payload=join(staging,'payload');
    const name=quoteSafeName(`gen-${launchId}`);
    let containerId:string|null=null,stagingOwned=false,createAttempted=false;
    const originalDaemonId=approvedConfiguration.daemonId;
    const confirmedOriginalDaemon=async():Promise<boolean>=>{
      const info=await docker(['info','--format','{{.ID}}'],MAX_COMMAND_BYTES,5_000);
      return info.exitCode===0&&!info.truncated&&info.terminationConfirmed===true&&text(info.stdout)===originalDaemonId;
    };
    const cleanup=async()=>{
      if(containerId||createAttempted){
        const target=containerId??name;
        const failure=(message:string)=>new HarnessError('CLEANUP_FAILED',message,{containerName:name,containerId});
        // Separate Docker CLI invocations cannot atomically prove endpoint
        // continuity. These checks fail closed on observable daemon drift or
        // ambiguous identity before/after teardown; continuity inside the
        // small intervals between invocations remains an explicit operational
        // assumption, not proof.
        if(!await confirmedOriginalDaemon())throw failure('Docker daemon identity changed or could not be confirmed before teardown.');
        await docker(['rm','--force',target]);
        const inspect=await docker(['inspect','--format','{{.Id}}',target],MAX_COMMAND_BYTES,5_000);
        if(!await confirmedOriginalDaemon())throw failure('Docker daemon identity changed or could not be confirmed after teardown.');
        if(inspect.exitCode===0)throw failure('Docker container teardown failed.');
        const inspectOutput=(inspect.stdout.toString('utf8')+inspect.stderr.toString('utf8')).toLowerCase();
        // A successful rm exit is not teardown evidence by itself. Only a
        // complete, untruncated, confirmed negative inspection on the original
        // daemon proves absence; daemon or transport ambiguity retains the
        // owned identity for retry.
        if(inspect.exitCode===124||inspect.truncated||inspect.terminationConfirmed!==true||!/no such (container|object)/.test(inspectOutput))throw failure('Docker container teardown could not be confirmed.');
        containerId=null;
      }
      if(stagingOwned){
        try{await rm(staging,{recursive:true,force:true});}catch{throw new HarnessError('CLEANUP_FAILED','Docker container staging cleanup failed.',{containerName:name,containerId});}
      }
      stagingOwned=false;
    };
    try{
      await mkdir(payload,{recursive:true});stagingOwned=true;
      const mounts:MountSpec[]=[];
      const readMounts:MountSpec[]=[];const writeMounts:MountSpec[]=[];
      for(let index=0;index<request.readRoots.length;index++)
        readMounts.push(await prepareMount(request.readRoots[index]!,containerJoin('C:\\m03','read'+index),false,'read',mounts));
      for(let index=0;index<request.writeRoots.length;index++)
        writeMounts.push(await prepareMount(request.writeRoots[index]!,containerJoin('C:\\m03','write'+index),true,'write',mounts));
      const allMounts=[...writeMounts,...readMounts];
      const requestCwd=await canonical(request.cwd),requestExecutable=await canonical(request.executable);
      const cwd=translatePath(requestCwd,allMounts);
      if(!cwd)backendError('CAPABILITY_DENIED','The launch working directory is outside the declared execution roots.');
      let executableContainer=translatePath(requestExecutable,allMounts);
      if(!executableContainer){
        const executableName=basename(request.executable);
        if(!/^[a-zA-Z0-9_. -]{1,160}$/.test(executableName))backendError('INVALID_INPUT','Executable name cannot be represented in the container payload.');
        const staged=join(payload,executableName);
        await copyFile(requestExecutable,staged);
        if(await fileSha256(staged)!==request.executableSha256)backendError('EXECUTION_BINDING_CHANGED','The staged executable bytes do not match the approved digest.');
        const payloadMount=await prepareMount(payload,containerJoin('C:\\m03','payload'),false,'payload',mounts);
        executableContainer=containerJoin(payloadMount.containerPath,executableName);
      }
      const argv:string[]=[];
      for(const value of request.argv){
        if(value.length>4096||value.includes('\0'))backendError('INVALID_INPUT','Launch argv is invalid.');
        let translated:string|null=null;
        if(isWindowsAbsolute(value)){
          let candidate=value;
          try{candidate=await canonical(value);}catch{/* nonexistent output paths are translated syntactically */}
          translated=translatePath(candidate,allMounts);
        }
        argv.push(translated??value);
      }
      const envFile=join(staging,'environment.txt');
      const envLines=Object.entries(request.environment).map(([name,value])=>{
        if(!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)||value.includes('\0')||value.includes('\r')||value.includes('\n'))backendError('INVALID_INPUT','Container environment is invalid.');
        return `${name}=${value}`;
      });
      await writeFile(envFile,envLines.join('\n'),{encoding:'utf8',mode:0o600});
      const args=['create','--name',name,'--isolation',isolation,...(request.interactive?['--interactive']:[]),'--network','none','--workdir',cwd,'--env-file',envFile];
      for(const mount of mounts)args.push('--volume',`${mount.hostPath}:${mount.containerPath}:${mount.writable?'rw':'ro'}`);
      args.push(imageReference,executableContainer,...argv);
      request.assertCurrent();
      if(request.signal.aborted)backendError('CANCELLED','Verification was cancelled.');
      await assertObservedConfiguration();
      // The first scan happens while each root is admitted. Repeat it after
      // the asynchronous backend probe so a hardlink introduced during that
      // probe fails closed before the container is created.
      await assertSingleLinkMounts(mounts);
      request.assertCurrent();
      if(request.signal.aborted)backendError('CANCELLED','Verification was cancelled.');
      createAttempted=true;
      const create=await docker(args,MAX_COMMAND_BYTES,5_000);
      if(create.exitCode===0)containerId=text(create.stdout);
      else if(create.exitCode===124&&create.terminationConfirmed!==false){
        for(let attempt=0;attempt<20&&containerId===null;attempt++){
          const created=await docker(['inspect','--format','{{.Id}}',name],MAX_COMMAND_BYTES,5_000);
          if(created.exitCode===0)containerId=text(created.stdout);
          else await pause(250);
        }
      }
      if(containerId===null)backendError('VERIFICATION_BACKEND_FAILED','Docker container create failed.');
      if(!/^[a-f0-9]{64}$/.test(containerId))backendError('INVALID_PROCESS_EVIDENCE','Docker did not return a container identity.');
      const id=containerId;
      // A created container has not entered the confined workload yet.
      // Recheck the exact Docker CLI/daemon/image custody after create and
      // before start. As with cleanup, separate CLI invocations cannot make
      // endpoint continuity atomic; observable drift fails closed.
      await assertObservedConfiguration();
      // The configuration probe is asynchronous, so the final mount scan must
      // follow it. Only synchronous request/cancellation checks remain before
      // the start invocation.
      await assertSingleLinkMounts(mounts);
      request.assertCurrent();
      if(request.signal.aborted)backendError('CANCELLED','Verification was cancelled.');
      let interactiveProcess:ChildProcess|undefined;
      if(request.interactive){
        // `docker start --attach --interactive` atomically starts the confined
        // process with its stdin/stdout/stderr endpoints already attached. A
        // separate start followed by attach races worker startup: the worker
        // can observe stdin EOF and exit before the host pipe exists.
        interactiveProcess=spawn(dockerPath,['-H',dockerHost,'start','--attach','--interactive',id],{stdio:['pipe','pipe','pipe'],windowsHide:true});
        // Spawn errors are asynchronous; keep ownership here so validation can fail
        // closed and clean the created container instead of crashing the host.
        interactiveProcess.once('error',()=>{});
      }else{
        const started=await docker(['start',id],MAX_COMMAND_BYTES,3_000);
        if(started.exitCode!==0){
          const state=await docker(['inspect','--format','{{.State.Status}}',id]);
          const status=text(state.stdout);
          if(started.exitCode!==124||started.terminationConfirmed===false||state.exitCode!==0||!['running','exited'].includes(status))backendError('VERIFICATION_BACKEND_FAILED','Docker container start failed.');
        }
      }
      let pid=Number.NaN;
      for(let attempt=0;attempt<100;attempt++){
        const inspect=await docker(['inspect','--format','{{.State.Pid}}',id],MAX_COMMAND_BYTES,5_000);
        pid=inspect.exitCode===0?Number.parseInt(text(inspect.stdout),10):Number.NaN;
        if(Number.isSafeInteger(pid)&&pid>0)break;
        if(!request.interactive||interactiveProcess?.exitCode!==null)break;
        await pause(50);
      }
      // Docker erases State.Pid after a short-lived container exits. Failing
      // closed is intentional: the backend cannot truthfully reconstruct host
      // process identity, so proof payloads must remain observable long enough
      // for this inspection.
      if(!Number.isSafeInteger(pid)||pid<=0)backendError('INVALID_PROCESS_EVIDENCE','Docker did not expose a positive host process identity.');
      return{
        containerId,pid,interactiveProcess,cleanup,
        waitForExit:async()=>{
          const result=await docker(['wait',id],MAX_COMMAND_BYTES,Math.max(30_000,request.timeoutMs+5_000));
          if(result.exitCode!==0)backendError('VERIFICATION_BACKEND_FAILED','Docker wait failed.');
          const exit=Number.parseInt(text(result.stdout),10);
          return Number.isInteger(exit)?exit:null;
        },
        readLog:async()=>{
          const result=await docker(['logs',id],MAX_LOG_BYTES);
          if(result.exitCode!==0&&!result.truncated)backendError('VERIFICATION_BACKEND_FAILED','Docker log collection failed.');
          const combined=Buffer.concat([result.stdout,result.stderr]);
          return{text:new TextDecoder('utf-8').decode(combined),truncated:result.truncated||combined.length>=MAX_LOG_BYTES};
        },
        listPids:async()=>{
          // Hyper-V guests do not expose their child processes as host PIDs;
          // the host-side root identity is the only truthful host process
          // identity there. Process-isolated containers use host PIDs and
          // docker top reports them in its second column.
          if(isolation==='hyperv')return[pid];
          const result=await docker(['top',id],MAX_COMMAND_BYTES,30_000);
          if(result.exitCode!==0)backendError('INVALID_PROCESS_EVIDENCE','Docker process-tree observation failed.');
          const lines=text(result.stdout).split(/\r?\n/).slice(1);
          const pids=lines.map(line=>Number.parseInt(line.trim().split(/\s+/)[1]??'',10)).filter(Number.isSafeInteger).filter(value=>value>0);
          return[...new Set([pid,...pids])];
        },
      };
    }catch(error){
      let cleanupFailure:unknown=null;
      try{await cleanup();}catch(failure){cleanupFailure=failure;}
      if(cleanupFailure){
        const cleanupDetails=cleanupFailure instanceof HarnessError&&cleanupFailure.details&&typeof cleanupFailure.details==='object'?cleanupFailure.details:{};
        throw new HarnessError('CLEANUP_FAILED','Docker container cleanup could not be confirmed after launch failure.',{...cleanupDetails,launchErrorCode:error instanceof HarnessError?error.code:'UNKNOWN'});
      }
      throw error;
    }
  }

  async function launchObserved(request:ApprovedLaunch&{
    environment:Readonly<Record<string,string>>;timeoutMs:number;
    rootIdentities:readonly unknown[];executableIdentity:{dev:string;ino:string};
    signal:AbortSignal;assertCurrent:()=>void;
  }):Promise<LaunchedProcess>{
    void request.rootIdentities;void request.executableIdentity;
    const prepared=await launchContainer(request);
    let terminated:Promise<void>|undefined;
    const wait=(async()=>{
      try{
        const exitCode=await prepared.waitForExit();
        return{exitCode,termination:'NONE' as const};
      }catch(error){
        if(request.signal.aborted)return{exitCode:null,termination:'CANCELLED' as const};
        throw error;
      }
    })();
    void wait.catch(()=>{});
    return{
      pid:prepared.pid,
      identityToken:`windows-container:${prepared.containerId}`,
      tree:prepared.listPids,
      wait:()=>wait,
      terminate:()=>terminated??=(async()=>{
        try{await prepared.cleanup();}catch(error){terminated=undefined;throw error;}
      })(),
      log:prepared.readLog,
    };
  }

  async function launchInteractive(request:ApprovedLaunch&{
    environment:Readonly<Record<string,string>>;
  }):Promise<InteractiveBackendProcess>{
    const prepared=await launchContainer({...request,interactive:true,timeoutMs:600_000,signal:new AbortController().signal,assertCurrent:()=>{}});
    // `docker start --attach --interactive` owns the confined container's
    // byte-pipe endpoint. It is not a shell and receives no host working
    // directory, environment or account handle. The CLI endpoint itself is
    // re-pinned immediately after startup evidence is observed. Post-start
    // validation happens before ownership crosses the API boundary, so a
    // mismatch or missing pipe must still tear down the confined container.
    let attach:ChildProcess|undefined;
    try{
      await assertObservedConfiguration();
      attach=prepared.interactiveProcess;
      if(!attach?.stdin||!attach.stdout||!attach.stderr)backendError('VERIFICATION_BACKEND_FAILED','Docker did not expose interactive container pipes.');
    }catch(error){
      let cleanupFailure:unknown=null;
      try{await prepared.cleanup();}catch(failure){cleanupFailure=failure;}
      if(cleanupFailure)throw new HarnessError('CLEANUP_FAILED','Docker container cleanup could not be confirmed after interactive launch validation failed.',{launchErrorCode:error instanceof HarnessError?error.code:'UNKNOWN'});
      throw error;
    }
    const stdin=attach.stdin,stdout=attach.stdout,stderr=attach.stderr;
    stderr.on('data',()=>{});
    const exitHandlers:((exit:{code:number|null;signal:string|null})=>void)[]=[];
    let exit:{code:number|null;signal:string|null}|null=null;
    let cleanupPromise:Promise<boolean>|undefined;
    const cleanup=()=>cleanupPromise??=prepared.cleanup().then(()=>true).catch(()=>false);
    const finish=(attachCode:number|null,attachSignal:string|null)=>{
      if(exit)return;
      exit={code:attachSignal?null:attachCode,signal:attachSignal};
      void cleanup();
      for(const handler of exitHandlers.splice(0))handler(exit);
    };
    attach.once('error',()=>finish(null,null));
    attach.once('exit',(code,signal)=>finish(code,signal));
    return{
      stdin,stdout,stderr,
      onExit(handler){
        if(exit)queueMicrotask(()=>handler(exit!));
        else exitHandlers.push(handler);
      },
      terminate:async()=>{
        if(!exit){try{attach.kill();}catch{/* Docker removal below is authoritative. */}}
        return cleanup();
      },
    };
  }

  const backend:ObservedVerificationBackend&InteractiveExecutionBackend={
    backendId:options.backendId,
    platform:'win32',
    installed:options.installed===true,
    approved:options.approved===true,
    proof,
    configurationDigest:configurationSha256,
    launch:async request=>{
      const controller=new AbortController();
      const process=await launchObserved({...request,environment:{},timeoutMs:600_000,rootIdentities:[],executableIdentity:{dev:'',ino:''},signal:controller.signal,assertCurrent:()=>{}});
      return{id:`windows-container-${process.pid}`,terminate:process.terminate};
    },
    launchObserved,
    launchInteractive,
  };
  return Object.freeze(backend);
}

export type {ExecutionBackend};
