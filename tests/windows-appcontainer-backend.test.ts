import {existsSync,readdirSync,readFileSync,statSync} from 'node:fs';
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir,release} from 'node:os';
import {join} from 'node:path';
import {sha256Hex, sha256Hex as sha256} from '../packages/core/hash.ts';
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {createWindowsAppContainerBackend,sweepWindowsAppContainerOrphans,windowsAppContainerConfigurationSha256,type WindowsAppContainerApprovedBackendConfiguration} from '../packages/core/windows-appcontainer-backend.ts';
import {WindowsTaskSchedulerSupervisor} from '../packages/core/windows-task-scheduler-supervisor.ts';
import {hasCurrentPlatformProof,selectBackend} from '../packages/core/execution-policy.ts';
import {createApprovalFence} from '../packages/core/windows-appcontainer-approval-fence.ts';

const GIT='a'.repeat(40),PROOF_REF='unit-appcontainer-proof';
function configuration(launcherPath='C:/launcher.exe',launcherSha256='e'.repeat(64),overrides:Partial<WindowsAppContainerApprovedBackendConfiguration>={}):WindowsAppContainerApprovedBackendConfiguration{
  return{backendId:'windows-appcontainer-v1',launcherPath,launcherSha256,launcherSourceBlobSha:GIT,backendSourceBlobSha:GIT,proofScriptBlobSha:GIT,osRelease:release(),platformProofRef:PROOF_REF,...overrides};
}
function options(overrides:Record<string,unknown>={}){
  return{backendId:'windows-appcontainer-v1',launcherPath:'C:/launcher.exe',stagingRoot:join(tmpdir(),'appc-unit-staging'),installed:true,approved:true,proof:null,approvedConfiguration:configuration(),...overrides};
}
function request(over:Record<string,unknown>={}){
  return{profileId:'WORKSPACE_EXECUTE_NO_NETWORK',profileVersion:1,executable:process.execPath,executableSha256:'0'.repeat(64),argv:[],cwd:tmpdir(),readRoots:[],writeRoots:[],networkPolicy:{mode:'none' as const},secretRefs:[],environment:{},timeoutMs:20_000,rootIdentities:[],executableIdentity:{dev:'',ino:''},signal:new AbortController().signal,assertCurrent:()=>{},...over};
}

describe('Windows AppContainer backend configuration',()=>{
  it('is a distinct backend id from the Docker container lane',()=>{
    expect(()=>createWindowsAppContainerBackend(options({backendId:'windows-docker-container-v1'}) as never)).toThrow(/AppContainer backend/);
    expect(()=>createWindowsAppContainerBackend(options({approvedConfiguration:{...configuration(),backendId:'windows-docker-container-v1'}}) as never)).toThrow(/AppContainer backend/);
  });
  it('requires exact digests and a matching launcher path',()=>{
    expect(()=>createWindowsAppContainerBackend(options({approvedConfiguration:configuration('C:/launcher.exe','not-a-digest')}) as never)).toThrow(/launcherSha256/);
    for(const field of ['launcherSourceBlobSha','backendSourceBlobSha','proofScriptBlobSha'] as const)
      expect(()=>createWindowsAppContainerBackend(options({approvedConfiguration:configuration(undefined,undefined,{[field]:'x'})}) as never)).toThrow(new RegExp(field));
    expect(()=>createWindowsAppContainerBackend(options({launcherPath:'C:/other.exe'}) as never)).toThrow(/launcher path/);
  });
  it('never self-approves and stays unselectable without operator approval',()=>{
    const backend=createWindowsAppContainerBackend(options({installed:false,approved:false}) as never);
    expect(backend.installed).toBe(false);expect(backend.approved).toBe(false);
    expect(selectBackend('windows-appcontainer-v1',[backend]).status).toBe('BLOCKED_BACKEND_SELECTION');
    expect(selectBackend(null,[backend]).status).toBe('UNSUPPORTED_BACKEND');
  });
  it('binds a platform proof to the exact configuration, source and proof script',()=>{
    const digest=windowsAppContainerConfigurationSha256(configuration());
    const proof={platformProofRef:PROOF_REF,platform:'win32',status:'PASS' as const,recordedAt:'2026-12-02T00:00:00Z',backendId:'windows-appcontainer-v1',backendConfigurationSha256:digest,backendSourceBlobSha:GIT,proofScriptBlobSha:GIT};
    const backend=createWindowsAppContainerBackend(options({proof}) as never);
    expect(backend.configurationDigest).toBe(digest);
    expect(hasCurrentPlatformProof(backend)).toBe(process.platform==='win32');
    expect(hasCurrentPlatformProof({...backend,proof:{...proof,backendConfigurationSha256:'0'.repeat(64)}})).toBe(false);
    for(const mutate of [{backendConfigurationSha256:'1'.repeat(64)},{backendSourceBlobSha:'b'.repeat(40)},{proofScriptBlobSha:'b'.repeat(40)},{platformProofRef:'other'},{backendId:'windows-docker-container-v1'}])
      expect(()=>createWindowsAppContainerBackend(options({proof:{...proof,...mutate}}) as never)).toThrow(/not bound/);
  });
  it('refuses nonempty secretRefs before any launcher call on every launch path',async()=>{
    const backend=createWindowsAppContainerBackend(options() as never);
    expect(backend.secretDelivery).toBe('none');
    const secret=request({secretRefs:['api-token'],environment:{API_TOKEN:'must-not-be-delivered'}});
    await expect(backend.launchObserved(secret as never)).rejects.toMatchObject({code:'SECRET_REFS_UNSUPPORTED'});
    await expect(backend.launchInteractive(secret as never)).rejects.toMatchObject({code:'SECRET_REFS_UNSUPPORTED'});
    await expect(backend.launch({...secret} as never)).rejects.toMatchObject({code:'SECRET_REFS_UNSUPPORTED'});
    await expect(backend.prepareServiceLaunch({...secret,workId:'secret-service'} as never)).rejects.toMatchObject({code:'SECRET_REFS_UNSUPPORTED'});
    await expect(backend.launchObserved(request({secretRefs:undefined}) as never)).rejects.toMatchObject({code:'SECRET_REFS_UNSUPPORTED'});
  });
  it.skipIf(process.platform!=='win32')('fails closed for network allowlists before any launcher call',async()=>{
    const backend=createWindowsAppContainerBackend(options() as never);
    await expect(backend.launchObserved(request({networkPolicy:{mode:'allowlist',origins:['https://example.com']}}) as never)).rejects.toMatchObject({code:'UNSUPPORTED_BACKEND'});
  });
});

const nativeAvailable=process.platform==='win32'&&process.arch==='x64'&&!!process.env.SystemRoot&&existsSync(join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'));
describe.skipIf(!nativeAvailable)('Windows AppContainer backend native launch',()=>{
  let root='',launcher='',launcherSha256='';
  beforeAll(async()=>{
    root=await mkdtemp(join(tmpdir(),'appc-native-'));
    const {buildWindowsAppContainerLauncher}=await import('../scripts/build-windows-appcontainer-launcher.ts');
    const built=await buildWindowsAppContainerLauncher(join(root,'bin','gen-appcontainer-launcher.exe'));
    launcher=built.artifact;launcherSha256=built.sha256;
  },120_000);
  afterAll(async()=>{if(root)await rm(root,{recursive:true,force:true,maxRetries:5});});
  async function nativeFixture(name:string){
    const base=join(root,name),workspace=join(base,'workspace'),outside=join(base,'outside');
    await mkdir(workspace,{recursive:true});await mkdir(outside,{recursive:true});
    await writeFile(join(outside,'secret.txt'),'outside-secret');
    const backend=createWindowsAppContainerBackend({backendId:'windows-appcontainer-v1',launcherPath:launcher,stagingRoot:join(base,'staging'),installed:true,approved:false,proof:null,approvedConfiguration:configuration(launcher,launcherSha256)});
    const executableSha256=sha256(await readFile(process.execPath));
    return{base,workspace,outside,backend,executableSha256};
  }
  async function directLauncher(f:{base:string;workspace:string},profile:string,script:string){
    const {spawn}=await import('node:child_process');
    const staging=join(f.base,'staging'),ledger=join(staging,'ledger'),status=join(staging,profile+'.status.json'),env=join(staging,profile+'.env.txt');
    await mkdir(staging,{recursive:true});
    const node=join(f.workspace,'node.exe');
    if(!existsSync(node))await copyFile(process.execPath,node);
    const scriptName=profile+'.js';await writeFile(join(f.workspace,scriptName),script);
    await writeFile(env,'SystemRoot='+(process.env.SystemRoot??'C:/Windows')+'\nLOCALAPPDATA='+staging);
    const child=spawn(launcher,['run','--profile',profile,'--ledger',ledger,'--cwd',f.workspace,'--status',status,'--env-file',env,'--timeout-ms','60000','--rw',f.workspace,'--',node,'--preserve-symlinks','--preserve-symlinks-main',scriptName],{stdio:['ignore','pipe','pipe'],windowsHide:true});
    let output='';child.stdout!.on('data',chunk=>{output+=chunk});child.stderr!.on('data',chunk=>{output+=chunk});
    const exit=new Promise<number|null>(resolve=>child.once('exit',resolve));
    return{child,exit,ledger,status,output:()=>output,staging};
  }
  async function directStatus(path:string,state='RUNNING'){
    for(let attempt=0;attempt<480;attempt++){
      try{const parsed=JSON.parse(await readFile(path,'utf8'));if(parsed.state===state)return parsed;}catch{}
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    throw new Error('direct launcher status not observed: '+state);
  }
  it('confines file access to the declared root and cleans up the AppContainer profile',async()=>{
    const f=await nativeFixture('confine');
    await writeFile(join(f.workspace,'p.js'),"const fs=require('fs');fs.writeFileSync('in.txt','ok');let r;try{fs.readFileSync(process.argv[2]);r='READ'}catch(e){r=e.code}let w;try{fs.writeFileSync(process.argv[3],'x');w='WROTE'}catch(e){w=e.code}console.log('RESULT',r,w)");
    const {spawnSync}=await import('node:child_process');
    const dacl=(path:string)=>spawnSync('powershell',['-NoProfile','-NonInteractive','-Command','(Get-Acl -LiteralPath $env:M03_ACL_PATH).Sddl'],{encoding:'utf8',windowsHide:true,env:{...process.env,M03_ACL_PATH:path}}).stdout.trim();
    const beforeRoot=dacl(f.workspace),beforeFile=dacl(join(f.workspace,'p.js'));
    const launched=await f.backend.launchObserved(request({executableSha256:f.executableSha256,argv:['--preserve-symlinks','--preserve-symlinks-main','p.js',join(f.outside,'secret.txt'),join(f.outside,'escape.txt')],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace]}) as never);
    expect(launched.identityToken).toMatch(/^windows-appcontainer:S-1-15-2-/);
    expect(await launched.wait()).toEqual({exitCode:0,termination:'NONE'});
    expect((await launched.log()).text).toContain('RESULT EPERM EPERM');
    await launched.terminate();
    expect(await readFile(join(f.workspace,'in.txt'),'utf8')).toBe('ok');
    expect(existsSync(join(f.outside,'escape.txt'))).toBe(false);
    expect(dacl(f.workspace)).toBe(beforeRoot);
    expect(dacl(join(f.workspace,'p.js'))).toBe(beforeFile);
  },60_000);
  it('removes profile liveness artifacts after forced termination',async()=>{
    const f=await nativeFixture('forced-liveness');
    await writeFile(join(f.workspace,'long.js'),'setInterval(()=>{},1000)');
    const launched=await f.backend.launchObserved(request({executableSha256:f.executableSha256,argv:['--preserve-symlinks','--preserve-symlinks-main','long.js'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace]}) as never);
    const ledger=join(f.base,'staging','ledger');
    const live=readdirSync(ledger).find(name=>name.endsWith('.live'));
    expect(live).toBeTruthy();
    await launched.terminate();
    await expect(launched.wait()).resolves.toEqual({exitCode:null,termination:'CANCELLED'});
    expect(existsSync(join(ledger,live!))).toBe(false);
    expect(readdirSync(ledger).filter(name=>name.startsWith(live!.slice(0,-5)))).toEqual([]);
  },60_000);
  it('terminates the owning launcher when the stop marker cannot be written',async()=>{
    const f=await nativeFixture('stop-marker-blocked');
    await writeFile(join(f.workspace,'long.js'),'setInterval(()=>{},1000)');
    const launched=await f.backend.launchObserved(request({executableSha256:f.executableSha256,argv:['--preserve-symlinks','--preserve-symlinks-main','long.js'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace],timeoutMs:300_000}) as never);
    const staging=join(f.base,'staging');
    let statusPath='';
    for(let attempt=0;attempt<400&&!statusPath;attempt++){
      try{
        for(const entry of readdirSync(staging,{withFileTypes:true})){
          if(!entry.isDirectory()||!entry.name.startsWith('gen-m03-'))continue;
          const candidate=join(staging,entry.name,'status.json');
          try{
            const status=JSON.parse(await readFile(candidate,'utf8'));
            if(status.state==='RUNNING'){statusPath=candidate;break;}
          }catch{}
        }
      }catch{}
      if(!statusPath)await new Promise(resolve=>setTimeout(resolve,10));
    }
    expect(statusPath).not.toBe('');
    await mkdir(statusPath+'.stop',{recursive:true});
    await launched.terminate();
    await expect(launched.wait()).rejects.toMatchObject({code:'VERIFICATION_BACKEND_FAILED'});
    expect(await launched.tree()).toEqual([]);
  },60_000);

  it('does not cancel a payload that already exited before the stop request',async()=>{
    const f=await nativeFixture('already-exited-stop');
    await writeFile(join(f.workspace,'done.js'),"process.exit(0)");
    const launched=await f.backend.launchObserved(request({executableSha256:f.executableSha256,argv:['--preserve-symlinks','--preserve-symlinks-main','done.js'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace]}) as never);
    await expect(launched.wait()).resolves.toEqual({exitCode:0,termination:'NONE'});
    await launched.terminate();
    await expect(launched.wait()).resolves.toEqual({exitCode:0,termination:'NONE'});
  },60_000);

  it('revokes every owned live launch of every consumer on approval lapse and admits no new launch',async()=>{
    const f=await nativeFixture('revoke');
    const lapse=createApprovalFence({statementId:'00000000-0000-4000-8000-000000000003',supersessionEpoch:1,notAfter:new Date(Date.now()+86_400_000).toISOString(),keys:[]},async()=>({status:'UNAVAILABLE',reason:'synthetic'}),{setTimer:()=>({cancel:()=>{}})});
    const backend=createWindowsAppContainerBackend({backendId:'windows-appcontainer-v1',launcherPath:launcher,stagingRoot:join(f.base,'staging-fenced'),installed:true,approved:false,proof:null,approvedConfiguration:configuration(launcher,launcherSha256),fence:lapse});
    const second=join(f.base,'workspace2');await mkdir(second,{recursive:true});
    for(const dir of [f.workspace,second])await writeFile(join(dir,'hang.js'),"setInterval(()=>{},1000)");
    const launch=(cwd=f.workspace)=>backend.launchObserved(request({executableSha256:f.executableSha256,argv:['--preserve-symlinks','--preserve-symlinks-main','hang.js'],cwd,readRoots:[cwd],writeRoots:[cwd],timeoutMs:300_000}) as never);
    // Two consumers (e.g. verification and background work) share one backend.
    const a=await launch(),b=await launch(second);
    expect(backend.revocationOutcome()).toBeNull();
    lapse.revoke({state:'REVOKED',reason:'synthetic statement revocation'});
    await expect(a.wait()).rejects.toMatchObject({code:'APPROVAL_LAPSED'});
    await expect(b.wait()).rejects.toMatchObject({code:'APPROVAL_LAPSED'});
    await expect(backend.revocationOutcome()).resolves.toBe('CONFIRMED');
    await expect(launch()).rejects.toMatchObject({code:'APPROVAL_LAPSED'});
    expect(()=>backend.assertCurrent()).toThrow(expect.objectContaining({code:'APPROVAL_LAPSED'}));
  },120_000);
  it('does not report CONFIRMED before a launch that was still starting at the lapse has settled',async()=>{
    const f=await nativeFixture('mid-start');
    const lapse=createApprovalFence({statementId:'00000000-0000-4000-8000-000000000004',supersessionEpoch:1,notAfter:new Date(Date.now()+86_400_000).toISOString(),keys:[]},async()=>({status:'UNAVAILABLE',reason:'synthetic'}),{setTimer:()=>({cancel:()=>{}})});
    const backend=createWindowsAppContainerBackend({backendId:'windows-appcontainer-v1',launcherPath:launcher,stagingRoot:join(f.base,'staging-mid'),installed:true,approved:false,proof:null,approvedConfiguration:configuration(launcher,launcherSha256),fence:lapse});
    await writeFile(join(f.workspace,'hang.js'),"setInterval(()=>{},1000)");
    let settled=false;
    const starting=backend.launchObserved(request({executableSha256:f.executableSha256,argv:['--preserve-symlinks','--preserve-symlinks-main','hang.js'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace],timeoutMs:300_000}) as never).finally(()=>{settled=true;});
    void starting.catch(()=>{});
    lapse.revoke({state:'REVOKED',reason:'synthetic revocation while the launch is starting'});
    const outcome=await backend.revocationOutcome();
    expect(settled).toBe(true);
    expect(outcome).toBe('CONFIRMED');
    await expect(starting).rejects.toMatchObject({code:'APPROVAL_LAPSED'});
    expect(existsSync(join(f.base,'staging-mid'))?readdirSync(join(f.base,'staging-mid')).filter(name=>name!=='ledger'):[]).toEqual([]);
  },120_000);
  it('terminates a launch whose approval lapsed during the launcher status wait',async()=>{
    const f=await nativeFixture('status-lapse');
    let calls=0;
    const fence={assertCurrent(){if(++calls>=3)throw Object.assign(new Error('synthetic lapse during the status wait'),{code:'APPROVAL_LAPSED'});},onLapse:()=>()=>{}};
    const backend=createWindowsAppContainerBackend({backendId:'windows-appcontainer-v1',launcherPath:launcher,stagingRoot:join(f.base,'staging-lapse'),installed:true,approved:false,proof:null,approvedConfiguration:configuration(launcher,launcherSha256),fence});
    await writeFile(join(f.workspace,'beat.js'),"const fs=require('fs');setInterval(()=>fs.appendFileSync('beat.txt','.'),50)");
    await expect(backend.launchObserved(request({executableSha256:f.executableSha256,argv:['--preserve-symlinks','--preserve-symlinks-main','beat.js'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace]}) as never)).rejects.toMatchObject({code:'APPROVAL_LAPSED'});
    expect(calls).toBe(3);
    const size=()=>existsSync(join(f.workspace,'beat.txt'))?statSync(join(f.workspace,'beat.txt')).size:0;
    // Intentional calibrated residual (H18): this negative has no causal drain —
    // the rejected launch returns no handle to a possibly-spawned child, so the
    // only evidence of an orphaned writer is the absence of new beats. 600 ms is
    // 12x the 50 ms beat interval, far beyond worst-case write latency after the
    // rejection; shrinking it further would not change what is being awaited.
    const before=size();await new Promise(resolve=>setTimeout(resolve,600));
    expect(size()).toBe(before);
  },120_000);
  it('prepares and runs a confined durable service plan with exact teardown',async()=>{
    const f=await nativeFixture('service-plan');
    await writeFile(join(f.workspace,'runsvc.cmd'),'@echo off\r\necho service-confined-output\r\necho ok>done.txt\r\n');
    const cmd=join(process.env.SystemRoot??'C:/Windows','System32','cmd.exe');
    const cmdSha256=sha256(readFileSync(cmd));
    const launchRequest={workId:'native-service-plan-'+Date.now(),executable:cmd,executableSha256:cmdSha256,argv:['/c','runsvc.cmd'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace]};
    const plan=await f.backend.prepareServiceLaunch(request(launchRequest) as never);
    expect(plan.executable).toBe(launcher);
    expect(plan.argv[0]).toBe('run');
    expect(plan.argv).toContain('--profile');
    expect(plan.argv).toContain('--');
    expect(plan.teardown?.executable).toBe(process.execPath);
    const schtasks=join(process.env.SystemRoot??'C:/Windows','System32','schtasks.exe');
    const supervisor=new WindowsTaskSchedulerSupervisor({jobsRoot:join(f.base,'service-jobs'),expectedSchtasksSha256:sha256Hex(readFileSync(schtasks))});
    expect(supervisor.proven).toBe(true);
    const workId='native-appcontainer-service-'+Date.now()+'-'+Math.random().toString(16).slice(2);
    let metadata:null|{adapterId:string;jobName:string;specDigest:string;registeredAt:string}=null;
    const launched=await supervisor.launch({workId,spec:plan,deadlineMs:Date.now()+60_000,onJobRegistered:job=>{metadata=job;}});
    expect(await launched.process.wait()).toEqual({exitCode:0,termination:'NONE'});
    expect((await readFile(join(f.workspace,'done.txt'),'utf8')).trim()).toBe('ok');
    expect((await launched.process.log()).text).toContain('service-confined-output');
    expect(metadata).not.toBeNull();
    if(metadata)await supervisor.unregister(metadata);
    const profile=plan.argv[plan.argv.indexOf('--profile')+1]!;
    expect(existsSync(join(f.base,'staging',profile))).toBe(false);
    expect(existsSync(join(f.base,'staging','ledger',profile+'.ledger'))).toBe(false);
  },120_000);
  it('confirms AppContainer service teardown after cancellation',async()=>{
    const f=await nativeFixture('service-cancel');
    await writeFile(join(f.workspace,'runhang.cmd'),'@echo off\r\necho service-ready\r\n:loop\r\ngoto loop\r\n');
    const cmd=join(process.env.SystemRoot??'C:/Windows','System32','cmd.exe');
    const plan=await f.backend.prepareServiceLaunch(request({workId:'native-service-cancel-'+Date.now(),executable:cmd,executableSha256:sha256(readFileSync(cmd)),argv:['/c','runhang.cmd'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace]}) as never);
    const schtasks=join(process.env.SystemRoot??'C:/Windows','System32','schtasks.exe');
    const supervisor=new WindowsTaskSchedulerSupervisor({jobsRoot:join(f.base,'service-jobs'),expectedSchtasksSha256:sha256Hex(readFileSync(schtasks))});
    const workId='native-appcontainer-cancel-'+Date.now()+'-'+Math.random().toString(16).slice(2);
    let metadata:null|{adapterId:string;jobName:string;specDigest:string;registeredAt:string}=null;
    const launched=await supervisor.launch({workId,spec:plan,deadlineMs:Date.now()+60_000,onJobRegistered:job=>{metadata=job;}});
    for(let attempt=0;attempt<50;attempt++){
      if((await launched.process.log()).text.includes('service-ready'))break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    await launched.process.terminate();
    const outcome=await launched.process.wait();
    expect(outcome.termination).toBe('CANCELLED');
    expect((await launched.process.log()).text).toContain('service-ready');
    expect(metadata).not.toBeNull();
    if(metadata)await supervisor.unregister(metadata);
    const profile=plan.argv[plan.argv.indexOf('--profile')+1]!;
    expect(existsSync(join(f.base,'staging',profile))).toBe(false);
    expect(existsSync(join(f.base,'staging','ledger',profile+'.ledger'))).toBe(false);
  },120_000);
  it('does not sweep live cross-session service grants',async()=>{
    const f=await nativeFixture('service-live-sweep');
    const crlf=String.fromCharCode(13,10);
    await writeFile(join(f.workspace,'runwatch.cmd'),'@echo off'+crlf+'echo service-ready'+crlf+':loop'+crlf+'if exist go.txt ('+crlf+'echo swept-still-allowed>after-sweep.txt'+crlf+'exit'+crlf+')'+crlf+'goto loop'+crlf);
    const cmd=join(process.env.SystemRoot??'C:/Windows','System32','cmd.exe');
    const plan=await f.backend.prepareServiceLaunch(request({workId:'native-service-live-sweep-'+Date.now(),executable:cmd,executableSha256:sha256(readFileSync(cmd)),argv:['/c','runwatch.cmd'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace]}) as never);
    const schtasks=join(process.env.SystemRoot??'C:/Windows','System32','schtasks.exe');
    const supervisor=new WindowsTaskSchedulerSupervisor({jobsRoot:join(f.base,'service-jobs'),expectedSchtasksSha256:sha256Hex(readFileSync(schtasks))});
    const workId='native-appcontainer-live-sweep-'+Date.now()+'-'+Math.random().toString(16).slice(2);
    let metadata:null|{adapterId:string;jobName:string;specDigest:string;registeredAt:string}=null;
    const launched=await supervisor.launch({workId,spec:plan,deadlineMs:Date.now()+60_000,onJobRegistered:job=>{metadata=job;}});
    for(let attempt=0;attempt<50;attempt++){
      if((await launched.process.log()).text.includes('service-ready'))break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    expect((await launched.process.log()).text).toContain('service-ready');
    await expect(sweepWindowsAppContainerOrphans(launcher,join(f.base,'staging'))).resolves.toEqual({swept:0});
    await writeFile(join(f.workspace,'go.txt'),'go');
    for(let attempt=0;attempt<50&&!existsSync(join(f.workspace,'after-sweep.txt'));attempt++)await new Promise(resolve=>setTimeout(resolve,100));
    expect(existsSync(join(f.workspace,'after-sweep.txt'))).toBe(true);
    await launched.process.wait();
    expect(metadata).not.toBeNull();
    if(metadata)await supervisor.unregister(metadata);
  },120_000);
  it('revokes a live durable service on approval lapse',async()=>{
    const f=await nativeFixture('service-revoke');
    const crlf=String.fromCharCode(13,10);
    await writeFile(join(f.workspace,'runhang.cmd'),'@echo off'+crlf+'echo service-ready'+crlf+':loop'+crlf+'goto loop'+crlf);
    const lapse=createApprovalFence({statementId:'00000000-0000-4000-8000-000000000005',supersessionEpoch:1,notAfter:new Date(Date.now()+86_400_000).toISOString(),keys:[]},async()=>({status:'UNAVAILABLE',reason:'synthetic'}),{setTimer:()=>({cancel:()=>{}})});
    const staging=join(f.base,'staging-fenced');
    const backend=createWindowsAppContainerBackend({backendId:'windows-appcontainer-v1',launcherPath:launcher,stagingRoot:staging,installed:true,approved:false,proof:null,approvedConfiguration:configuration(launcher,launcherSha256),fence:lapse});
    const cmd=join(process.env.SystemRoot??'C:/Windows','System32','cmd.exe');
    const plan=await backend.prepareServiceLaunch(request({workId:'native-service-revoke-'+Date.now(),executable:cmd,executableSha256:sha256(readFileSync(cmd)),argv:['/c','runhang.cmd'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace]}) as never);
    const schtasks=join(process.env.SystemRoot??'C:/Windows','System32','schtasks.exe');
    const supervisor=new WindowsTaskSchedulerSupervisor({jobsRoot:join(f.base,'service-jobs'),expectedSchtasksSha256:sha256Hex(readFileSync(schtasks))});
    let metadata:null|{adapterId:string;jobName:string;specDigest:string;registeredAt:string}=null;
    const launched=await supervisor.launch({workId:'native-appcontainer-revoke-'+Date.now()+'-'+Math.random().toString(16).slice(2),spec:plan,deadlineMs:Date.now()+60_000,onJobRegistered:job=>{metadata=job;}});
    for(let attempt=0;attempt<50;attempt++){
      if((await launched.process.log()).text.includes('service-ready'))break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    expect((await launched.process.log()).text).toContain('service-ready');
    lapse.revoke({state:'REVOKED',reason:'synthetic statement revocation'});
    await expect(backend.revocationOutcome()).resolves.toBe('CONFIRMED');
    await launched.process.wait();
    expect(metadata).not.toBeNull();
    if(metadata)await supervisor.unregister(metadata);
    const profile=plan.argv[plan.argv.indexOf('--profile')+1]!;
    expect(existsSync(join(staging,profile))).toBe(false);
    expect(existsSync(join(staging,'ledger',profile+'.ledger'))).toBe(false);
    expect(existsSync(join(staging,'ledger',profile+'.live'))).toBe(false);
  },120_000);
  it('revokes a launcher that is still waiting for an overlapping root',async()=>{
    const f=await nativeFixture('waiting-revoke');
    const {spawnSync}=await import('node:child_process');
    const {randomBytes}=await import('node:crypto');
    await writeFile(join(f.workspace,'hang.js'),'setInterval(()=>{},1000)');
    const first=await f.backend.launchObserved(request({executableSha256:f.executableSha256,argv:['--preserve-symlinks','--preserve-symlinks-main','hang.js'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace],timeoutMs:300_000}) as never);
    try{
      const profile='gen-m03-'+randomBytes(12).toString('hex');
      const waiting=await directLauncher(f,profile,'setInterval(()=>{},1000)');
      const ledgerPath=join(waiting.ledger,profile+'.ledger');
      let ledgerText='';
      for(let attempt=0;attempt<240;attempt++){
        try{ledgerText=await readFile(ledgerPath,'utf8');if(ledgerText.includes('state waiting'))break;}catch{}
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      expect(ledgerText).toContain('state waiting');
      expect(existsSync(waiting.status)).toBe(false);
      const dacl=(path:string)=>spawnSync('powershell',['-NoProfile','-NonInteractive','-Command','(Get-Acl -LiteralPath $env:M03_ACL_PATH).Sddl'],{encoding:'utf8',windowsHide:true,env:{...process.env,M03_ACL_PATH:path}}).stdout.trim();
      const rootDaclBefore=dacl(f.workspace), childDaclBefore=dacl(join(f.workspace,'hang.js'));
      const revoke=spawnSync(launcher,['revoke','--profile',profile,'--ledger',waiting.ledger],{encoding:'utf8',windowsHide:true,timeout:60_000});
      expect(revoke.status).toBe(0);
      expect(revoke.stdout+revoke.stderr).toContain('GEN_APPC_REVOKE_OK');
      for(let attempt=0;attempt<200&&waiting.child.exitCode===null;attempt++)await new Promise(resolve=>setTimeout(resolve,25));
      expect(waiting.child.exitCode).not.toBeNull();
      expect(existsSync(ledgerPath)).toBe(false);
      expect(dacl(f.workspace)).toBe(rootDaclBefore);
      expect(dacl(join(f.workspace,'hang.js'))).toBe(childDaclBefore);
    }finally{await first.terminate().catch(()=>{});}
  },120_000);

  it('cleans a dead overlapping launch before snapshotting and restores no stale grants',async()=>{
    const f=await nativeFixture('dead-overlap-cleanup');
    const {spawnSync}=await import('node:child_process');
    const {randomBytes}=await import('node:crypto');
    const dacl=(path:string)=>spawnSync('powershell',['-NoProfile','-NonInteractive','-Command','(Get-Acl -LiteralPath $env:M03_ACL_PATH).Sddl'],{encoding:'utf8',windowsHide:true,env:{...process.env,M03_ACL_PATH:path}}).stdout.trim();
    const before=dacl(f.workspace);
    const firstProfile='gen-m03-'+randomBytes(12).toString('hex');
    const first=await directLauncher(f,firstProfile,'setInterval(()=>{},1000)');
    const firstStatus=await directStatus(first.status);
    expect(firstStatus.state).toBe('RUNNING');
    spawnSync('taskkill',['/pid',String(first.child.pid),'/f'],{windowsHide:true});
    await Promise.race([first.exit,new Promise(resolve=>setTimeout(resolve,5_000))]);
    expect(existsSync(join(first.ledger,firstProfile+'.ledger'))).toBe(true);
    const secondProfile='gen-m03-'+randomBytes(12).toString('hex');
    const second=await directLauncher(f,secondProfile,"const fs=require('fs');setInterval(()=>{try{fs.appendFileSync('beats.txt','x')}catch{}},40);setInterval(()=>{},1000)");
    await directStatus(second.status);
    // Reservation itself must remove the dead overlap before taking the new snapshot.
    expect(existsSync(join(first.ledger,firstProfile+'.ledger'))).toBe(false);
    for(let attempt=0;attempt<100&&!existsSync(join(f.workspace,'beats.txt'));attempt++)await new Promise(resolve=>setTimeout(resolve,25));
    const beatPath=join(f.workspace,'beats.txt');
    expect(existsSync(beatPath)).toBe(true);
    const sizeBefore=statSync(beatPath).size;
    // A late external cleanup for the dead service must no longer erase the live waiter's grant.
    const late=spawnSync(launcher,['cleanup','--profile',firstProfile,'--ledger',first.ledger,'--rw',f.workspace],{encoding:'utf8',windowsHide:true,timeout:60_000});
    expect(late.status).toBe(0);
    // Causal positive liveness: poll for the next beat instead of guessing a
    // fixed window; the live waiter appends on its own beat interval.
    await vi.waitFor(()=>expect(statSync(beatPath).size).toBeGreaterThan(sizeBefore),{timeout:5000,interval:25});
    const revoke=spawnSync(launcher,['revoke','--profile',secondProfile,'--ledger',second.ledger],{encoding:'utf8',windowsHide:true,timeout:60_000});
    expect(revoke.status).toBe(0);
    expect(dacl(f.workspace)).toBe(before);
  },120_000);

  it('does not rewrite root ACLs when snapshotting fails before any grant',async()=>{
    const f=await nativeFixture('failed-snapshot-cleanup');
    const {spawnSync}=await import('node:child_process');
    const {randomBytes}=await import('node:crypto');
    const junction=join(f.workspace,'reparse-junction');
    const link=spawnSync('powershell',['-NoProfile','-NonInteractive','-Command',`New-Item -ItemType Junction -Path '${junction.replace(/'/g,"''")}' -Target '${f.outside.replace(/'/g,"''")}' | Out-Null`],{encoding:'utf8',windowsHide:true});
    expect(link.status).toBe(0);
    const dacl=(path:string)=>spawnSync('powershell',['-NoProfile','-NonInteractive','-Command','(Get-Acl -LiteralPath $env:M03_ACL_PATH).Sddl'],{encoding:'utf8',windowsHide:true,env:{...process.env,M03_ACL_PATH:path}}).stdout.trim();
    const beforeRoot=dacl(f.workspace),beforeFile=dacl(join(f.workspace,'reparse-junction'));
    const profile='gen-m03-'+randomBytes(12).toString('hex');
    const direct=await directLauncher(f,profile,'process.exit(0)');
    const exit=await Promise.race([direct.exit.then(value=>({value})),new Promise<{timeout:true}>(resolve=>setTimeout(()=>resolve({timeout:true}),20_000))]);
    expect(exit).not.toEqual({timeout:true});
    expect((exit as {value:number|null}).value).not.toBe(0);
    expect(direct.output()).not.toContain('DACL snapshot missing');
    expect(dacl(f.workspace)).toBe(beforeRoot);
    expect(dacl(junction)).toBe(beforeFile);
    expect(existsSync(join(direct.ledger,profile+'.ledger'))).toBe(false);
  },60_000);

  it('never exposes a missing-status gap during launcher exit publication',async()=>{
    const f=await nativeFixture('atomic-status');
    const {spawn}=await import('node:child_process');
    const {randomBytes}=await import('node:crypto');
    const watcherPath=join(f.base,'watch-status.js');
    await writeFile(watcherPath,"const fs=require('fs');const [path,out]=process.argv.slice(2);let seen=false,gap=false,invalid=0,reads=0,exitedAt=0;const end=Date.now()+12000;while(Date.now()<end){try{const s=JSON.parse(fs.readFileSync(path,'utf8'));seen=true;reads++;if(s.state==='EXITED'&&!exitedAt)exitedAt=Date.now();if(exitedAt&&Date.now()-exitedAt>250)break}catch(e){if(seen&&e.code==='ENOENT')gap=true;else if(seen)invalid++}}fs.writeFileSync(out,JSON.stringify({seen,gap,invalid,reads}))");
    for(let round=0;round<4;round++){
      const profile='gen-m03-'+randomBytes(12).toString('hex');
      const status=join(f.base,'staging',profile+'.status.json'),resultPath=join(f.base,'watch-'+round+'.json'),releaseName='release-'+round;
      const payload=`const fs=require('fs');const timer=setInterval(()=>{try{if(fs.existsSync(${JSON.stringify(releaseName)})){clearInterval(timer);process.exit(0)}}catch{}},5)`;
      const direct=await directLauncher(f,profile,payload);
      await directStatus(status);
      const watcher=spawn(process.execPath,[watcherPath,status,resultPath],{stdio:'ignore',windowsHide:true});
      await writeFile(join(f.workspace,releaseName),'');
      const watcherExit=new Promise<number|null>(resolve=>watcher.once('exit',resolve));
      const directExit=await Promise.race([direct.exit.then(()=> 'direct' as const),new Promise<'timeout'>(resolve=>setTimeout(()=>resolve('timeout'),10_000))]);
      expect(directExit).toBe('direct');
      const watcherDone=await Promise.race([watcherExit.then(()=> 'watcher' as const),new Promise<'timeout'>(resolve=>setTimeout(()=>resolve('timeout'),14_000))]);
      expect(watcherDone).toBe('watcher');
      const result=JSON.parse(await readFile(resultPath,'utf8'));
      expect(result).toMatchObject({seen:true,gap:false,invalid:0});
      expect(result.reads).toBeGreaterThan(0);
    }
  },120_000);

  it('builds byte-identical launchers from the same source',async()=>{
    const {buildWindowsAppContainerLauncher}=await import('../scripts/build-windows-appcontainer-launcher.ts');
    const again=await buildWindowsAppContainerLauncher(join(root,'bin2','gen-appcontainer-launcher.exe'));
    expect(again.sha256).toBe(launcherSha256);
  },120_000);
  it('refuses a staging root that overlaps a declared root',async()=>{
    const f=await nativeFixture('overlap');
    const inside=createWindowsAppContainerBackend({backendId:'windows-appcontainer-v1',launcherPath:launcher,stagingRoot:join(f.workspace,'staging'),installed:true,approved:false,proof:null,approvedConfiguration:configuration(launcher,launcherSha256)});
    await expect(inside.launchObserved(request({executableSha256:f.executableSha256,argv:['-e','0'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace]}) as never)).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
  },60_000);
  it('sweeps grants and profiles orphaned by a killed launcher',async()=>{
    const f=await nativeFixture('orphan');
    const {spawn,spawnSync}=await import('node:child_process');
    const {randomBytes}=await import('node:crypto');
    const {sweepWindowsAppContainerOrphans}=await import('../packages/core/windows-appcontainer-backend.ts');
    const staging=join(f.base,'staging'),ledger=join(staging,'ledger'),status=join(staging,'status.json'),env=join(staging,'env.txt'),profile='gen-m03-'+randomBytes(12).toString('hex');
    await mkdir(staging,{recursive:true});
    await writeFile(env,'SystemRoot='+(process.env.SystemRoot??'C:/Windows')+'\nLOCALAPPDATA='+staging);
    const node=join(f.workspace,'node.exe');await import('node:fs/promises').then(fs=>fs.copyFile(process.execPath,node));
    const child=spawn(launcher,['run','--profile',profile,'--ledger',ledger,'--cwd',f.workspace,'--status',status,'--env-file',env,'--timeout-ms','60000','--rw',f.workspace,'--',node,'-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
    let sid='';
    for(let attempt=0;attempt<200&&!sid;attempt++){try{sid=JSON.parse(await readFile(status,'utf8')).appContainerSid;}catch{await new Promise(r=>setTimeout(r,50));}}
    expect(sid).toMatch(/^S-1-15-2-/);
    spawnSync('taskkill',['/pid',String(child.pid),'/f'],{windowsHide:true});
    await new Promise(accept=>child.once('exit',accept));
    const acl=()=>spawnSync('icacls',[f.workspace],{encoding:'utf8',windowsHide:true}).stdout;
    expect(acl()).toContain(sid);
    expect(existsSync(join(ledger,profile+'.ledger'))).toBe(true);
    expect((await sweepWindowsAppContainerOrphans(launcher,staging)).swept).toBeGreaterThanOrEqual(1);
    expect(acl()).not.toContain(sid);
    expect(existsSync(join(ledger,profile+'.ledger'))).toBe(false);
  },60_000);
  it('does not sweep a live profile owned by another staging ledger',async()=>{
    const f=await nativeFixture('cross-ledger-sweep');
    const {spawnSync}=await import('node:child_process');
    const {randomBytes}=await import('node:crypto');
    const profile='gen-m03-'+randomBytes(12).toString('hex');
    const running=await directLauncher(f,profile,'setInterval(()=>{},1000)');
    try{
      const started=await directStatus(running.status);
      expect(started.appContainerSid).toMatch(/^S-1-15-2-/);
      const present=()=>spawnSync('powershell',['-NoProfile','-NonInteractive','-Command',String.raw`$m=$env:M03_PROFILE;$found=$false;$root='HKCU:\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Mappings';Get-ChildItem $root -ErrorAction SilentlyContinue|ForEach-Object{if((Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).Moniker -eq $m){$found=$true}};if($found){'true'}else{'false'}`],{encoding:'utf8',windowsHide:true,env:{...process.env,M03_PROFILE:profile}}).stdout.trim();
      expect(present()).toBe('true');
      const foreignLedger=join(f.base,'foreign-staging','ledger');
      await mkdir(foreignLedger,{recursive:true});
      const sweep=spawnSync(launcher,['sweep','--ledger',foreignLedger],{encoding:'utf8',windowsHide:true,timeout:60_000});
      expect(sweep.status).toBe(0);
      expect(sweep.stdout+sweep.stderr).toContain('GEN_APPC_SWEEP_OK');
      expect(present()).toBe('true');
      const revoke=spawnSync(launcher,['revoke','--profile',profile,'--ledger',running.ledger],{encoding:'utf8',windowsHide:true,timeout:60_000});
      expect(revoke.status).toBe(0);
      expect(revoke.stdout+revoke.stderr).toContain('GEN_APPC_REVOKE_OK');
    }finally{
      if(running.child.exitCode===null){
        spawnSync(launcher,['revoke','--profile',profile,'--ledger',running.ledger],{encoding:'utf8',windowsHide:true,timeout:60_000});
        await Promise.race([running.exit,new Promise(resolve=>setTimeout(resolve,5_000))]);
      }
      if(running.child.exitCode===null)spawnSync('taskkill',['/pid',String(running.child.pid),'/f'],{windowsHide:true});
      await Promise.race([running.exit,new Promise(resolve=>setTimeout(resolve,5_000))]);
    }
  },60_000);
  it('does not wedge on a ledger without a snapshot or a snapshot without a ledger',async()=>{
    const f=await nativeFixture('ledger-only');
    const {randomBytes}=await import('node:crypto');
    const {sweepWindowsAppContainerOrphans}=await import('../packages/core/windows-appcontainer-backend.ts');
    const staging=join(f.base,'staging'),ledger=join(staging,'ledger');
    await mkdir(ledger,{recursive:true});
    const orphan='gen-m03-'+randomBytes(12).toString('hex'),stale='gen-m03-'+randomBytes(12).toString('hex');
    await writeFile(join(ledger,orphan+'.ledger'),'rw '+f.workspace);
    await writeFile(join(ledger,stale+'.acl'),'');
    expect((await sweepWindowsAppContainerOrphans(launcher,staging)).swept).toBeGreaterThanOrEqual(1);
    expect(existsSync(join(ledger,orphan+'.ledger'))).toBe(false);
    expect(existsSync(join(ledger,stale+'.acl'))).toBe(false);
    expect((await sweepWindowsAppContainerOrphans(launcher,staging)).swept).toBe(0);
  },60_000);
  it('refuses roots containing hardlinks and rejects a changed launcher',async()=>{
    const f=await nativeFixture('refuse');
    const {link}=await import('node:fs/promises');
    await link(join(f.outside,'secret.txt'),join(f.workspace,'alias.txt'));
    await expect(f.backend.launchObserved(request({executableSha256:f.executableSha256,argv:['-e','0'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace]}) as never)).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
    const stale=createWindowsAppContainerBackend({backendId:'windows-appcontainer-v1',launcherPath:launcher,stagingRoot:join(f.base,'staging2'),installed:true,approved:false,proof:null,approvedConfiguration:configuration(launcher,'f'.repeat(64))});
    const clean=join(f.base,'clean');await mkdir(clean);
    await expect(stale.launchObserved(request({executableSha256:f.executableSha256,argv:['-e','0'],cwd:clean,readRoots:[clean],writeRoots:[clean]}) as never)).rejects.toMatchObject({code:'EXECUTION_BINDING_CHANGED'});
  },60_000);
});
