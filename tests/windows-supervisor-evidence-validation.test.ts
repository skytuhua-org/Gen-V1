import {spawn} from 'node:child_process';
import {existsSync,mkdtempSync,mkdirSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {afterEach,expect,it} from 'vitest';
import {windowsAppContainerLauncherStatusSchema} from '../packages/core/windows-appcontainer-backend.ts';
import {WINDOWS_TASK_SCHEDULER_SUPERVISOR_ID,WindowsTaskSchedulerSupervisor,windowsTaskSchedulerExitReceiptSchema,windowsTaskSchedulerWorkerStatusSchema,type ServiceJobMetadataV1} from '../packages/core/windows-task-scheduler-supervisor.ts';

const roots:string[]=[];
afterEach(()=>{while(roots.length)rmSync(roots.pop()!,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
const root=()=>{const value=mkdtempSync(join(realpathSync(tmpdir()),'windows-evidence-'));roots.push(value);return value;};
const now=()=>new Date().toISOString();
const specDigest='a'.repeat(64);
const job=(directory:string):ServiceJobMetadataV1=>({adapterId:WINDOWS_TASK_SCHEDULER_SUPERVISOR_ID,jobName:directory,specDigest,registeredAt:now()});
const statusIdentity={specDigest,workerPid:1234,childPid:5678,updatedAt:now(),stopAcknowledged:false};
const runningStatus={state:'running' as const,...statusIdentity,startedAt:now()};
const exitedStatus={state:'exited' as const,...statusIdentity,startedAt:now(),exitCode:0,termination:'NONE' as const};
const receipt={specDigest,workerPid:1234,childPid:5678,exitCode:0,signal:null,termination:'NONE' as const,observedAt:now(),stopAcknowledged:false};
const sid='S-1-15-2-1-2-3-4-5-6-7';

function schedulerFixture() {
  const directory=root(), metadata=job('job'), supervisor=new WindowsTaskSchedulerSupervisor({jobsRoot:directory});
  mkdirSync(join(directory,metadata.jobName),{recursive:true});
  const write=(name:string,value:unknown)=>writeFileSync(join(directory,metadata.jobName,name),JSON.stringify(value));
  return{supervisor,metadata,write};
}

it('accepts canonical scheduler and AppContainer status evidence',()=>{
  expect(windowsTaskSchedulerWorkerStatusSchema.safeParse(runningStatus).success).toBe(true);
  expect(windowsTaskSchedulerWorkerStatusSchema.safeParse(exitedStatus).success).toBe(true);
  expect(windowsTaskSchedulerExitReceiptSchema.safeParse(receipt).success).toBe(true);
  expect(windowsAppContainerLauncherStatusSchema.safeParse({state:'RUNNING',pid:1234,launcherPid:4321,appContainerSid:sid,lpac:true}).success).toBe(true);
  expect(windowsAppContainerLauncherStatusSchema.safeParse({state:'EXITED',pid:1234,exitCode:0,timedOut:false,jobProcessesTotal:1,jobProcessesActive:0,appContainerSid:sid,stopRequested:false}).success).toBe(true);
});

it('rejects foreign or malformed AppContainer launcher status evidence',()=>{
  const running={state:'RUNNING',pid:1234,launcherPid:4321,appContainerSid:sid,lpac:true};
  expect(windowsAppContainerLauncherStatusSchema.safeParse({...running,foreign:true}).success).toBe(false);
  expect(windowsAppContainerLauncherStatusSchema.safeParse({...running,lpac:undefined}).success).toBe(false);
  expect(windowsAppContainerLauncherStatusSchema.safeParse({state:'EXITED',pid:1234,exitCode:0,timedOut:false,jobProcessesTotal:1,jobProcessesActive:-1,appContainerSid:sid,stopRequested:false}).success).toBe(false);
  expect(windowsAppContainerLauncherStatusSchema.safeParse({state:'EXITED',pid:1234,exitCode:0,timedOut:false,jobProcessesTotal:1,jobProcessesActive:0,appContainerSid:'S-1-5-32-544',stopRequested:false}).success).toBe(false);
});

it('accepts exact fresh scheduler status and rejects foreign or stale-shaped rows',async()=>{
  const f=schedulerFixture();
  f.write('status.json',runningStatus);
  expect(await f.supervisor.status(f.metadata)).toMatchObject({state:'running',workerPid:1234});
  f.write('status.json',{...runningStatus,foreign:true});
  expect(await f.supervisor.status(f.metadata)).toBeNull();
  const missingUpdatedAt=runningStatus as Partial<typeof runningStatus>;delete missingUpdatedAt.updatedAt;
  f.write('status.json',missingUpdatedAt);
  expect(await f.supervisor.status(f.metadata)).toBeNull();
  f.write('status.json',{...runningStatus,specDigest:'b'.repeat(64)});
  expect(await f.supervisor.status(f.metadata)).toBeNull();
});

it('accepts a spawn-error terminal status with no start timestamp',async()=>{
  const f=schedulerFixture();
  f.write('status.json',{...exitedStatus,startedAt:null,exitCode:null,termination:'SPAWN_ERROR'});
  expect(await f.supervisor.status(f.metadata)).toMatchObject({state:'exited',termination:'SPAWN_ERROR',startedAt:null});
});

it('requires the terminal receipt to match the exact status worker and command digest',async()=>{
  const f=schedulerFixture();
  f.write('status.json',exitedStatus);
  f.write('exit-receipt.json',receipt);
  const host=f.supervisor as unknown as {processFacade(metadata:ServiceJobMetadataV1,status:unknown):{wait():Promise<{exitCode:number|null;termination:string}>}};
  await expect(host.processFacade(f.metadata,exitedStatus).wait()).resolves.toEqual({exitCode:0,termination:'NONE'});
  for(const replacement of [
    {...receipt,specDigest:'b'.repeat(64)},
    {...receipt,workerPid:9999},
    {...receipt,childPid:9999},
    {...receipt,foreign:true},
  ]){
    f.write('exit-receipt.json',replacement);
    await expect(host.processFacade(f.metadata,exitedStatus).wait()).rejects.toThrowError(expect.objectContaining({code:'VERIFICATION_BACKEND_FAILED'}));
  }
});

it('bootstraps the exact service worker as a separate detached process',async()=>{
  const directory=root();
  const specPath=join(directory,'spec.json'),statusPath=join(directory,'status.json'),receiptPath=join(directory,'exit-receipt.json');
  writeFileSync(specPath,JSON.stringify({
    schemaVersion:1,specDigest,executable:process.execPath,argv:['-e','process.stdout.write("bootstrap-ok")'],cwd:directory,environment:{},deadlineMs:null,
    statusPath,receiptPath,stopPath:join(directory,'stop-request'),stdoutPath:join(directory,'stdout.bin'),stderrPath:join(directory,'stderr.bin'),
  }));
  const workerPath=fileURLToPath(new URL('../packages/core/windows-service-worker.mjs',import.meta.url));
  const bootstrap=spawn(process.execPath,[workerPath,'--bootstrap',specPath],{stdio:'ignore',windowsHide:true});
  const bootstrapPid=bootstrap.pid;
  const exitCode=await new Promise(resolve=>bootstrap.once('close',resolve));
  expect(exitCode).toBe(0);
  const terminalEvidence=()=>{
    try{return existsSync(receiptPath)&&existsSync(statusPath)&&JSON.parse(readFileSync(statusPath,'utf8')).state==='exited';}
    catch{return false;}
  };
  for(let attempt=0;attempt<100&&!terminalEvidence();attempt+=1)await new Promise(resolve=>setTimeout(resolve,50));
  expect(terminalEvidence()).toBe(true);
  const receiptRow=JSON.parse(readFileSync(receiptPath,'utf8'));
  const statusRow=JSON.parse(readFileSync(statusPath,'utf8'));
  expect(receiptRow).toMatchObject({specDigest,exitCode:0,termination:'NONE'});
  expect(statusRow).toMatchObject({specDigest,state:'exited',exitCode:0,termination:'NONE'});
  expect(receiptRow.workerPid).toBeGreaterThan(0);
  expect(receiptRow.workerPid).not.toBe(bootstrapPid);
  expect(receiptRow.childPid).toBeGreaterThan(0);
  expect(readFileSync(join(directory,'stdout.bin'),'utf8')).toBe('bootstrap-ok');
});

it('does not replay the payload when the completed bootstrap task is run again',async()=>{
  const directory=root();
  const specPath=join(directory,'spec.json'),statusPath=join(directory,'status.json'),receiptPath=join(directory,'exit-receipt.json'),stopPath=join(directory,'stop-request'),stdoutPath=join(directory,'stdout.bin');
  const expected='payload-started'+String.fromCharCode(10);
  writeFileSync(specPath,JSON.stringify({
    schemaVersion:1,specDigest,executable:process.execPath,argv:['-e','process.stdout.write("payload-started"+String.fromCharCode(10));setTimeout(()=>{},30000)'],cwd:directory,environment:{},deadlineMs:null,
    statusPath,receiptPath,stopPath,stdoutPath,stderrPath:join(directory,'stderr.bin'),
  }));
  const workerPath=fileURLToPath(new URL('../packages/core/windows-service-worker.mjs',import.meta.url));
  const runBootstrap=async()=>{
    const processHandle=spawn(process.execPath,[workerPath,'--bootstrap',specPath],{stdio:'ignore',windowsHide:true});
    expect(await new Promise(resolve=>processHandle.once('close',resolve))).toBe(0);
  };
  await runBootstrap();
  for(let attempt=0;attempt<100&&(!existsSync(stdoutPath)||readFileSync(stdoutPath,'utf8')!==expected);attempt+=1)await new Promise(resolve=>setTimeout(resolve,50));
  expect(readFileSync(stdoutPath,'utf8')).toBe(expected);
  const firstStatus=JSON.parse(readFileSync(statusPath,'utf8'));
  // Causal no-replay drain (same pattern as the terminal-evidence test below):
  // foreground the second worker so its exit-73 lock refusal is directly
  // observed — the first worker still holds worker-instance.lock, and awaiting
  // the second worker's close is the completed-work drain for the negatives.
  const replayRun=spawn(process.execPath,[workerPath,'--worker',specPath],{stdio:'ignore',windowsHide:true});
  expect(await new Promise(resolve=>replayRun.once('close',resolve))).toBe(73);
  expect(readFileSync(stdoutPath,'utf8')).toBe(expected);
  expect(JSON.parse(readFileSync(statusPath,'utf8'))).toMatchObject({workerPid:firstStatus.workerPid,childPid:firstStatus.childPid});
  writeFileSync(stopPath,'stop');
  for(let attempt=0;attempt<100&&!existsSync(receiptPath);attempt+=1)await new Promise(resolve=>setTimeout(resolve,50));
  expect(JSON.parse(readFileSync(receiptPath,'utf8'))).toMatchObject({workerPid:firstStatus.workerPid,childPid:firstStatus.childPid,termination:'CANCELLED'});
  expect(readFileSync(stdoutPath,'utf8')).toBe(expected);
});

it('does not replace terminal evidence when a completed bootstrap task is run again',async()=>{
  const directory=root();
  const specPath=join(directory,'spec.json'),statusPath=join(directory,'status.json'),receiptPath=join(directory,'exit-receipt.json'),stdoutPath=join(directory,'stdout.bin');
  writeFileSync(specPath,JSON.stringify({
    schemaVersion:1,specDigest,executable:process.execPath,argv:['-e','process.stdout.write(String(process.pid))'],cwd:directory,environment:{},deadlineMs:null,
    statusPath,receiptPath,stopPath:join(directory,'stop-request'),stdoutPath,stderrPath:join(directory,'stderr.bin'),
  }));
  const workerPath=fileURLToPath(new URL('../packages/core/windows-service-worker.mjs',import.meta.url));
  const runBootstrap=async()=>{
    const processHandle=spawn(process.execPath,[workerPath,'--bootstrap',specPath],{stdio:'ignore',windowsHide:true});
    expect(await new Promise(resolve=>processHandle.once('close',resolve))).toBe(0);
  };
  await runBootstrap();
  const terminalEvidence=()=>{
    try{return existsSync(receiptPath)&&existsSync(statusPath)&&JSON.parse(readFileSync(statusPath,'utf8')).state==='exited';}
    catch{return false;}
  };
  for(let attempt=0;attempt<100&&!terminalEvidence();attempt+=1)await new Promise(resolve=>setTimeout(resolve,50));
  expect(terminalEvidence()).toBe(true);
  const firstReceipt=JSON.parse(readFileSync(receiptPath,'utf8'));
  const firstStatus=JSON.parse(readFileSync(statusPath,'utf8'));
  const firstOutput=readFileSync(stdoutPath,'utf8');
  expect(firstOutput).toBe(String(firstReceipt.childPid));
  expect(existsSync(join(directory,'worker-instance.lock'))).toBe(true);
  // Causal no-replay drain: run the second worker in the foreground so its
  // terminal refusal is directly observed instead of guessing at a timing
  // window for the detached grandchild. The retained worker-instance.lock
  // makes the second worker exit 73 before opening any output; awaiting its
  // close is the completed-work drain for the negative assertions below.
  const secondRun=spawn(process.execPath,[workerPath,'--worker',specPath],{stdio:'ignore',windowsHide:true});
  expect(await new Promise(resolve=>secondRun.once('close',resolve))).toBe(73);
  expect(readFileSync(stdoutPath,'utf8')).toBe(firstOutput);
  expect(JSON.parse(readFileSync(receiptPath,'utf8'))).toEqual(firstReceipt);
  expect(JSON.parse(readFileSync(statusPath,'utf8'))).toEqual(firstStatus);
});

it('honors a stop request that exists before the detached worker starts',async()=>{
  const directory=root();
  const specPath=join(directory,'spec.json'),statusPath=join(directory,'status.json'),receiptPath=join(directory,'exit-receipt.json'),stopPath=join(directory,'stop-request'),stdoutPath=join(directory,'stdout.bin');
  writeFileSync(specPath,JSON.stringify({
    schemaVersion:1,specDigest,executable:process.execPath,argv:['-e','process.stdout.write("must-not-start")'],cwd:directory,environment:{},deadlineMs:null,
    statusPath,receiptPath,stopPath,stdoutPath,stderrPath:join(directory,'stderr.bin'),
  }));
  writeFileSync(stopPath,'stop');
  const workerPath=fileURLToPath(new URL('../packages/core/windows-service-worker.mjs',import.meta.url));
  const bootstrap=spawn(process.execPath,[workerPath,'--bootstrap',specPath],{stdio:'ignore',windowsHide:true});
  expect(await new Promise(resolve=>bootstrap.once('close',resolve))).toBe(0);
  const terminalEvidence=()=>{
    try{return existsSync(receiptPath)&&existsSync(statusPath)&&JSON.parse(readFileSync(statusPath,'utf8')).state==='exited';}
    catch{return false;}
  };
  for(let attempt=0;attempt<100&&!terminalEvidence();attempt+=1)await new Promise(resolve=>setTimeout(resolve,50));
  expect(terminalEvidence()).toBe(true);
  expect(JSON.parse(readFileSync(receiptPath,'utf8'))).toMatchObject({specDigest,childPid:null,exitCode:null,termination:'CANCELLED',stopAcknowledged:true});
  expect(JSON.parse(readFileSync(statusPath,'utf8'))).toMatchObject({state:'exited',childPid:null,termination:'CANCELLED'});
  expect(existsSync(stdoutPath)).toBe(false);
});

it('removes the scheduled task when failed-launch stop custody cannot be written',async()=>{
  const directory=root(),jobs=join(directory,'jobs');
  const supervisor=new WindowsTaskSchedulerSupervisor({jobsRoot:jobs});
  const control=supervisor as unknown as {proven:boolean;userIdentity:string|null;runSchtasks(args:string[],timeoutMs?:number):{ok:boolean;stdout:string;stderr:string;status:number|null}};
  control.proven=true;control.userIdentity='DOMAIN\\user';
  const calls:string[]=[];
  control.runSchtasks=(args)=>{
    calls.push(args[0]!);
    if(args[0]==='/Query')return{ok:false,stdout:'',stderr:'',status:1};
    if(args[0]==='/Run'){
      if(existsSync(jobs))for(const entry of readdirSync(jobs))rmSync(join(jobs,entry),{recursive:true,force:true});
      return{ok:false,stdout:'',stderr:'simulated uncertain start',status:1};
    }
    return{ok:true,stdout:'',stderr:'',status:0};
  };
  await expect(supervisor.launch({workId:crypto.randomUUID(),deadlineMs:Date.now()+30_000,spec:{executable:process.execPath,argv:['-e','0'],cwd:directory}})).rejects.toThrowError(expect.objectContaining({code:'CLEANUP_FAILED'}));
  expect(calls).toContain('/End');
  expect(calls).toContain('/Delete');
});
