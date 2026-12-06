import type { ApiErrorCode } from '../contracts/errors.ts';
import {spawn,type ChildProcess} from 'node:child_process';
import {copyFile,lstat,mkdir,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {basename,join,resolve,win32} from 'node:path';
import {HarnessError} from '../contracts/index.ts';
import type {ApprovedLaunch,ExecutionBackend,PlatformProof} from './execution-policy.ts';
import type {ObservedVerificationBackend} from './verification-executor-binding.ts';
import type {LaunchedProcess} from './project-verification.ts';
import {canonical,fileSha256,inside,stableJson} from './security.ts';
import {windowsSystemTool} from '../capabilities/windows-system-tools.ts';

/** Windows Docker container execution backend. This is a separately named
 * container boundary, not native restricted-token proof. The backend never
 * self-approves: installed/approved/proof are operator/source-lock inputs, and
 * network allowlists fail closed until a separately proven filter exists. */

export interface BackendCommandResult{exitCode:number;stdout:Buffer;stderr:Buffer;truncated:boolean;terminationConfirmed?:boolean}
export type BackendCommandRunner=(file:string,args:readonly string[],options?:{limitBytes?:number;timeoutMs?:number})=>Promise<BackendCommandResult>;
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
export interface WindowsContainerApprovedBackendConfiguration{
  backendId:'windows-docker-container-v1';
  dockerPath:string;
  dockerHost:string;
  dockerCliSha256:string;
  serverVersion:string;
  daemonId:string;
  imageReference:string;
  imageId:string;
  isolation:'process'|'hyperv';
  backendSourceBlobSha:string;
  proofScriptBlobSha:string;
  platformProofRef:string;
}

export interface WindowsContainerBackendOptions{
  backendId:string;
  dockerPath:string;
  dockerHost:string;
  imageReference:string;
  isolation:'process'|'hyperv';
  stagingRoot:string;
  installed:boolean;
  approved:boolean;
  proof:PlatformProof|null;
  approvedConfiguration:WindowsContainerApprovedBackendConfiguration;
  runner?:BackendCommandRunner;
}

const MAX_LOG_BYTES=1024*1024;
const MAX_COMMAND_BYTES=64*1024;
const WINDOWS_ABSOLUTE=/^(?:[a-zA-Z]:[\\/]|\\\\)/;
const MAX_MOUNT_SCAN_FILES=200_000;
const MAX_MOUNT_SCAN_DIRECTORIES=30_000;

function backendError(code:ApiErrorCode,message:string):never{throw new HarnessError(code,message);}
function text(value:Buffer):string{return value.toString('utf8').trim();}
function pause(ms:number):Promise<void>{return new Promise(resolve=>setTimeout(resolve,ms));}
function digestBytes(bytes:Buffer):string{return createHash('sha256').update(bytes).digest('hex');}
function dockerPipeHost(host:string):string{
  if(!host.startsWith('npipe:////./pipe/')||host.length>200||!/^[a-zA-Z0-9_.-]+$/.test(host.slice('npipe:////./pipe/'.length)))
    backendError('INVALID_INPUT','The Windows Docker host must be an explicit bounded named pipe.');
  return host;
}
function assertImageReference(reference:string):void{
  if(!/^[a-z0-9]+(?:[.-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+@sha256:[a-f0-9]{64}$/i.test(reference))
    backendError('INVALID_INPUT','The Windows container image must be pinned by digest.');
}
const SHA256=/^[a-f0-9]{64}$/i;
export function windowsContainerConfigurationSha256(configuration:WindowsContainerApprovedBackendConfiguration):string{
  return digestBytes(Buffer.from(stableJson(configuration),'utf8'));
}
function assertApprovedConfiguration(options:WindowsContainerBackendOptions):WindowsContainerApprovedBackendConfiguration{
  const configuration=options.approvedConfiguration;
  if(!configuration)backendError('INVALID_INPUT','Exact operator-approved backend configuration is required.');
  if(typeof configuration.dockerCliSha256!=='string'||!SHA256.test(configuration.dockerCliSha256))backendError('INVALID_INPUT','Approved backend configuration dockerCliSha256 must be a SHA-256 digest.');
  for(const [field,value] of Object.entries({backendSourceBlobSha:configuration.backendSourceBlobSha,proofScriptBlobSha:configuration.proofScriptBlobSha}))
    if(typeof value!=='string'||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value))backendError('INVALID_INPUT',`Approved backend configuration ${field} must be a Git object hash.`);
  if(typeof configuration.imageId!=='string'||!/^(?:sha256:)?[a-f0-9]{64}$/i.test(configuration.imageId))backendError('INVALID_INPUT','Approved backend configuration imageId must be a Docker image digest identity.');
  const mismatches=[
    ['backendId',configuration.backendId,options.backendId],
    ['dockerPath',configuration.dockerPath,options.dockerPath],
    ['dockerHost',configuration.dockerHost,options.dockerHost],
    ['imageReference',configuration.imageReference,options.imageReference],
    ['isolation',configuration.isolation,options.isolation],
  ].filter(([,approved,actual])=>approved!==actual).map(([field])=>field);
  if(!configuration.serverVersion||!configuration.daemonId||!configuration.platformProofRef)mismatches.push('serverVersion/daemonId/platformProofRef');
  if(mismatches.length)backendError('INVALID_INPUT','Approved backend configuration does not match the selected backend: '+mismatches.join(','));
  return Object.freeze({...configuration});
}
function assertProofCustody(proof:PlatformProof,configuration:WindowsContainerApprovedBackendConfiguration,configurationSha256:string):void{
  if(proof.backendId!==configuration.backendId||proof.backendConfigurationSha256!==configurationSha256||proof.backendSourceBlobSha!==configuration.backendSourceBlobSha||proof.proofScriptBlobSha!==configuration.proofScriptBlobSha||proof.platformProofRef!==configuration.platformProofRef)
    backendError('PLATFORM_PROOF_REQUIRED','The supplied platform proof is not bound to the exact approved backend configuration, source, and proof script.');
}
function isWindowsAbsolute(value:string):boolean{return WINDOWS_ABSOLUTE.test(value);}
function normalizeContainerPath(value:string):string{return value.replaceAll('/','\\');}
function containerJoin(...parts:string[]):string{return normalizeContainerPath(win32.join(...parts));}
function quoteSafeName(value:string):string{
  if(!/^[a-zA-Z0-9_.-]{1,120}$/.test(value))backendError('INVALID_INPUT','Container object name is invalid.');
  return value;
}

export async function runBackendCommand(file:string,args:readonly string[],options:{limitBytes?:number;timeoutMs?:number;settlementTimeoutMs?:number;terminateTree?:(pid:number)=>void}={}):Promise<BackendCommandResult>{
  const limit=options.limitBytes??MAX_COMMAND_BYTES,timeoutMs=options.timeoutMs??30_000,settlementTimeoutMs=options.settlementTimeoutMs??5_000;
  return await new Promise((accept,reject)=>{
    const child=spawn(file,[...args],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    const stdout:Buffer[]=[];const stderr:Buffer[]=[];let stdoutBytes=0,stderrBytes=0,truncated=false,timedOut=false,settled=false;
    let settlementTimeout:NodeJS.Timeout|null=null,killer:ReturnType<typeof spawn>|null=null;
    const finish=(exitCode:number|null,terminationConfirmed:boolean)=>{
      if(settled)return;
      settled=true;
      clearTimeout(timeout);
      if(settlementTimeout)clearTimeout(settlementTimeout);
      accept({exitCode:timedOut?124:(exitCode??1),stdout:Buffer.concat(stdout),stderr:Buffer.concat(stderr),truncated,terminationConfirmed});
    };
    const timeout=setTimeout(()=>{
      timedOut=true;truncated=true;
      if(process.platform==='win32'&&child.pid){
        if(options.terminateTree){
          try{options.terminateTree(child.pid);}catch{child.kill();}
        }else{
          killer=spawn(windowsSystemTool('taskkill.exe'),['/pid',String(child.pid),'/t','/f'],{windowsHide:true,stdio:'ignore'});
          killer.on('error',()=>{child.kill();});
          killer.on('close',()=>{child.kill();});
        }
      }else child.kill();
      settlementTimeout=setTimeout(()=>{
        killer?.kill();
        finish(124,false);
      },settlementTimeoutMs);
    },timeoutMs);
    const append=(chunks:Buffer[],chunk:Buffer,current:number,limitBytes:number):number=>{
      const remaining=limitBytes-current;
      if(chunk.length>remaining){truncated=true;chunks.push(chunk.subarray(0,Math.max(0,remaining)));child.kill();return limitBytes;}
      chunks.push(chunk);return current+chunk.length;
    };
    child.stdout.on('data',(chunk:Buffer)=>{stdoutBytes=append(stdout,chunk,stdoutBytes,limit);});
    child.stderr.on('data',(chunk:Buffer)=>{stderrBytes=append(stderr,chunk,stderrBytes,limit);});
    child.on('error',error=>{
      if(settled)return;
      settled=true;
      clearTimeout(timeout);
      if(settlementTimeout)clearTimeout(settlementTimeout);
      reject(error);
    });
    child.on('close',exitCode=>{finish(exitCode,true);});
  });
}

interface MountSpec{hostPath:string;containerPath:string;writable:boolean;kind:'read'|'write'|'payload'}
interface PreparedLaunch{
  containerId:string;
  pid:number;
  interactiveProcess?:ChildProcess;
  cleanup:()=>Promise<void>;
  waitForExit:()=>Promise<number|null>;
  readLog:()=>Promise<{text:string;truncated:boolean}>;
  listPids:()=>Promise<number[]>;
}

async function pathExistsDirectory(path:string):Promise<boolean>{
  try{return (await stat(path)).isDirectory();}catch{return false;}
}

/** A Windows hardlink is another host name for the same bytes. Bind-mounting
 * a directory otherwise smuggles outside host bytes into the container, so a
 * multi-link regular file anywhere in an admitted root fails closed. Reparse
 * points are not followed here: inside the container they resolve in the
 * container namespace, not as host aliases. */
async function assertSingleLinkMountTree(root:string):Promise<void>{
  let files=0,directories=0;
  const walk=async(directory:string):Promise<void>=>{
    if(++directories>MAX_MOUNT_SCAN_DIRECTORIES)backendError('RESOURCE_LIMIT','Execution root exceeds the directory scan limit.');
    const entries=await readdir(directory,{withFileTypes:true});
    for(const entry of entries){
      const path=join(directory,entry.name);
      if(entry.isSymbolicLink())continue;
      if(entry.isDirectory()){await walk(path);continue;}
      if(!entry.isFile())continue;
      if(++files>MAX_MOUNT_SCAN_FILES)backendError('RESOURCE_LIMIT','Execution root exceeds the file scan limit.');
      const info=await lstat(path,{bigint:true});
      if(info.nlink>1n)backendError('CAPABILITY_DENIED','Execution roots cannot contain hardlinked files because a Windows bind mount would expose the aliased host bytes.');
    }
  };
  await walk(root);
}
async function assertSingleLinkMounts(mounts:readonly MountSpec[]):Promise<void>{
  const checked=new Set<string>();
  for(const mount of mounts){
    const key=resolve(mount.hostPath).toLowerCase();
    if(checked.has(key))continue;
    checked.add(key);
    await assertSingleLinkMountTree(mount.hostPath);
  }
}

const dockerServerEvidenceSchema=z.looseObject({Version:z.string().min(1).max(200).optional(),Os:z.string().min(1).max(64).optional()});
/** Validate the two Docker server evidence fields consumed by backend admission. */
export function parseDockerServerEvidence(value:unknown):{serverVersion:string|null;osType:string|null}{
 const parsed=dockerServerEvidenceSchema.safeParse(value);
 if(!parsed.success)return{serverVersion:null,osType:null};
 return{serverVersion:parsed.data.Version??null,osType:parsed.data.Os??null};
}

export async function probeWindowsDockerBackend(options:Pick<WindowsContainerBackendOptions,'dockerPath'|'dockerHost'|'imageReference'|'runner'>):Promise<{installed:boolean;serverVersion:string|null;osType:string|null;imageId:string|null;daemonId:string|null;dockerCliSha256:string}>{
  const runner=options.runner??runBackendCommand;
  const dockerHost=dockerPipeHost(options.dockerHost);assertImageReference(options.imageReference);
  const dockerCliSha256=await fileSha256(options.dockerPath);
  const version=await runner(options.dockerPath,['-H',dockerHost,'version','--format','{{json .Server}}'],{limitBytes:MAX_COMMAND_BYTES});
  if(version.exitCode!==0||version.truncated||version.terminationConfirmed!==true)return{installed:false,serverVersion:null,osType:null,imageId:null,daemonId:null,dockerCliSha256};
  let serverVersion:string|null=null,osType:string|null=null;
  try{({serverVersion,osType}=parseDockerServerEvidence(JSON.parse(text(version.stdout))));}catch{/* unavailable */}
  const image=await runner(options.dockerPath,['-H',dockerHost,'image','inspect',options.imageReference,'--format','{{.Id}}'],{limitBytes:MAX_COMMAND_BYTES});
  const info=await runner(options.dockerPath,['-H',dockerHost,'info','--format','{{.ID}}'],{limitBytes:MAX_COMMAND_BYTES});
  const complete=!image.truncated&&!info.truncated&&image.terminationConfirmed===true&&info.terminationConfirmed===true;
  return{installed:complete&&image.exitCode===0&&info.exitCode===0&&osType==='windows',serverVersion,osType,imageId:image.exitCode===0?text(image.stdout):null,daemonId:info.exitCode===0?text(info.stdout):null,dockerCliSha256};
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
