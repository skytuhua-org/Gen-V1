import {spawn,type ChildProcess} from 'node:child_process';
import {z} from 'zod';
import type {Readable,Writable} from 'node:stream';
import {copyFile,lstat,mkdir,readdir,rm,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {createHash,randomBytes} from 'node:crypto';
import {release} from 'node:os';
import {basename,join,resolve} from 'node:path';
import {HarnessError} from '../contracts/index.ts';
import type {ApprovedLaunch,ExecutionBackend,PlatformProof} from './execution-policy.ts';
import type {ObservedVerificationBackend} from './verification-executor-binding.ts';
import type {LaunchedProcess} from './project-verification.ts';
import {canonical,fileSha256,inside,stableJson} from './security.ts';
import {readBoundFile} from './file-access.ts';

/** Native Windows AppContainer execution backend candidate. The launcher
 * (`windows-appcontainer-launcher.cs`) creates a fresh zero-capability
 * AppContainer profile per launch, grants only the declared roots to its SID
 * and starts the workload with PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES in
 * a kill-on-close Job Object. Only the declared roots' DACLs change (no
 * ancestor is modified), so standard users can launch. Confinement comes from the AppContainer token;
 * the job is lifetime control only. This backend never self-approves:
 * installed/approved/proof are operator/source-lock inputs, networkPolicy is
 * `none` only (no network capability is ever granted) and allowlists fail
 * closed. It is a separate backend id from `windows-docker-container-v1`. */

export const WINDOWS_APPCONTAINER_BACKEND_ID='windows-appcontainer-v1';
export interface WindowsAppContainerApprovedBackendConfiguration{
  backendId:typeof WINDOWS_APPCONTAINER_BACKEND_ID;
  launcherPath:string;
  launcherSha256:string;
  launcherSourceBlobSha:string;
  backendSourceBlobSha:string;
  proofScriptBlobSha:string;
  osRelease:string;
  platformProofRef:string;
}
export interface WindowsAppContainerBackendOptions{
  backendId:string;
  launcherPath:string;
  stagingRoot:string;
  installed:boolean;
  approved:boolean;
  proof:PlatformProof|null;
  approvedConfiguration:WindowsAppContainerApprovedBackendConfiguration;
  /** Live approval fence (host composition). On lapse every owned live launch is terminated. */
  fence?:{assertCurrent():void;onLapse(handler:(lapse:unknown)=>void):()=>void};
  /** Host check run immediately before every spawn (install custody + digests); throwing refuses the launch. */
  beforeSpawn?:()=>Promise<void>;
}

const SHA256=/^[a-f0-9]{64}$/i,GIT_OBJECT=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const MAX_LOG_BYTES=1024*1024;
const MAX_SCAN_FILES=200_000,MAX_SCAN_DIRECTORIES=30_000;
const ENV_NAME=/^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function backendError(code:string,message:string,details?:Record<string,unknown>):never{throw new HarnessError(code,message,details);}
export function windowsAppContainerConfigurationSha256(configuration:WindowsAppContainerApprovedBackendConfiguration):string{
  return createHash('sha256').update(stableJson(configuration),'utf8').digest('hex');
}

function assertApprovedConfiguration(options:WindowsAppContainerBackendOptions):WindowsAppContainerApprovedBackendConfiguration{
  const configuration=options.approvedConfiguration;
  if(!configuration)backendError('INVALID_INPUT','Exact operator-approved backend configuration is required.');
  if(options.backendId!==WINDOWS_APPCONTAINER_BACKEND_ID||configuration.backendId!==WINDOWS_APPCONTAINER_BACKEND_ID)
    backendError('INVALID_INPUT','The backend id must exactly name the Windows AppContainer backend.');
  if(typeof configuration.launcherSha256!=='string'||!SHA256.test(configuration.launcherSha256))backendError('INVALID_INPUT','Approved backend configuration launcherSha256 must be a SHA-256 digest.');
  for(const field of ['launcherSourceBlobSha','backendSourceBlobSha','proofScriptBlobSha'] as const)
    if(typeof configuration[field]!=='string'||!GIT_OBJECT.test(configuration[field]))backendError('INVALID_INPUT',`Approved backend configuration ${field} must be a Git object hash.`);
  if(configuration.launcherPath!==options.launcherPath)backendError('INVALID_INPUT','Approved backend configuration does not match the selected launcher path.');
  if(!configuration.osRelease||!configuration.platformProofRef)backendError('INVALID_INPUT','Approved backend configuration osRelease/platformProofRef are required.');
  return Object.freeze({...configuration});
}
function assertProofCustody(proof:PlatformProof,configuration:WindowsAppContainerApprovedBackendConfiguration,configurationSha256:string):void{
  if(proof.backendId!==configuration.backendId||proof.backendConfigurationSha256!==configurationSha256||proof.backendSourceBlobSha!==configuration.backendSourceBlobSha||proof.proofScriptBlobSha!==configuration.proofScriptBlobSha||proof.platformProofRef!==configuration.platformProofRef)
    backendError('PLATFORM_PROOF_REQUIRED','The supplied platform proof is not bound to the exact approved AppContainer backend configuration, source, and proof script.');
}

/** A root's inheritable AppContainer grant propagates to every existing child.
 * A multi-link file is the same bytes under an outside name, so granting it
 * would grant outside bytes; reparse points are refused so the admitted tree
 * is exactly the directory tree that the launcher grants and later revokes. */
async function assertGrantableTree(root:string):Promise<void>{
  let files=0,directories=0;
  const rootInfo=await lstat(root);
  if(!rootInfo.isDirectory()||rootInfo.isSymbolicLink())backendError('CAPABILITY_DENIED','Execution roots must be ordinary directories.');
  const walk=async(directory:string):Promise<void>=>{
    if(++directories>MAX_SCAN_DIRECTORIES)backendError('RESOURCE_LIMIT','Execution root exceeds the directory scan limit.');
    for(const entry of await readdir(directory,{withFileTypes:true})){
      const path=join(directory,entry.name);
      if(entry.isSymbolicLink())backendError('CAPABILITY_DENIED','Execution roots cannot contain reparse points under the AppContainer backend.');
      if(entry.isDirectory()){await walk(path);continue;}
      if(!entry.isFile())backendError('CAPABILITY_DENIED','Execution roots may contain only regular files and directories.');
      if(++files>MAX_SCAN_FILES)backendError('RESOURCE_LIMIT','Execution root exceeds the file scan limit.');
      const info=await lstat(path,{bigint:true});
      if(info.nlink>1n)backendError('CAPABILITY_DENIED','Execution roots cannot contain hardlinked files because the AppContainer grant would reach the aliased bytes.');
    }
  };
  await walk(root);
}

export async function probeWindowsAppContainerBackend(launcherPath:string):Promise<{installed:boolean;launcherSha256:string|null;osRelease:string}>{
  if(process.platform!=='win32'||!existsSync(launcherPath))return{installed:false,launcherSha256:null,osRelease:release()};
  return{installed:true,launcherSha256:await fileSha256(launcherPath),osRelease:release()};
}

interface LauncherRun{child:ChildProcess;exit:Promise<number|null>;log:()=>{text:string;truncated:boolean}}
function startLauncher(file:string,args:readonly string[],interactive=false):LauncherRun{
  const child=spawn(file,[...args],{windowsHide:true,stdio:[interactive?'pipe':'ignore','pipe','pipe']});
  const chunks:Buffer[]=[];let bytes=0,truncated=false;
  const append=(chunk:Buffer)=>{
    const remaining=MAX_LOG_BYTES-bytes;
    if(chunk.length>remaining){truncated=true;if(remaining>0)chunks.push(chunk.subarray(0,remaining));bytes=MAX_LOG_BYTES;return;}
    chunks.push(chunk);bytes+=chunk.length;
  };
  // In interactive mode stdout is the workload's frame channel and is left to the caller.
  if(!interactive)child.stdout!.on('data',append);
  child.stderr!.on('data',append);
  const exit=new Promise<number|null>((accept,reject)=>{child.on('error',reject);child.on('close',code=>accept(code));});
  void exit.catch(()=>{});
  return{child,exit,log:()=>({text:new TextDecoder('utf-8').decode(Buffer.concat(chunks)),truncated})};
}
async function runToCompletion(file:string,args:readonly string[],timeoutMs:number):Promise<{exitCode:number|null;text:string}>{
  const run=startLauncher(file,args);
  const timer=setTimeout(()=>run.child.kill(),timeoutMs);
  try{const exitCode=await run.exit;return{exitCode,text:run.log().text};}finally{clearTimeout(timer);}
}
function processAlive(pid:number):boolean{
  try{process.kill(pid,0);return true;}catch(error){return (error as NodeJS.ErrnoException).code==='EPERM';}
}
const positiveSafeInteger=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const nonNegativeSafeInteger=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const appContainerSidSchema=z.string().regex(/^S-1-15-2(?:-\d+){7}$/);
export const windowsAppContainerLauncherStatusSchema=z.discriminatedUnion('state',[
  z.strictObject({state:z.literal('RUNNING'),pid:positiveSafeInteger,launcherPid:positiveSafeInteger,appContainerSid:appContainerSidSchema,lpac:z.boolean()}),
  z.strictObject({state:z.literal('EXITED'),pid:positiveSafeInteger,exitCode:z.number().int().min(0).max(4294967295),timedOut:z.boolean(),jobProcessesTotal:nonNegativeSafeInteger,jobProcessesActive:nonNegativeSafeInteger,appContainerSid:appContainerSidSchema,stopRequested:z.boolean()}),
]);
type LauncherStatus=z.infer<typeof windowsAppContainerLauncherStatusSchema>;
async function readStatus(path:string):Promise<LauncherStatus|null>{
  try{
    const parsed=windowsAppContainerLauncherStatusSchema.safeParse(JSON.parse((await readBoundFile(path,64*1024)).toString('utf8')));
    return parsed.success?parsed.data:null;
  }catch{return null;}
}
const pause=(ms:number)=>new Promise<void>(accept=>setTimeout(accept,ms));
/** Removes grants and profiles left by a launcher that died before cleanup.
 * Each launcher holds a per-profile session mutex for its whole life and
 * records its roots in a ledger before granting, so only dead launches are swept. */
async function sweepOrphans(launcherPath:string,ledgerDir:string):Promise<number>{
  const result=await runToCompletion(launcherPath,['sweep','--ledger',ledgerDir],60_000);
  const match=/GEN_APPC_SWEEP_OK (\d+)/.exec(result.text);
  if(result.exitCode!==0||!match)backendError('CLEANUP_FAILED','Orphaned AppContainer profiles or grants could not be swept.',{log:result.text.slice(0,2000)});
  return Number(match[1]);
}
export async function sweepWindowsAppContainerOrphans(launcherPath:string,stagingRoot:string):Promise<{swept:number}>{
  return{swept:await sweepOrphans(launcherPath,join(resolve(stagingRoot),'ledger'))};
}

/** The interactive variant forwards the launcher's stdin to the confined
 * process and hands its stdout to the caller (e.g. a framed worker channel);
 * launcher diagnostics stay on stderr, which log() captures. */
export interface WindowsAppContainerBackend extends ObservedVerificationBackend{
  launchInteractive(request:Parameters<ObservedVerificationBackend['launchObserved']>[0]):Promise<{launched:LaunchedProcess;stdin:Writable;stdout:Readable}>;
  /** Build the exact durable service command plan without starting it. The
   * primary child is the approved launcher itself; the confined payload is
   * its job-object child, and the immutable teardown plan revokes profile/ACL
   * custody and removes backend staging after the service process closes. */
  prepareServiceLaunch(request:ApprovedLaunch&{workId:string;environment:Readonly<Record<string,string>>;timeoutMs:number;assertCurrent:()=>void}):Promise<{
    executable:string;argv:string[];cwd:string;environment?:Record<string,string>;
    teardown?:{executable:string;argv:string[];cwd:string;environment?:Record<string,string>;timeoutMs?:number};
  }>;
  /** Throws APPROVAL_LAPSED once the composed approval is no longer current. */
  assertCurrent():void;
  /** After a lapse: CONFIRMED when every owned launch was terminated and cleaned up, else UNKNOWN. */
  revocationOutcome():Promise<'CONFIRMED'|'UNKNOWN'>|null;
}
export function createWindowsAppContainerBackend(options:WindowsAppContainerBackendOptions):WindowsAppContainerBackend{
  const approvedConfiguration=assertApprovedConfiguration(options);
  const configurationSha256=windowsAppContainerConfigurationSha256(approvedConfiguration);
  if(!options.stagingRoot||!resolve(options.stagingRoot))backendError('INVALID_INPUT','The AppContainer staging root is invalid.');
  const launcherPath=approvedConfiguration.launcherPath,stagingRoot=resolve(options.stagingRoot),ledgerDir=join(stagingRoot,'ledger');
  const proof=options.proof?Object.freeze({...options.proof}):null;
  if(proof)assertProofCustody(proof,approvedConfiguration,configurationSha256);
  // Revocation is enforced here, for every consumer sharing this backend
  // (verification, background work, debug, code intelligence, plug-in workers).
  const fence=options.fence,owned=new Set<{revoke():Promise<void>}>();
  let revocation:Promise<'CONFIRMED'|'UNKNOWN'>|null=null;
  const assertApproval=()=>{fence?.assertCurrent();};
  fence?.onLapse(()=>{revocation??=Promise.allSettled([...owned].map(entry=>entry.revoke())).then(results=>results.every(result=>result.status==='fulfilled')?'CONFIRMED':'UNKNOWN');});
  const assertObservedLauncher=async():Promise<void>=>{
    const observed=await probeWindowsAppContainerBackend(launcherPath);
    if(!observed.installed||observed.launcherSha256!==approvedConfiguration.launcherSha256||observed.osRelease!==approvedConfiguration.osRelease)
      backendError('EXECUTION_BINDING_CHANGED','The installed AppContainer launcher or host release does not match the approved configuration.');
  };

  async function prepareServiceLaunch(request:ApprovedLaunch&{workId:string;environment:Readonly<Record<string,string>>;timeoutMs:number;assertCurrent:()=>void}){
    if(!Array.isArray(request.secretRefs)||request.secretRefs.length)backendError('SECRET_REFS_UNSUPPORTED','The Windows AppContainer backend delivers no secret material; secret references are refused.');
    if(process.platform!=='win32')backendError('UNSUPPORTED_BACKEND','The Windows AppContainer backend only runs on win32.');
    if(request.networkPolicy.mode!=='none')backendError('UNSUPPORTED_BACKEND','The Windows AppContainer backend grants no network capability; allowlist filtering is not certified.');
    if(request.readRoots.length+request.writeRoots.length>64||request.argv.length>64)backendError('RESOURCE_LIMIT','Execution root or argv limits exceeded.');
    for(const value of request.argv)if(value.length>4096||value.includes('\0'))backendError('INVALID_INPUT','Launch argv is invalid.');
    assertApproval();
    const suffix=randomBytes(12).toString('hex'),profile=`gen-m03-${suffix}`;
    const staging=join(stagingRoot,profile),payload=join(staging,'payload'),statusFile=join(staging,'status.json'),envFile=join(staging,'environment.txt');
    const writeRoots:string[]=[],readRoots:string[]=[];
    let custodyEntry:{revoke():Promise<void>}|null=null;
    let custodyExpiry:ReturnType<typeof setTimeout>|null=null;
    try{
      await mkdir(payload,{recursive:true});
      for(const root of request.writeRoots)writeRoots.push(await canonical(root));
      for(const root of request.readRoots){const path=await canonical(root);if(!writeRoots.some(entry=>entry.toLowerCase()===path.toLowerCase()))readRoots.push(path);}
      const declared=[...writeRoots,...readRoots];
      const stagingCanonical=await canonical(stagingRoot);
      if(declared.some(root=>inside(root,stagingCanonical)||inside(stagingCanonical,root)))backendError('CAPABILITY_DENIED','The AppContainer staging root must be outside every declared execution root.');
      const cwd=await canonical(request.cwd);
      if(!declared.some(root=>inside(root,cwd)))backendError('CAPABILITY_DENIED','The launch working directory is outside the declared execution roots.');
      const requestExecutable=await canonical(request.executable);
      let executable=requestExecutable;
      if(!declared.some(root=>inside(root,requestExecutable))){
        const name=basename(requestExecutable);
        if(!/^[a-zA-Z0-9_. -]{1,160}$/.test(name))backendError('INVALID_INPUT','Executable name cannot be staged.');
        executable=join(payload,name);
        await copyFile(requestExecutable,executable);
        readRoots.push(payload);
      }
      if(await fileSha256(executable)!==request.executableSha256)backendError('EXECUTION_BINDING_CHANGED','The executable bytes do not match the approved digest.');
      const environment:Record<string,string>={...request.environment,SystemRoot:process.env.SystemRoot??'C:\\Windows',LOCALAPPDATA:staging};
      const envLines=Object.entries(environment).map(([name,value])=>{
        if(!ENV_NAME.test(name)||value.includes('\0')||value.includes('\r')||value.includes('\n'))backendError('INVALID_INPUT','AppContainer environment is invalid.');
        return `${name}=${value}`;
      });
      await writeFile(envFile,envLines.join('\n'),{encoding:'utf8',flag:'wx'});
      for(const root of [...writeRoots,...readRoots])await assertGrantableTree(root);
      await assertObservedLauncher();
      await sweepOrphans(launcherPath,ledgerDir);
      const timeoutMs=Math.max(1,Math.min(request.timeoutMs,24*60*60*1000));
      const revokeService=async()=>{
        const result=await runToCompletion(launcherPath,['revoke','--profile',profile,'--ledger',ledgerDir],60_000);
        if(result.exitCode!==0||!result.text.includes('GEN_APPC_REVOKE_OK '))
          backendError('CLEANUP_FAILED',`AppContainer service revocation could not be confirmed. ${result.text.split(String.fromCharCode(10)).filter(line=>line.startsWith('GEN_APPC_REVOKE_FAILURE')||line.startsWith('GEN_APPC_CLEANUP_FAILURE')||line.startsWith('GEN_APPC_ERROR')).join(' ').slice(0,600)}`.trim(),{profile});
        try{await rm(staging,{recursive:true,force:true,maxRetries:5});}catch{backendError('CLEANUP_FAILED','AppContainer service staging cleanup failed.',{profile});}
      };
      custodyEntry={revoke:async()=>{
        owned.delete(custodyEntry!);
        if(custodyExpiry)clearTimeout(custodyExpiry);
        await revokeService();
      }};
      owned.add(custodyEntry);
      // Launcher timeout bounds service custody. The entry expires after that
      // plus teardown margin so a long-lived host does not retain completed
      // service records forever; while live, approval lapse can stop it.
      custodyExpiry=setTimeout(()=>{owned.delete(custodyEntry!);},timeoutMs+180_000);
      custodyExpiry.unref?.();
      await options.beforeSpawn?.();
      request.assertCurrent();
      assertApproval();
      const launcherArgs=['run','--stdin','--profile',profile,'--ledger',ledgerDir,'--cwd',cwd,'--status',statusFile,'--env-file',envFile,'--timeout-ms',String(timeoutMs),
        ...writeRoots.flatMap(root=>['--rw',root]),...readRoots.flatMap(root=>['--ro',root]),'--',executable,...request.argv];
      const cleanupArgs=['cleanup','--profile',profile,'--ledger',ledgerDir,...writeRoots.flatMap(root=>['--rw',root]),...readRoots.flatMap(root=>['--ro',root])];
      // The teardown shim is immutable input to the service digest. It runs
      // only after the primary launcher closes: revoke exact profile/root
      // grants through the approved launcher, then remove backend staging.
      const cleanupScript=`const {spawnSync}=require('node:child_process');const fs=require('node:fs');`
        +`const r=spawnSync(${JSON.stringify(launcherPath)},${JSON.stringify(cleanupArgs)},{encoding:'utf8',windowsHide:true,timeout:55000});`
        +'if(r.stdout)process.stdout.write(r.stdout);if(r.stderr)process.stderr.write(r.stderr);'
        +`let bad=!!r.error||r.status!==0;try{fs.rmSync(${JSON.stringify(staging)},{recursive:true,force:true,maxRetries:5,retryDelay:100});}`
        +`catch(e){bad=true;console.error('AppContainer staging cleanup failed: '+(e&&e.message||e));}process.exit(bad?1:0);`;
      return{
        executable:launcherPath,
        argv:launcherArgs,
        cwd:staging,
        environment:{SystemRoot:process.env.SystemRoot??'C:\\Windows',LOCALAPPDATA:staging},
        teardown:{executable:process.execPath,argv:['-e',cleanupScript],cwd:stagingRoot,environment:{SystemRoot:process.env.SystemRoot??'C:\\Windows'},timeoutMs:60_000},
      };
    }catch(error){
      if(custodyEntry)owned.delete(custodyEntry);
      try{await rm(staging,{recursive:true,force:true,maxRetries:5});}catch{/* preparation failure evidence stays with the original error */}
      throw error;
    }
  }

  async function launchObserved(request:Parameters<ObservedVerificationBackend['launchObserved']>[0]):Promise<LaunchedProcess>{
    return (await launchInternal(request,false)).launched;
  }
  async function launchInternal(request:Parameters<ObservedVerificationBackend['launchObserved']>[0],interactive:boolean):Promise<{launched:LaunchedProcess;run:LauncherRun}>{
    // Credential delivery is deferred to security.secretRefsV1: any secret reference is refused before spawn.
    if(!Array.isArray(request.secretRefs)||request.secretRefs.length)backendError('SECRET_REFS_UNSUPPORTED','The Windows AppContainer backend delivers no secret material; secret references are refused.');
    if(process.platform!=='win32')backendError('UNSUPPORTED_BACKEND','The Windows AppContainer backend only runs on win32.');
    if(request.networkPolicy.mode!=='none')backendError('UNSUPPORTED_BACKEND','The Windows AppContainer backend grants no network capability; allowlist filtering is not certified.');
    if(request.signal.aborted)backendError('CANCELLED','Verification was cancelled.');
    assertApproval();
    // A launch that is still starting is owned too: revocation waits for it to
    // settle (it is terminated by the post-status re-check) so CONFIRMED is
    // never reported before its cleanup.
    let settle!:(value:{clean:boolean;published?:LaunchedProcess})=>void;
    const settled=new Promise<{clean:boolean;published?:LaunchedProcess}>(resolve=>{settle=resolve;});
    const starting={revoke:async()=>{const result=await settled;if(result.published)await result.published.terminate();else if(!result.clean)backendError('CLEANUP_FAILED','A revoked AppContainer launch could not confirm cleanup.');}};
    owned.add(starting);
    let published:LaunchedProcess|undefined,clean=true;
    try{
      const result=await startLaunch();
      published=result.launched;
      return result;
    }catch(error){
      if(error instanceof HarnessError&&error.code==='CLEANUP_FAILED')clean=false;
      throw error;
    }finally{
      owned.delete(starting);
      settle(published?{clean,published}:{clean});
    }
    async function startLaunch():Promise<{launched:LaunchedProcess;run:LauncherRun}>{
    if(request.readRoots.length+request.writeRoots.length>64||request.argv.length>64)backendError('RESOURCE_LIMIT','Execution root or argv limits exceeded.');
    for(const value of request.argv)if(value.length>4096||value.includes('\0'))backendError('INVALID_INPUT','Launch argv is invalid.');
    const suffix=randomBytes(12).toString('hex'),profile=`gen-m03-${suffix}`;
    const staging=join(stagingRoot,profile),payload=join(staging,'payload'),statusFile=join(staging,'status.json'),envFile=join(staging,'environment.txt');
    const writeRoots:string[]=[],readRoots:string[]=[];
    let stagingOwned=false,launched=false;
    const cleanupArgs=()=>['cleanup','--profile',profile,'--ledger',ledgerDir,...writeRoots.flatMap(root=>['--rw',root]),...readRoots.flatMap(root=>['--ro',root])];
    const cleanup=async():Promise<void>=>{
      if(launched){
        const result=await runToCompletion(launcherPath,cleanupArgs(),60_000);
        if(result.exitCode!==0||!result.text.includes('GEN_APPC_CLEANUP_OK '))
          backendError('CLEANUP_FAILED',`AppContainer ACL/profile cleanup could not be confirmed. ${result.text.split(/\r?\n/).filter(line=>line.startsWith('GEN_APPC_CLEANUP_FAILURE')).join(' ').slice(0,600)}`.trim(),{profile});
        launched=false;
      }
      if(stagingOwned){
        try{await rm(staging,{recursive:true,force:true,maxRetries:5});}catch{backendError('CLEANUP_FAILED','AppContainer staging cleanup failed.',{profile});}
        stagingOwned=false;
      }
    };
    try{
      await mkdir(payload,{recursive:true});stagingOwned=true;
      for(const root of request.writeRoots)writeRoots.push(await canonical(root));
      for(const root of request.readRoots){const path=await canonical(root);if(!writeRoots.some(entry=>entry.toLowerCase()===path.toLowerCase()))readRoots.push(path);}
      const declared=[...writeRoots,...readRoots];
      // status.json is the only exit signal, so the workload must never be able to write the staging tree.
      const stagingCanonical=await canonical(stagingRoot);
      if(declared.some(root=>inside(root,stagingCanonical)||inside(stagingCanonical,root)))backendError('CAPABILITY_DENIED','The AppContainer staging root must be outside every declared execution root.');
      const cwd=await canonical(request.cwd);
      if(!declared.some(root=>inside(root,cwd)))backendError('CAPABILITY_DENIED','The launch working directory is outside the declared execution roots.');
      const requestExecutable=await canonical(request.executable);
      let executable=requestExecutable;
      if(!declared.some(root=>inside(root,requestExecutable))){
        const name=basename(requestExecutable);
        if(!/^[a-zA-Z0-9_. -]{1,160}$/.test(name))backendError('INVALID_INPUT','Executable name cannot be staged.');
        executable=join(payload,name);
        await copyFile(requestExecutable,executable);
        readRoots.push(payload);
      }
      if(await fileSha256(executable)!==request.executableSha256)backendError('EXECUTION_BINDING_CHANGED','The executable bytes do not match the approved digest.');
      const environment:Record<string,string>={...request.environment,SystemRoot:process.env.SystemRoot??'C:\\Windows',LOCALAPPDATA:staging};
      const envLines=Object.entries(environment).map(([name,value])=>{
        if(!ENV_NAME.test(name)||value.includes('\0')||value.includes('\r')||value.includes('\n'))backendError('INVALID_INPUT','AppContainer environment is invalid.');
        return `${name}=${value}`;
      });
      await writeFile(envFile,envLines.join('\n'),{encoding:'utf8',flag:'wx'});
      for(const root of [...writeRoots,...readRoots])await assertGrantableTree(root);
      await assertObservedLauncher();
      await sweepOrphans(launcherPath,ledgerDir);
      await options.beforeSpawn?.();
      request.assertCurrent();
      assertApproval();
      if(request.signal.aborted)backendError('CANCELLED','Verification was cancelled.');
      const timeoutMs=Math.max(1,Math.min(request.timeoutMs,24*60*60*1000));
      const args=['run',...(interactive?['--stdin']:[]),'--profile',profile,'--ledger',ledgerDir,'--cwd',cwd,'--status',statusFile,'--env-file',envFile,'--timeout-ms',String(timeoutMs),
        ...writeRoots.flatMap(root=>['--rw',root]),...readRoots.flatMap(root=>['--ro',root]),'--',executable,...request.argv];
      launched=true;
      const run=startLauncher(launcherPath,args,interactive);
      let status:LauncherStatus|null=null,exited=false;
      void run.exit.then(()=>{exited=true;},()=>{exited=true;});
      // The launcher may wait up to 60 s for a live launch on an overlapping root.
      for(let attempt=0;attempt<3200&&!status;attempt++){
        status=await readStatus(statusFile);
        if(!status&&exited)break;
        if(!status)await pause(25);
      }
      if(!status){
        await run.exit.catch(()=>null);
        backendError('VERIFICATION_BACKEND_FAILED','The AppContainer launcher did not start a confined process.',{log:run.log().text.slice(0,2000)});
      }
      const observed=observe(run,status,statusFile,cleanup);
      // The status wait can take up to ~80 s: a lapse during it must not publish the launch.
      try{assertApproval();}catch(lapse){await observed.terminate();throw lapse;}
      return{launched:observed,run};
    }catch(error){
      let cleanupFailure:unknown=null;
      try{await cleanup();}catch(failure){cleanupFailure=failure;}
      if(cleanupFailure)throw new HarnessError('CLEANUP_FAILED','AppContainer cleanup could not be confirmed after launch failure.',{launchErrorCode:error instanceof HarnessError?error.code:'UNKNOWN'});
      throw error;
    }
    }
  }

  function observe(run:LauncherRun,started:LauncherStatus,statusFile:string,cleanup:()=>Promise<void>):LaunchedProcess{
    const pid=started.pid,launcherPid=started.state==='RUNNING'?started.launcherPid:run.child.pid;
    let terminated:Promise<void>|undefined,revoked=false,finalObserved=false;
    const wait=(async()=>{
      const launcherExit=await run.exit;
      const final=await readStatus(statusFile);
      if(revoked)backendError('APPROVAL_LAPSED','The AppContainer approval lapsed; the launch was terminated.',{pid});
      if(!final||final.state!=='EXITED'||final.pid!==pid||final.jobProcessesActive!==0)
        backendError('VERIFICATION_BACKEND_FAILED','The AppContainer launcher did not confirm workload exit and job emptiness.',{launcherExit});
      finalObserved=true;
      if(final.timedOut)return{exitCode:null,termination:'TIMEOUT' as const};
      if(final.stopRequested)return{exitCode:null,termination:'CANCELLED' as const};
      return{exitCode:final.exitCode,termination:'NONE' as const};
    })();
    void wait.catch(()=>{});
    const terminate=():Promise<void>=>terminated??=(async()=>{
      try{
        // Signal the exact owning launcher, which terminates its own job object.
        // Never taskkill the payload PID: after a fast exit that integer can be
        // reused by an unrelated process. Killing the launcher is only the
        // fallback, and Node's child handle still pins that exact process.
        const currentStatus=await readStatus(statusFile);
        const alreadyExited=currentStatus?.state==='EXITED'&&currentStatus.pid===pid&&currentStatus.jobProcessesActive===0;
        let stopSignalled=alreadyExited;
        if(!alreadyExited){
          // The marker is the least-forceful path, but staging is host writable
          // and cannot become a termination dependency. If it cannot be
          // written, the exact child-handle fallback below stops the owning
          // launcher and its kill-on-close job without waiting for the marker.
          stopSignalled=await writeFile(`${statusFile}.stop`,'stop\n','utf8').then(()=>true,()=>false);
        }
        if(stopSignalled)await Promise.race([run.exit.catch(()=>null),pause(15_000)]);
        if(run.child.exitCode===null&&run.child.signalCode===null&&launcherPid)run.child.kill();
        await Promise.race([run.exit.catch(()=>null),pause(15_000)]);
        if(run.child.exitCode===null&&run.child.signalCode===null)backendError('CLEANUP_FAILED','The owning AppContainer launcher survived termination.',{pid});
        await cleanup();
        owned.delete(entry);
      }catch(error){terminated=undefined;throw error;}
    })();
    const entry={revoke:async()=>{revoked=true;await terminate();}};
    owned.add(entry);
    return{
      pid,
      identityToken:`windows-appcontainer:${started.appContainerSid}:${pid}`,
      // The confined root is the only host identity reported by the launcher;
      // descendants share its job and AppContainer token.
      tree:async()=>!finalObserved&&processAlive(pid)?[pid]:[],
      wait:()=>wait,
      terminate,
      log:async()=>run.log(),
    };
  }

  const backend:WindowsAppContainerBackend={
    backendId:options.backendId,
    platform:'win32',
    installed:options.installed===true,
    approved:options.approved===true,
    proof,
    configurationDigest:configurationSha256,
    secretDelivery:'none',
    launch:async request=>{
      const controller=new AbortController();
      const launched=await launchObserved({...request,environment:{},timeoutMs:600_000,rootIdentities:[],executableIdentity:{dev:'',ino:''},signal:controller.signal,assertCurrent:assertApproval});
      return{id:`windows-appcontainer-${launched.pid}`,terminate:launched.terminate};
    },
    launchObserved,
    prepareServiceLaunch,
    assertCurrent:assertApproval,
    revocationOutcome:()=>revocation,
    launchInteractive:async request=>{
      const {launched,run}=await launchInternal(request,true);
      return{launched,stdin:run.child.stdin!,stdout:run.child.stdout!};
    },
  };
  return Object.freeze(backend);
}

export type {ExecutionBackend};
