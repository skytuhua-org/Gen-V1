import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {afterEach,describe,expect,it} from 'vitest';
import {WORKER_PROTOCOL_VERSION,pluginManifestV2Schema} from '../packages/contracts/plugin-worker.ts';
import type {ExecutionBackend} from '../packages/core/execution-policy.ts';
import type {WindowsAppContainerBackend} from '../packages/core/windows-appcontainer-backend.ts';
import {createAppContainerWorkerLauncher} from '../packages/plugins/appcontainer-worker-launcher.ts';
import {createApprovalFence,type ApprovalFence} from '../packages/core/windows-appcontainer-approval-fence.ts';
import type {ApprovalTrustAnchor} from '../packages/core/windows-appcontainer-approval-verifier.ts';
import {IsolatedExtensionHost,IsolatedWorkerSession,WorkerFrameDecoder,encodeWorkerFrame} from '../packages/plugins/isolated-host.ts';

const sha256=(text:string)=>createHash('sha256').update(text).digest('hex');
const temporary:string[]=[];
afterEach(async()=>{await Promise.all(temporary.splice(0).map(path=>rm(path,{recursive:true,force:true})));});

/** Synthetic windows-appcontainer-v1 backend: no native launch, it only
 * records launches and lets each test decide exit and cleanup outcomes. */
function fakeBackend(options:{cleanupFails?:()=>boolean;fence?:{assertCurrent():void}}={}){
  const requests:{reply:(value:unknown)=>void}[]=[];
  const launches:{readRoots:readonly string[];writeRoots:readonly string[]}[]=[];
  const processes:{exit:(code:number)=>void;cleanups:number}[]=[];
  const backend={
    backendId:'windows-appcontainer-v1',
    assertCurrent:()=>options.fence?.assertCurrent(),
    launchInteractive:async(request:{readRoots:readonly string[];writeRoots:readonly string[]})=>{
      launches.push({readRoots:request.readRoots,writeRoots:request.writeRoots});
      const stdin=new PassThrough(),stdout=new PassThrough();
      let exit!:(code:number)=>void;
      const exited=new Promise<{exitCode:number;termination:'NONE'|'KILLED'}>(resolve=>{exit=code=>resolve({exitCode:code,termination:'NONE'});});
      const proc={exit,cleanups:0};processes.push(proc);
      const decoder=new WorkerFrameDecoder();
      stdin.on('data',(chunk:Buffer)=>{for(const frame of decoder.push(chunk)){
        if(frame.kind==='HELLO')stdout.write(encodeWorkerFrame({protocolVersion:WORKER_PROTOCOL_VERSION,requestId:0,generation:frame.generation,kind:'READY',payload:{nonce:(frame.payload as {nonce:string}).nonce,pluginId:'sample-ext',version:'1.0.0',packageDigest:'a'.repeat(64),operations:['echo']}}));
        if(frame.kind==='REQUEST'){const id=frame.requestId,generation=frame.generation;requests.push({reply:value=>stdout.write(encodeWorkerFrame({protocolVersion:WORKER_PROTOCOL_VERSION,requestId:id,generation,kind:'RESPONSE',payload:{ok:true,value}}))});}
        if(frame.kind==='SHUTDOWN')exit(0);
      }});
      const launched={wait:()=>exited,terminate:async()=>{proc.cleanups++;exit(1);await exited;if(options.cleanupFails?.())throw new Error('CLEANUP_FAILED');}};
      return{launched,stdin,stdout};
    },
  };
  return{backend:backend as unknown as WindowsAppContainerBackend,launches,processes,requests};
}
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'m03-appc-lifecycle-'));temporary.push(root);
  const runtime=join(root,'runtime'),packageDir=join(root,'package'),dataDir=join(root,'data');
  for(const dir of [runtime,packageDir,dataDir])await mkdir(dir,{recursive:true});
  const entryPath=join(runtime,'worker-entry.mjs'),nodePath=join(root,'node.exe');
  await writeFile(entryPath,'// entry');await writeFile(nodePath,'// node');
  return{root,runtime,packageDir,dataDir,worker:{entryPath,entrySha256:sha256('// entry'),nodePath,nodeSha256:sha256('// node')}};
}
const hello={pluginId:'sample-ext',packageDigest:'a'.repeat(64),dataNamespace:'sample-ext',generation:1};

describe('windows-appcontainer-v1 worker lifecycle (synthetic backend)',()=>{
  it('does not report a natural exit as stopped while backend cleanup is unconfirmed',async()=>{
    let failing=true;
    const f=await fixture(),b=fakeBackend({cleanupFails:()=>failing});
    const transport=await createAppContainerWorkerLauncher(b.backend,f.worker,'1.0.0').launch({packageDir:f.packageDir,dataDir:f.dataDir,generation:1,env:{}});
    const {session}=await IsolatedWorkerSession.connect(transport,hello,1_000);
    // The session owns the transport's single exit handler; observe it through the session.
    b.processes[0]!.exit(0);
    await expect.poll(()=>session.isOpen).toBe(false);
    expect(b.processes[0]!.cleanups).toBe(1);
    await expect(session.shutdown(50)).resolves.toBe('unconfirmed');
    await expect(transport.terminate()).resolves.toBe(false);
    failing=false;
    await expect(transport.terminate()).resolves.toBe(true);
    await expect(transport.terminate()).resolves.toBe(true);
  });
  it('marks the transport exit cleanupConfirmed:false when natural-exit cleanup fails',async()=>{
    for(const [fails,expected] of [[true,{code:0,signal:null,cleanupConfirmed:false}],[false,{code:0,signal:null}]] as const){
      const f=await fixture(),b=fakeBackend({cleanupFails:()=>fails});
      const transport=await createAppContainerWorkerLauncher(b.backend,f.worker,'1.0.0').launch({packageDir:f.packageDir,dataDir:f.dataDir,generation:1,env:{}});
      const exit=new Promise(resolve=>transport.onExit(resolve));
      b.processes[0]!.exit(0);
      expect(await exit).toStrictEqual(expected);
      await expect(transport.terminate()).resolves.toBe(!fails);
    }
  });
  it('reports a graceful SHUTDOWN as unconfirmed when cleanup fails, stopped when it succeeds',async()=>{
    const f=await fixture();
    for(const [fails,expected] of [[true,'unconfirmed'],[false,'stopped']] as const){
      const b=fakeBackend({cleanupFails:()=>fails});
      const transport=await createAppContainerWorkerLauncher(b.backend,f.worker,'1.0.0').launch({packageDir:f.packageDir,dataDir:f.dataDir,generation:1,env:{}});
      const {session}=await IsolatedWorkerSession.connect(transport,hello,1_000);
      await expect(session.shutdown(1_000)).resolves.toBe(expected);
    }
  });
  it('refuses overlapping read-only and writable roots before any backend launch',async()=>{
    const f=await fixture();
    const nested=join(f.dataDir,'pkg'),dataInPackage=join(f.packageDir,'data'),dataInRuntime=join(f.runtime,'data');
    for(const dir of [nested,dataInPackage,dataInRuntime])await mkdir(dir,{recursive:true});
    const denied=[
      {packageDir:f.dataDir,dataDir:f.dataDir},
      {packageDir:nested,dataDir:f.dataDir},
      {packageDir:f.packageDir,dataDir:dataInPackage},
      {packageDir:f.packageDir,dataDir:dataInRuntime},
      {packageDir:f.packageDir,dataDir:f.root},
      ...(process.platform==='win32'?[{packageDir:f.dataDir.toUpperCase(),dataDir:f.dataDir.toLowerCase()}]:[]),
    ];
    const b=fakeBackend();
    const launcher=createAppContainerWorkerLauncher(b.backend,f.worker,'1.0.0');
    for(const spec of denied)await expect(launcher.launch({...spec,generation:1,env:{}})).rejects.toMatchObject({code:'CAPABILITY_DENIED'});
    expect(b.launches).toHaveLength(0);
    const transport=await launcher.launch({packageDir:f.packageDir,dataDir:f.dataDir,generation:1,env:{}});
    expect(b.launches).toHaveLength(1);
    await expect(transport.terminate()).resolves.toBe(true);
  });
});

const manifest=pluginManifestV2Schema.parse({manifestVersion:2,pluginId:'sample-ext',version:'1.0.0',packageDigest:'a'.repeat(64),protocolVersion:1,declaredCapabilities:['tools.invoke','data.read','data.write'],toolSchemas:[{name:'echo',parameters:{type:'object'}}],dataNamespace:'sample-ext',executionProfileRef:'WORKSPACE_EXECUTE_NO_NETWORK'});
/** Host metadata for the selected windows-appcontainer-v1 backend; the
 * production binding launches only through the synthetic confined backend. */
async function hostFixture(over:{cleanupFails?:()=>boolean;platform?:NodeJS.Platform;fence?:ApprovalFence}={}){
  const f=await fixture(),b=fakeBackend({cleanupFails:over.cleanupFails,fence:over.fence});
  const platform=over.platform??process.platform;
  const selected:ExecutionBackend={backendId:'windows-appcontainer-v1',platform,installed:true,approved:true,
    proof:{platformProofRef:'proof-1',platform,status:'PASS',recordedAt:new Date().toISOString()},launch:async()=>{throw new Error('batch launch is not the worker lane');}};
  const state={approved:true,proof:true,devLaunches:0};
  const host=new IsolatedExtensionHost({enabled:()=>true,approvedBackendId:()=>'windows-appcontainer-v1',
    backends:()=>state.approved?[state.proof?selected:{...selected,proof:null}]:[],
    launcher:{async launch(){state.devLaunches++;throw new Error('development transport must never run');}},
    productionLauncher:backend=>backend.backendId==='windows-appcontainer-v1'?createAppContainerWorkerLauncher(b.backend,f.worker,'1.0.0'):undefined,
    ...(over.fence?{currentness:over.fence}:{}),
    drainSettleMs:20,shutdownGraceMs:50,handshakeDeadlineMs:1_000});
  host.register(manifest,{packageDir:f.packageDir,dataDir:f.dataDir},['test-scope']);
  return{f,b,host,state};
}
const leaseState=(host:IsolatedExtensionHost)=>host.catalog([]).find(row=>row.pluginId==='sample-ext')?.state;

describe('windows-appcontainer-v1 host lifecycle (synthetic backend)',()=>{
  it('keeps a natural exit with unconfirmed cleanup UNKNOWN and fenced, never STOPPED',async()=>{
    const h=await hostFixture({cleanupFails:()=>true});
    await h.host.activate('sample-ext');
    h.b.processes[0]!.exit(0);
    await expect.poll(()=>leaseState(h.host)).toBe('FAILED');
    await expect(h.host.disable('sample-ext')).resolves.toBe('UNKNOWN');
    await expect(h.host.activate('sample-ext')).rejects.toMatchObject({code:'INVALID_STATE'});
    expect(h.b.launches).toHaveLength(1);
    expect(h.state.devLaunches).toBe(0);
  });
  it('cancels in-flight calls and kills the confined tree on disable, keeping the data store',async()=>{
    const h=await hostFixture();
    await writeFile(join(h.f.dataDir,'store.json'),'{"kept":true}');
    await h.host.activate('sample-ext');
    const pending=h.host.dispatch('sample-ext','echo',{}).then(()=>'resolved',cause=>cause);
    await expect(h.host.disable('sample-ext')).resolves.toBe('STOPPED');
    expect(await pending).toMatchObject({code:'WORKER_EXITED'});
    expect(h.b.processes[0]!.cleanups).toBeGreaterThanOrEqual(1);
    expect(await readFile(join(h.f.dataDir,'store.json'),'utf8')).toBe('{"kept":true}');
    expect(h.host.catalog([]).find(row=>row.pluginId==='sample-ext')).toMatchObject({state:'STOPPED',retainedData:true});
  });
  it('does not revive approval or proof on restart: a revoked backend launches nothing',async()=>{
    const h=await hostFixture();
    await h.host.activate('sample-ext');
    await expect(h.host.disable('sample-ext')).resolves.toBe('STOPPED');
    h.state.proof=false;
    await expect(h.host.activate('sample-ext')).rejects.toMatchObject({code:'HOLD_PLATFORM_PROOF'});
    h.state.approved=false;
    await expect(h.host.activate('sample-ext')).rejects.toMatchObject({code:'HOLD_BACKEND_SELECTION'});
    expect(h.b.launches).toHaveLength(1);
    h.state.approved=true;h.state.proof=true;
    await h.host.activate('sample-ext');
    expect(h.b.launches).toHaveLength(2);
    await expect(h.host.disable('sample-ext')).resolves.toBe('STOPPED');
    expect(h.state.devLaunches).toBe(0);
  });
  it('fails closed when the worker entry or Node runtime changes between generations',async()=>{
    for(const target of ['entryPath','nodePath'] as const){
      const h=await hostFixture();
      await h.host.activate('sample-ext');
      await expect(h.host.disable('sample-ext')).resolves.toBe('STOPPED');
      await writeFile(h.f.worker[target],'// mutated');
      await expect(h.host.activate('sample-ext')).rejects.toMatchObject({code:'EXECUTION_BINDING_CHANGED'});
      expect(h.b.launches).toHaveLength(1);
      expect(existsSync(h.f.dataDir)).toBe(true);
    }
  });
  it.runIf(process.platform!=='win32')('holds HOLD_PLATFORM_PROOF on a non-Windows host: Windows proof never admits there',async()=>{
    const h=await hostFixture({platform:'win32'});
    await expect(h.host.activate('sample-ext')).rejects.toMatchObject({code:'HOLD_PLATFORM_PROOF'});
    expect(h.b.launches).toHaveLength(0);
    expect(h.state.devLaunches).toBe(0);
  });
});

/** Synthetic approval currentness (not organizational approval): a fence over a
 * mutable in-memory trust anchor, polled only when a test calls check(). */
function syntheticFence(){
  const key={keyId:'security-review-v1',role:'securityReview' as const,publicKeyHex:'b'.repeat(64)};
  const current={statementId:'00000000-0000-4000-8000-000000000002',supersessionEpoch:1,notAfter:new Date(Date.now()+86_400_000).toISOString(),keys:[key]};
  const anchor={value:{status:'AVAILABLE',keys:[key],revokedStatementIds:[],revokedKeyIds:[],minimumEpoch:1} as ApprovalTrustAnchor};
  const fence=createApprovalFence(current,async()=>anchor.value,{setTimer:()=>({cancel:()=>{}})});
  const revoke=async()=>{const before=anchor.value;anchor.value={...(before as Extract<ApprovalTrustAnchor,{status:'AVAILABLE'}>),revokedStatementIds:[current.statementId]};await fence.check();anchor.value=before;};
  return{fence,revoke,anchor};
}
async function lapsedHost(over:{cleanupFails?:()=>boolean}={}){
  const s=syntheticFence(),h=await hostFixture({...over,fence:s.fence});
  s.fence.onLapse(()=>{void h.host.revokeAll();});
  return{...h,...s};
}

describe('windows-appcontainer-v1 live approval revocation (synthetic backend and anchor)',()=>{
  it('holds admission with APPROVAL_LAPSED and never revives, even when the anchor is restored',async()=>{
    const h=await lapsedHost();
    await h.revoke();
    await expect(h.host.activate('sample-ext')).rejects.toMatchObject({code:'APPROVAL_LAPSED'});
    expect((await h.fence.check()).state).toBe('REVOKED');
    await expect(h.host.activate('sample-ext')).rejects.toMatchObject({code:'APPROVAL_LAPSED'});
    expect(h.b.launches).toHaveLength(0);
    expect(h.state.devLaunches).toBe(0);
  });
  it('reports unconfirmed backend revocation cleanup as UNKNOWN on the APPROVAL_LAPSED hold, and keeps it sticky',async()=>{
    const h=await lapsedHost();
    await h.revoke();
    h.host.noteBackendRevocation('UNKNOWN');
    h.host.noteBackendRevocation('CONFIRMED');
    expect(h.host.revocationCleanup).toBe('UNKNOWN');
    await expect(h.host.activate('sample-ext')).rejects.toMatchObject({code:'APPROVAL_LAPSED',message:expect.stringContaining('UNKNOWN')});
    expect(h.b.launches).toHaveLength(0);
  });
  it('refuses to send a frame after the lapse, before awaiting the worker',async()=>{
    const h=await hostFixture();
    const s=syntheticFence(),b=fakeBackend({fence:s.fence});
    const transport=await createAppContainerWorkerLauncher(b.backend,h.f.worker,'1.0.0').launch({packageDir:h.f.packageDir,dataDir:h.f.dataDir,generation:1,env:{}});
    await s.revoke();
    expect(()=>transport.send({protocolVersion:WORKER_PROTOCOL_VERSION,requestId:1,generation:1,kind:'REQUEST',payload:{operation:'echo',input:{}}})).toThrow(expect.objectContaining({code:'APPROVAL_LAPSED'}));
    expect(b.requests).toHaveLength(0);
    await transport.terminate();
  });
  it('never returns a response that raced the lapse',async()=>{
    const s=syntheticFence(),h=await hostFixture({fence:s.fence});
    await h.host.activate('sample-ext');
    const pending=h.host.dispatch('sample-ext','echo',{}).then(()=>'resolved',cause=>cause);
    await expect.poll(()=>h.b.requests.length).toBe(1);
    s.fence.revoke({state:'REVOKED',reason:'test lapse while the call is in flight'});
    h.b.requests[0]!.reply({leaked:true});
    expect(await pending).toMatchObject({code:'APPROVAL_LAPSED'});
    await expect(h.host.dispatch('sample-ext','echo',{})).rejects.toMatchObject({code:'APPROVAL_LAPSED'});
    expect(h.b.requests).toHaveLength(1);
    await h.host.revokeAll();
  });
  it('revokes every live generation: cancels in-flight calls, terminates, keeps stores, launches nothing new',async()=>{
    const h=await lapsedHost();
    await writeFile(join(h.f.dataDir,'store.json'),'{"kept":true}');
    await h.host.activate('sample-ext');
    const pending=h.host.dispatch('sample-ext','echo',{}).then(()=>'resolved',cause=>cause);
    await expect.poll(()=>h.b.requests.length).toBe(1);
    await h.revoke();
    expect(await pending).toMatchObject({code:'WORKER_EXITED'});
    await expect.poll(()=>leaseState(h.host)).toBe('STOPPED');
    expect(h.b.processes[0]!.cleanups).toBeGreaterThanOrEqual(1);
    expect(await readFile(join(h.f.dataDir,'store.json'),'utf8')).toBe('{"kept":true}');
    expect(h.host.catalog([]).find(row=>row.pluginId==='sample-ext')).toMatchObject({retainedData:true});
    await expect(h.host.activate('sample-ext')).rejects.toMatchObject({code:'APPROVAL_LAPSED'});
    expect(h.b.launches).toHaveLength(1);
  });
  it('reports UNKNOWN and stays fenced when revocation cleanup is unconfirmed',async()=>{
    const h=await lapsedHost({cleanupFails:()=>true});
    await h.host.activate('sample-ext');
    await expect(h.host.revokeAll()).resolves.toEqual({stopped:0,unknown:1});
    expect(leaseState(h.host)).toBe('UNKNOWN');
    // The namespace stays fenced by the UNKNOWN lease, independent of the approval state.
    await expect(h.host.activate('sample-ext')).rejects.toMatchObject({code:'INVALID_STATE'});
    expect(h.b.launches).toHaveLength(1);
  });
});
