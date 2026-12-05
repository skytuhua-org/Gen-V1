import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {release,tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {sha256Hex as sha256} from '../packages/core/hash.ts';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {composeWindowsAppContainerHost,defaultWindowsAppContainerHostIo,gitBlobSha,REQUIRED_NATIVE_PROOF_CASE_IDS,WINDOWS_APPCONTAINER_SOURCE_FILES,type WindowsAppContainerHostIo} from '../packages/core/windows-appcontainer-host-config.ts';
import {defaultInstallCustodyIo,type InstallCustodyIo} from '../packages/core/windows-appcontainer-install-custody.ts';
import {windowsAppContainerConfigurationSha256} from '../packages/core/windows-appcontainer-backend.ts';
import {approvalConfigurationSha256,type ApprovalVerification,type ApprovalVerifierInput} from '../packages/core/windows-appcontainer-approval-verifier.ts';
import {hasCurrentPlatformProof,selectBackend} from '../packages/core/execution-policy.ts';
import {appContainerHostOptions,boundAppContainerWorkerLauncher,readHostOptions,reportAppContainerRevocation,selectIsolationBackends} from '../apps/server/host.ts';
import {evaluateTrustAnchorSnapshot,runPowerShellJson,runPowerShellJsonAsync,systemToolEnv,windowsHostBinding,type TrustAnchorSnapshot} from '../packages/core/windows-appcontainer-approval-host.ts';
import {approvalPolicyPathsUnder,assembleApprovalRecord,buildApprovalStatement,buildRevocationScript,buildTrustAnchorProvisioningScript,checkApprovalRecordOffline,generateRoleKey,loadRolePrivateKey,signApprovalStatement,trustAnchorSnapshotScript,type RolePublicKey} from '../scripts/windows-appcontainer-approval-tooling.ts';
import {WORKER_PROTOCOL_VERSION,type WorkerFrameV1} from '../packages/contracts/plugin-worker.ts';

const LAUNCHER='C:/gen/launcher.exe',CONFIG='C:/operator/appcontainer.json',EVIDENCE='C:/operator/proof.json',LAUNCHER_SHA='e'.repeat(64);
const BLOBS={
  launcherSourceBlobSha:gitBlobSha(readFileSync(WINDOWS_APPCONTAINER_SOURCE_FILES.launcherSourceBlobSha)),
  backendSourceBlobSha:gitBlobSha(readFileSync(WINDOWS_APPCONTAINER_SOURCE_FILES.backendSourceBlobSha)),
  proofScriptBlobSha:gitBlobSha(readFileSync(WINDOWS_APPCONTAINER_SOURCE_FILES.proofScriptBlobSha)),
};
const evidence=new Map<string,Buffer>();
type Approved={launcherSha256:string;launcherSourceBlobSha:string;backendSourceBlobSha:string;proofScriptBlobSha:string;osRelease:string};
function artifact(approved:Approved,over:Record<string,unknown>={}){
  return{schemaVersion:3,proofKind:'WINDOWS_APPCONTAINER_NATIVE_TOKEN_NO_NETWORK',nativeTokenProof:true,backendId:'windows-appcontainer-v1',status:'PASS',worktreeCleanBeforeProof:true,
    candidateOnly:true,reviewerApproval:false,host:{platform:'win32',osRelease:approved.osRelease},hostTokenContext:{integrityLevel:'Medium',elevated:false,administratorsGroupMember:false},
    approvedConfiguration:{launcherSha256:approved.launcherSha256,launcherSourceBlobSha:approved.launcherSourceBlobSha,backendSourceBlobSha:approved.backendSourceBlobSha,proofScriptBlobSha:approved.proofScriptBlobSha},
    cases:REQUIRED_NATIVE_PROOF_CASE_IDS.map(caseId=>({caseId,status:'PASS'})),...over};
}
function hostConfig(over:{launcherPath?:string;launcherSha256?:string;worker?:unknown;stagingRoot?:string;blobs?:typeof BLOBS;evidencePath?:string;artifact?:Record<string,unknown>}={}){
  const blobs=over.blobs??BLOBS;
  const approvedConfiguration={backendId:'windows-appcontainer-v1' as const,launcherPath:over.launcherPath??LAUNCHER,launcherSha256:over.launcherSha256??LAUNCHER_SHA,...blobs,osRelease:release(),platformProofRef:'operator-proof-1'};
  const evidencePath=over.evidencePath??EVIDENCE,bytes=Buffer.from(JSON.stringify(artifact(approvedConfiguration,over.artifact)));
  evidence.set(evidencePath,bytes);
  return{version:1,approved:true,stagingRoot:over.stagingRoot??'C:/gen/staging',approvedConfiguration,
    proof:{platformProofRef:'operator-proof-1',platform:'win32',status:'PASS',recordedAt:new Date().toISOString(),backendId:'windows-appcontainer-v1',backendConfigurationSha256:windowsAppContainerConfigurationSha256(approvedConfiguration),backendSourceBlobSha:blobs.backendSourceBlobSha,proofScriptBlobSha:blobs.proofScriptBlobSha,evidenceRef:evidencePath,evidenceSha256:sha256(bytes)},
    // Synthetic approval record: tests inject a verifier; production has none.
    approvalRecord:SYNTHETIC_RECORD,
    ...(over.worker?{worker:over.worker}:{})};
}
const SIG=Buffer.alloc(64,1).toString('base64');
const SYNTHETIC_RECORD={statement:'{}',signatures:{securityReview:{keyId:'security-review-v1',signature:SIG},operatorSourceLock:{keyId:'operator-source-lock-v1',signature:SIG}}};
const seen:ApprovalVerifierInput[]=[];
// Synthetic verifier outcomes only: production verification needs the HKLM anchor.
const OK=(_record:unknown,expected:ApprovalVerifierInput):ApprovalVerification=>{seen.push(expected);return{ok:true,statementId:'00000000-0000-4000-8000-000000000001',audit:'UNRECORDED',currentness:{statementId:'00000000-0000-4000-8000-000000000001',supersessionEpoch:1,notAfter:new Date(Date.now()+86_400_000).toISOString(),keys:[]}};};
const FAIL=():ApprovalVerification=>({ok:false,failure:'SIGNATURE_INVALID',detail:'synthetic'});
const ENV={HARNESS_APPROVED_BACKEND_ID:'windows-appcontainer-v1',HARNESS_M03_APPCONTAINER_CONFIG:CONFIG};
// Synthetic custody descriptions: every object Administrators-owned with no other ACE.
const trustedCustody=(sha:(path:string)=>string|Promise<string>,owner='S-1-5-32-544'):InstallCustodyIo=>{const describeAll=(paths:readonly string[])=>paths.map(path=>({path,exists:true,ownerSid:owner,entries:[]}));return{hostRuntimePaths:()=>[],describe:describeAll,describeAsync:async paths=>describeAll(paths),sha256Async:async path=>sha(path)};};
function io(config:unknown,over:Partial<WindowsAppContainerHostIo>={}):WindowsAppContainerHostIo{
  return{installCustody:trustedCustody(over.fileSha256??(()=>LAUNCHER_SHA)),verifyApproval:OK,readTrustAnchorAsync:async()=>({status:'UNAVAILABLE',reason:'synthetic'}),readConfig:()=>typeof config==='string'?config:JSON.stringify(config),readBytes:path=>evidence.get(path)??readFileSync(path),fileSha256:()=>LAUNCHER_SHA,exists:()=>true,osRelease:release,platform:()=>'win32',...over};
}
const hold=(env:NodeJS.ProcessEnv,config:unknown,over?:Partial<WindowsAppContainerHostIo>)=>{const c=composeWindowsAppContainerHost(env,io(config,over));return c.status==='HELD'?c.hold:c.status;};

describe('extension-lane backend selection never falls back from windows-appcontainer-v1',()=>{
  const docker={backendId:'windows-docker-container-v1'} as never;
  it('selects no backend, and never consults the Docker proof, when an AppContainer composition holds (including after restart)',async()=>{
    for(const env of [{HARNESS_APPROVED_BACKEND_ID:'windows-appcontainer-v1'},{HARNESS_APPROVED_BACKEND_ID:'windows-appcontainer-v1',HARNESS_APPCONTAINER_CONFIG:'C:\missing\appcontainer.json'}]){
      const options=appContainerHostOptions(env);
      expect(options.appContainerComposition?.status).toBe('HELD');
      let loads=0;
      const selected=await selectIsolationBackends(options,async()=>{loads++;return{backend:docker};});
      expect(selected).toEqual({configuredBackends:[],approvedBackendId:null});
      expect(loads).toBe(0);
    }
  });
  it('keeps the proven Docker lane only when no AppContainer configuration was supplied',async()=>{
    expect(await selectIsolationBackends(appContainerHostOptions({}),async()=>({backend:docker}))).toEqual({configuredBackends:[docker],approvedBackendId:'windows-docker-container-v1'});
    expect(await selectIsolationBackends({},async()=>null)).toEqual({configuredBackends:[],approvedBackendId:null});
  });
  it('records the shared backend revocation outcome on the isolated lane; unconfirmed cleanup is UNKNOWN',async()=>{
    const notes:string[]=[];
    const lane=(unknown:number)=>({revokeAll:async()=>({stopped:1-unknown,unknown}),noteBackendRevocation:(outcome:string)=>{notes.push(outcome);}});
    expect(await reportAppContainerRevocation(lane(0),{revocationOutcome:()=>Promise.resolve('CONFIRMED' as const)})).toBe('CONFIRMED');
    const error=console.error;console.error=()=>{};
    try{
      expect(await reportAppContainerRevocation(lane(0),{revocationOutcome:()=>Promise.resolve('UNKNOWN' as const)})).toBe('UNKNOWN');
      expect(await reportAppContainerRevocation(lane(1),{revocationOutcome:()=>Promise.resolve('CONFIRMED' as const)})).toBe('UNKNOWN');
      expect(await reportAppContainerRevocation(lane(0),{revocationOutcome:()=>null})).toBe('UNKNOWN');
      expect(await reportAppContainerRevocation(lane(0),{revocationOutcome:()=>Promise.reject(new Error('x'))})).toBe('UNKNOWN');
    }finally{console.error=error;}
    expect(notes).toEqual(['CONFIRMED','UNKNOWN','UNKNOWN','UNKNOWN','UNKNOWN']);
  });
});

describe('windows-appcontainer-v1 operator host composition',()=>{
  it('constructs nothing without explicit operator input and leaves host options unchanged',()=>{
    expect(hold({},hostConfig())).toBe('NOT_CONFIGURED');
    expect(appContainerHostOptions({})).toEqual({});
    expect(readHostOptions({HARNESS_DATA_DIR:'./fixture-data'})).not.toHaveProperty('isolationBackends');
  });
  it('requires both the approved id and the config path, naming exactly this backend',()=>{
    expect(hold({HARNESS_APPROVED_BACKEND_ID:'windows-appcontainer-v1'},hostConfig())).toBe('APPROVED_ID_MISMATCH');
    expect(hold({HARNESS_M03_APPCONTAINER_CONFIG:CONFIG},hostConfig())).toBe('APPROVED_ID_MISMATCH');
    expect(hold({...ENV,HARNESS_APPROVED_BACKEND_ID:'windows-docker-container-v1'},hostConfig())).toBe('APPROVED_ID_MISMATCH');
    expect(hold({...ENV,HARNESS_M03_APPCONTAINER_CONFIG:'relative.json'},hostConfig())).toBe('CONFIG_INVALID');
    expect(hold(ENV,hostConfig(),{platform:()=>'linux'})).toBe('UNSUPPORTED_PLATFORM');
    const held=appContainerHostOptions({HARNESS_APPROVED_BACKEND_ID:'windows-appcontainer-v1'});
    expect(held.approvedBackendId).toBeUndefined();expect(held.isolationBackends).toBeUndefined();
  });
  it('rejects unapproved, malformed or extended configuration',()=>{
    expect(hold(ENV,'{not json')).toBe('CONFIG_UNREADABLE');
    expect(hold(ENV,{...hostConfig(),approved:false})).toBe('CONFIG_INVALID');
    expect(hold(ENV,{...hostConfig(),networkPolicy:{mode:'allowlist',origins:['https://example.com']}})).toBe('CONFIG_INVALID');
    expect(hold(ENV,{...hostConfig(),browserProof:true})).toBe('CONFIG_INVALID');
    const noProofRef=hostConfig() as {approvedConfiguration:Record<string,unknown>};delete noProofRef.approvedConfiguration.platformProofRef;
    expect(hold(ENV,noProofRef)).toBe('CONFIG_INVALID');
    const noEvidence=hostConfig() as {proof:Record<string,unknown>};delete noEvidence.proof.evidenceRef;
    expect(hold(ENV,noEvidence)).toBe('CONFIG_INVALID');
    expect(hold(ENV,{...hostConfig(),approvedConfiguration:{...hostConfig().approvedConfiguration,backendId:'windows-docker-container-v1'}})).toBe('CONFIG_INVALID');
    expect(hold(ENV,{...hostConfig(),proof:{...hostConfig().proof,status:'FAIL'}})).toBe('CONFIG_INVALID');
    expect(hold(ENV,JSON.stringify(hostConfig())+' '.repeat(64*1024))).toBe('CONFIG_UNREADABLE');
  });
  it('passes explicit byte caps into the composition read boundary',()=>{
    const readLimits:number[]=[],configLimits:number[]=[];
    const config=hostConfig();
    const composed=composeWindowsAppContainerHost(ENV,io(config,{
      readConfig:(_path,maxBytes)=>{configLimits.push(maxBytes);return JSON.stringify(config);},
      readBytes:(path,maxBytes)=>{readLimits.push(maxBytes);return evidence.get(path)??readFileSync(path);},
    }));
    expect(composed.status).toBe('COMPOSED');
    expect(configLimits).toEqual([64*1024]);
    expect(readLimits.slice(0,3)).toEqual([1024*1024,1024*1024,1024*1024]);
    expect(readLimits[3]).toBe(256*1024);
  });
  it('enforces production opened-file byte caps before materializing config or evidence',()=>{
    const root=mkdtempSync(join(tmpdir(),'appc-bounded-read-'));
    try{
      const configPath=join(root,'operator.json'),evidencePath=join(root,'proof.json');
      writeFileSync(configPath,Buffer.alloc(64*1024+1,1));
      writeFileSync(evidencePath,Buffer.alloc(256*1024+1,1));
      expect(()=>defaultWindowsAppContainerHostIo.readConfig(configPath,64*1024)).toThrow(/byte limit/);
      expect(()=>defaultWindowsAppContainerHostIo.readBytes(evidencePath,256*1024)).toThrow(/byte limit/);
      writeFileSync(configPath,'{}');
      writeFileSync(evidencePath,'{}');
      expect(defaultWindowsAppContainerHostIo.readConfig(configPath,64*1024)).toBe('{}');
      expect(defaultWindowsAppContainerHostIo.readBytes(evidencePath,256*1024).toString('utf8')).toBe('{}');
    }finally{rmSync(root,{recursive:true,force:true});}
  });
  it('rejects an oversized but otherwise valid native proof artifact before parsing it',()=>{
    const config=hostConfig();
    const paddedEvidence=Buffer.from(JSON.stringify(artifact(config.approvedConfiguration))+' '.repeat(256*1024));
    evidence.set(EVIDENCE,paddedEvidence);
    config.proof.evidenceSha256=sha256(paddedEvidence);
    expect(hold(ENV,config)).toBe('EVIDENCE_MISMATCH');
  });
  it('rejects a missing or different launcher and a different OS release',()=>{
    expect(hold(ENV,hostConfig(),{exists:()=>false})).toBe('LAUNCHER_MISSING');
    expect(hold(ENV,hostConfig(),{fileSha256:()=>'f'.repeat(64)})).toBe('LAUNCHER_DIGEST_MISMATCH');
    expect(hold(ENV,hostConfig(),{osRelease:()=>'0.0.0'})).toBe('OS_RELEASE_MISMATCH');
  });
  it('rejects a proof not bound to the exact configuration, source or proof script',()=>{
    const base=hostConfig();
    for(const proof of [{backendConfigurationSha256:'1'.repeat(64)},{backendSourceBlobSha:'b'.repeat(40)},{proofScriptBlobSha:'b'.repeat(40)},{platformProofRef:'stale-proof'}])
      expect(hold(ENV,{...base,proof:{...base.proof,...proof}})).toBe('PROOF_BINDING_MISMATCH');
    expect(hold(ENV,{...base,approvedConfiguration:{...base.approvedConfiguration,launcherSourceBlobSha:'c'.repeat(40)}})).toBe('PROOF_BINDING_MISMATCH');
  });
  it('does not accept self-consistent fabricated source blobs: they must match the running sources',()=>{
    const fabricated={launcherSourceBlobSha:'a'.repeat(40),backendSourceBlobSha:'a'.repeat(40),proofScriptBlobSha:'a'.repeat(40)};
    expect(hold(ENV,hostConfig({blobs:fabricated}))).toBe('SOURCE_MISMATCH');
    for(const field of Object.keys(BLOBS) as (keyof typeof BLOBS)[])
      expect(hold(ENV,hostConfig({blobs:{...BLOBS,[field]:'a'.repeat(40)}}))).toBe('SOURCE_MISMATCH');
    expect(hold(ENV,hostConfig(),{readBytes:path=>{if(path===WINDOWS_APPCONTAINER_SOURCE_FILES.backendSourceBlobSha)throw new Error('absent');return evidence.get(path)??readFileSync(path);}})).toBe('SOURCE_UNVERIFIABLE');
  });
  it('rejects a schemaVersion 2 (31-case) native proof and asks for regeneration',()=>{
    const hardened=['runtime-junction-create','host-junction-swap-midrun','cwd-outside-roots-refused','no-ambient-secret','environment-allowlist-delivery','concurrent-second-user-workspace','concurrent-second-user-staging','concurrent-second-user-profile','concurrent-kill-isolation'];
    expect(hardened.every(id=>(REQUIRED_NATIVE_PROOF_CASE_IDS as readonly string[]).includes(id))).toBe(true);
    const legacy=[...REQUIRED_NATIVE_PROOF_CASE_IDS.filter(id=>!hardened.includes(id)),'junction-swap'].map(caseId=>({caseId,status:'PASS'}));
    expect(legacy).toHaveLength(31);
    const composed=composeWindowsAppContainerHost(ENV,io(hostConfig({artifact:{schemaVersion:2,cases:legacy}})));
    expect(composed).toMatchObject({status:'HELD',hold:'EVIDENCE_MISMATCH'});
    expect(composed.status==='HELD'?composed.reason:'').toContain('schemaVersion 2; schemaVersion 3');
    expect(hold(ENV,hostConfig({artifact:{cases:legacy}}))).toBe('EVIDENCE_MISMATCH');
    expect(hold(ENV,hostConfig())).toBe('COMPOSED');
  });
  it('requires a digest-pinned all-PASS standard-user native proof artifact for the same launcher and sources',()=>{
    expect(hold(ENV,hostConfig({evidencePath:'C:/operator/missing-proof.json'}),{readBytes:path=>{if(path==='C:/operator/missing-proof.json')throw new Error('absent');return readFileSync(path);}})).toBe('EVIDENCE_UNREADABLE');
    const pinned=hostConfig();
    expect(hold(ENV,{...pinned,proof:{...pinned.proof,evidenceSha256:'0'.repeat(64)}})).toBe('EVIDENCE_MISMATCH');
    const cases=REQUIRED_NATIVE_PROOF_CASE_IDS.map(caseId=>({caseId,status:'PASS'}));
    for(const over of [{hostTokenContext:{integrityLevel:'Medium',elevated:true,administratorsGroupMember:false}},{hostTokenContext:{integrityLevel:'High',elevated:false,administratorsGroupMember:false}},{hostTokenContext:{integrityLevel:'Medium',elevated:false,administratorsGroupMember:true}},{cases:[...cases.slice(1),{caseId:'extra',status:'PASS'}]},{cases:[...cases.slice(0,-1),{caseId:cases.at(-1)!.caseId,status:'FAIL'}]},{cases:[...cases.slice(1),cases[1]]},{cases:[]},{worktreeCleanBeforeProof:false},{proofKind:'WINDOWS_CONTAINER_PROCESS_NO_NETWORK'},{host:{platform:'win32',osRelease:'0.0.0'}},{approvedConfiguration:{...BLOBS,launcherSha256:'f'.repeat(64)}}])
      expect(hold(ENV,hostConfig({artifact:over}))).toBe('EVIDENCE_MISMATCH');
  });
  it('never treats candidate proof evidence as approval: a verified, bound approval record is required',()=>{
    const config=hostConfig() as Record<string,unknown>&{approvalRecord:Record<string,unknown>};
    const {approvalRecord,...withoutApproval}=config;
    expect(hold(ENV,withoutApproval)).toBe('APPROVAL_RECORD_ABSENT');
    expect(hold(ENV,config,{verifyApproval:defaultWindowsAppContainerHostIo.verifyApproval})).toBe('APPROVAL_RECORD_UNVERIFIED');
    expect(hold(ENV,{...config,approvalRecord:{...approvalRecord,signature:'legacy'}})).toBe('CONFIG_INVALID');
    expect(hold(ENV,config,{verifyApproval:FAIL})).toBe('APPROVAL_RECORD_UNVERIFIED');
    seen.length=0;
    expect(hold(ENV,config)).toBe('COMPOSED');
    expect(hold(ENV,config,{installCustody:trustedCustody(()=>LAUNCHER_SHA,'S-1-5-21-1-2-3-1001')})).toBe('INSTALL_CUSTODY_UNTRUSTED');
    expect(hold(ENV,config,{installCustody:{...trustedCustody(()=>LAUNCHER_SHA),describe:()=>{throw new Error('powershell unavailable');}}})).toBe('INSTALL_CUSTODY_UNTRUSTED');
    let swapped=false;
    expect(hold(ENV,config,{installCustody:{...trustedCustody(()=>LAUNCHER_SHA),describe:paths=>{swapped=true;return trustedCustody(()=>'').describe(paths);}},fileSha256:()=>swapped?'9'.repeat(64):LAUNCHER_SHA})).toBe('INSTALL_CUSTODY_CHANGED');
    // The verifier receives host-observed values, and the digest of the raw file minus approvalRecord.
    expect(seen[0]).toEqual({evidenceSha256:(config.proof as {evidenceSha256:string}).evidenceSha256,launcherSha256:LAUNCHER_SHA,...BLOBS,osRelease:release(),workerEntrySha256:null,nodeSha256:null,configurationSha256:approvalConfigurationSha256(withoutApproval)});
    expect(hold(ENV,{...config,stagingRoot:'C:/gen/other'})).toBe('COMPOSED');
    expect(seen[1]!.configurationSha256).not.toBe(seen[0]!.configurationSha256);
  });
  it('accepts the committed candidate proof only while it binds the current schema, launcher, backend and proof-script sources',()=>{
    const committed=join(process.cwd(),'docs','implementation','v3','m03-windows-appcontainer-native-proof.json');
    const bytes=readFileSync(committed),proof=JSON.parse(bytes.toString('utf8')),recorded=proof.approvedConfiguration,osRelease=proof.host.osRelease;
    expect(proof).toMatchObject({candidateOnly:true,reviewerApproval:false,independentSecurityReview:'ABSENT',operatorSourceLockApproval:'ABSENT',hostTokenContext:{integrityLevel:'Medium',elevated:false,administratorsGroupMember:false}});
    const current=proof.schemaVersion===3&&recorded.launcherSourceBlobSha===BLOBS.launcherSourceBlobSha&&recorded.backendSourceBlobSha===BLOBS.backendSourceBlobSha&&recorded.proofScriptBlobSha===BLOBS.proofScriptBlobSha;
    const base=hostConfig({launcherSha256:recorded.launcherSha256}),approvedConfiguration={...base.approvedConfiguration,osRelease};
    const config={...base,approvedConfiguration,
      proof:{...base.proof,backendConfigurationSha256:windowsAppContainerConfigurationSha256(approvedConfiguration),evidenceRef:committed,evidenceSha256:sha256(bytes)},
      approvalRecord:base.approvalRecord};
    const real={readBytes:(path:string)=>readFileSync(path),osRelease:()=>osRelease,fileSha256:()=>recorded.launcherSha256};
    const {approvalRecord,...withoutApproval}=config;
    expect(hold(ENV,withoutApproval,real)).toBe(current?'APPROVAL_RECORD_ABSENT':'EVIDENCE_MISMATCH');
    expect(hold(ENV,config,real)).toBe(current?'COMPOSED':'EVIDENCE_MISMATCH');
    expect(hold(ENV,config,{...real,fileSha256:()=>'0'.repeat(64)})).toBe('LAUNCHER_DIGEST_MISMATCH');
  });
  it('rejects a worker binding whose bytes changed',()=>{
    const worker={entryPath:'C:/gen/worker/entry.cjs',entrySha256:'1'.repeat(64),nodePath:'C:/gen/node.exe',nodeSha256:'2'.repeat(64)};
    expect(hold(ENV,hostConfig({worker}),{fileSha256:path=>path===LAUNCHER?LAUNCHER_SHA:'3'.repeat(64)})).toBe('WORKER_DIGEST_MISMATCH');
  });
  it('selects exactly one approved backend from a complete config and binds the launcher only to that instance',()=>{
    const composed=composeWindowsAppContainerHost(ENV,io(hostConfig()));
    if(composed.status!=='COMPOSED')throw new Error(composed.reason);
    expect(composed.backend.backendId).toBe('windows-appcontainer-v1');
    expect(composed.backend.approved).toBe(true);
    expect(selectBackend(composed.approvedBackendId,[composed.backend])).toEqual({status:'SELECTED',backend:composed.backend});
    expect(hasCurrentPlatformProof(composed.backend)).toBe(process.platform==='win32');
    expect(selectBackend(composed.approvedBackendId,[composed.backend,{...composed.backend}]).status).toBe('BLOCKED_BACKEND_SELECTION');
    expect(boundAppContainerWorkerLauncher(composed,composed.backend,'1.0.0')).toBeUndefined();
    const withWorker=composeWindowsAppContainerHost(ENV,io(hostConfig({worker:{entryPath:'C:/gen/worker/entry.cjs',entrySha256:LAUNCHER_SHA,nodePath:'C:/gen/node.exe',nodeSha256:LAUNCHER_SHA}})));
    if(withWorker.status!=='COMPOSED')throw new Error(withWorker.reason);
    expect(boundAppContainerWorkerLauncher(withWorker,withWorker.backend,'1.0.0')).toBeDefined();
    expect(boundAppContainerWorkerLauncher(withWorker,{...withWorker.backend},'1.0.0')).toBeUndefined();
    expect(boundAppContainerWorkerLauncher(withWorker,composed.backend,'1.0.0')).toBeUndefined();
    expect(boundAppContainerWorkerLauncher(undefined,withWorker.backend,'1.0.0')).toBeUndefined();
  });
  it('revokes for good when a trust-anchor poll finds install custody drifted',async()=>{
    let drifted=false;
    const custody={...trustedCustody(()=>LAUNCHER_SHA),describeAsync:async(paths:readonly string[])=>trustedCustody(()=>'',drifted?'S-1-5-21-1-2-3-1001':'S-1-5-32-544').describe(paths)};
    const composed=composeWindowsAppContainerHost(ENV,io(hostConfig(),{installCustody:custody}));
    if(composed.status!=='COMPOSED')throw new Error(composed.reason);
    drifted=true;
    await composed.fence.check();
    expect(composed.fence.state).toMatchObject({state:'REVOKED',reason:expect.stringMatching(/^INSTALL_CUSTODY_CHANGED: .*not owned/)});
    drifted=false;
    await composed.fence.check();
    expect(composed.fence.state.state).toBe('REVOKED');
    expect(()=>composed.fence.assertCurrent()).toThrow();
  });
});

const nativeAvailable=process.platform==='win32'&&process.arch==='x64'&&!!process.env.SystemRoot&&existsSync(join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'));
describe.skipIf(!nativeAvailable)('windows-appcontainer-v1 confined worker transport',()=>{
  let root='',launcher='',launcherSha256='';
  beforeAll(async()=>{
    root=await mkdtemp(join(tmpdir(),'appc-wiring-'));
    const {buildWindowsAppContainerLauncher}=await import('../scripts/build-windows-appcontainer-launcher.ts');
    const built=await buildWindowsAppContainerLauncher(join(root,'bin','gen-appcontainer-launcher.exe'));
    launcher=built.artifact;launcherSha256=built.sha256;
  },120_000);
  afterAll(async()=>{if(root)await rm(root,{recursive:true,force:true,maxRetries:5});});
  async function fixture(name:string,source:string){
    const base=join(root,name),packageDir=join(base,'package'),dataDir=join(base,'data'),workerDir=join(base,'worker'),entry=join(workerDir,'entry.cjs'),staging=join(base,'staging');
    for(const dir of [packageDir,dataDir,workerDir])await mkdir(dir,{recursive:true});
    await writeFile(entry,source);
    const worker={entryPath:entry,entrySha256:sha256(await readFile(entry)),nodePath:process.execPath,nodeSha256:sha256(await readFile(process.execPath))};
    const configPath=join(base,'operator.json'),evidencePath=join(base,'proof.json');
    const config=hostConfig({launcherPath:launcher,launcherSha256,worker,stagingRoot:staging,evidencePath});
    await writeFile(evidencePath,evidence.get(evidencePath)!);
    await writeFile(configPath,JSON.stringify(config));
    const composed=composeWindowsAppContainerHost({HARNESS_APPROVED_BACKEND_ID:'windows-appcontainer-v1',HARNESS_M03_APPCONTAINER_CONFIG:configPath},{...defaultWindowsAppContainerHostIo,installCustody:trustedCustody(async path=>sha256(await readFile(path))),verifyApproval:OK});
    if(composed.status!=='COMPOSED')throw new Error(composed.reason);
    const workerLauncher=boundAppContainerWorkerLauncher(composed,composed.backend,'1.0.0')!;
    const stagingLeft=()=>existsSync(staging)?readdirSync(staging).filter(entry=>entry.startsWith('gen-m03-')):[];
    return{base,entry,workerLauncher,stagingLeft,spec:{packageDir,dataDir,generation:1,env:{SystemRoot:process.env.SystemRoot}}};
  }
  // Opt-in: creates and deletes an administrator-owned layout under %ProgramFiles%; needs an elevated runner.
  it.skipIf(process.env.GEN_M03_NATIVE_CUSTODY!=='1')('re-verifies install custody before every spawn and never revives after drift (admin-owned layout)',async()=>{
    const icacls=join(process.env.SystemRoot!,'System32','icacls.exe');
    const install=await mkdtemp(join(process.env.ProgramFiles!,'gen-m03-custody-'));
    try{
      const base=join(root,'custody'),packageDir=join(base,'package'),dataDir=join(base,'data'),staging=join(base,'staging');
      for(const dir of [packageDir,dataDir,join(install,'bin'),join(install,'worker'),join(install,'node')])await mkdir(dir,{recursive:true});
      const installedLauncher=join(install,'bin','gen-appcontainer-launcher.exe'),entry=join(install,'worker','entry.cjs'),node=join(install,'node','node.exe');
      await copyFile(launcher,installedLauncher);await copyFile(process.execPath,node);await writeFile(entry,'process.stdin.pipe(process.stdout);');
      execFileSync(icacls,[install,'/setowner','*S-1-5-32-544','/T','/C','/Q']);execFileSync(icacls,[install,'/reset','/T','/C','/Q']);
      const worker={entryPath:entry,entrySha256:sha256(await readFile(entry)),nodePath:node,nodeSha256:sha256(await readFile(node))};
      const configPath=join(base,'operator.json'),evidencePath=join(base,'proof.json');
      await writeFile(configPath,JSON.stringify(hostConfig({launcherPath:installedLauncher,launcherSha256,worker,stagingRoot:staging,evidencePath})));
      await writeFile(evidencePath,evidence.get(evidencePath)!);
      const composed=composeWindowsAppContainerHost({HARNESS_APPROVED_BACKEND_ID:'windows-appcontainer-v1',HARNESS_M03_APPCONTAINER_CONFIG:configPath},{...defaultWindowsAppContainerHostIo,installCustody:{...defaultInstallCustodyIo,hostRuntimePaths:()=>[]},verifyApproval:OK});
      if(composed.status!=='COMPOSED')throw new Error(composed.reason);
      const workerLauncher=boundAppContainerWorkerLauncher(composed,composed.backend,'1.0.0')!;
      const spec={packageDir,dataDir,generation:1,env:{SystemRoot:process.env.SystemRoot}};
      const first=await workerLauncher.launch(spec);
      expect(await first.terminate()).toBe(true);
      execFileSync(icacls,[entry,'/grant','*S-1-5-32-545:(M)','/Q']);
      await expect(workerLauncher.launch({...spec,generation:2})).rejects.toThrow();
      expect(composed.fence.state).toMatchObject({state:'REVOKED',reason:expect.stringMatching(/^INSTALL_CUSTODY_CHANGED: .*entry\.cjs grants S-1-5-32-545/)});
      execFileSync(icacls,[entry,'/remove:g','*S-1-5-32-545','/Q']);
      await expect(workerLauncher.launch({...spec,generation:3})).rejects.toThrow();
      expect(existsSync(staging)?readdirSync(staging).filter(name=>name.startsWith('gen-m03-')):[]).toHaveLength(0);
    }finally{await rm(install,{recursive:true,force:true,maxRetries:5});}
  },240_000);
  const frame={protocolVersion:WORKER_PROTOCOL_VERSION,requestId:7,generation:1,kind:'ERROR',payload:{code:'PING',message:'over-stdin'}} as WorkerFrameV1;
  it('carries frames over forwarded stdin and confined stdout, then terminates with confirmed cleanup',async()=>{
    const f=await fixture('echo',"process.stdin.pipe(process.stdout);try{require('fs').writeFileSync(require('path').join(process.argv[3],'..','escape.txt'),'x')}catch{}");
    const transport=await f.workerLauncher.launch(f.spec);
    expect(f.stagingLeft()).toHaveLength(1);
    const received=new Promise<WorkerFrameV1>(resolve=>transport.onFrame(resolve));
    transport.send(frame);
    expect(await received).toEqual(frame);
    const exited=new Promise(resolve=>transport.onExit(resolve));
    expect(await transport.terminate()).toBe(true);
    await exited;
    expect(()=>transport.send(frame)).toThrow(/exited/);
    expect(existsSync(join(f.base,'escape.txt'))).toBe(false);
    expect(f.stagingLeft()).toEqual([]);
  },60_000);
  it('force-kills a worker that ignores shutdown, reports the exit once and cleans up',async()=>{
    const f=await fixture('hang',"process.stdin.on('data',()=>{});setInterval(()=>{},1000);");
    const transport=await f.workerLauncher.launch(f.spec);
    const exits:unknown[]=[];transport.onExit(exit=>exits.push(exit));
    expect(await transport.terminate()).toBe(true);
    expect(await transport.terminate()).toBe(true);
    expect(exits).toHaveLength(1);
    expect(f.stagingLeft()).toEqual([]);
  },60_000);
  it('cleans up after a natural exit without terminate() and launches nothing after the entry binding changes',async()=>{
    const f=await fixture('exit',"process.exit(3)");
    const transport=await f.workerLauncher.launch(f.spec);
    expect(await new Promise(resolve=>transport.onExit(resolve))).toMatchObject({code:3});
    expect(f.stagingLeft()).toEqual([]);
    await writeFile(f.entry,"process.exit(4)");
    await expect(f.workerLauncher.launch(f.spec)).rejects.toMatchObject({code:'EXECUTION_BINDING_CHANGED'});
    expect(f.stagingLeft()).toEqual([]);
  },60_000);
});

// Opt-in SYNTHETIC end-to-end anchor validation (GEN_M03_SYNTHETIC_ANCHOR_E2E=1, Windows, Administrators).
// Throwaway HKCU staging keys and per-run synthetic Ed25519 keys through the merged #3225 scripts, the real
// verifier, host composition and live fence. Evidence is the synthetic artifact above; nothing here is
// organizational approval, a reviewed proof or production activation. Production reads HKLM only.
const SYNTHETIC={synthetic:true,organizationalApproval:false} as const;
describe.skipIf(!(process.platform==='win32'&&process.env.GEN_M03_SYNTHETIC_ANCHOR_E2E==='1'))('SYNTHETIC HKCU-staged trust anchor through verifier, composition and live fence',()=>{
  const powershell=join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const base=String.raw`HKCU:\Software\GenM03Synthetic-`+randomUUID().slice(0,8),paths=approvalPolicyPathsUnder(base),rel=base.slice(6);
  const ROLES=['securityReview','operatorSourceLock'] as const,results:Record<string,string>={};
  let keyDir='',keys:RolePublicKey[]=[];
  const ps=(script:string)=>{const file=join(keyDir,`${randomUUID()}.ps1`);writeFileSync(file,script);return execFileSync(powershell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',file],{encoding:'utf8',env:systemToolEnv()});};
  // The staging parent is user-owned HKCU\Software\...; production's parent is SYSTEM-owned HKLM\SOFTWARE\Policies, so only here is it left out of the checked objects.
  const readAnchor=()=>evaluateTrustAnchorSnapshot(runPowerShellJson(trustAnchorSnapshotScript(paths,false)) as TrustAnchorSnapshot);
  const readAnchorAsync=async()=>evaluateTrustAnchorSnapshot(await runPowerShellJsonAsync(trustAnchorSnapshotScript(paths,false)) as TrustAnchorSnapshot);
  const cleanup=String.raw`$R=[System.Security.AccessControl.RegistryRights];$adm=New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544');$root=[Microsoft.Win32.Registry]::CurrentUser
function Fix($sub){ $k=$root.OpenSubKey($sub,[Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree,$R::ChangePermissions -bor $R::ReadPermissions); if(-not $k){return}; $a=$k.GetAccessControl(); $a.AddAccessRule((New-Object Security.AccessControl.RegistryAccessRule($adm,'FullControl','ContainerInherit','None','Allow'))); $k.SetAccessControl($a); $k.Close(); $k=$root.OpenSubKey($sub,$false); if($k){ foreach($c in $k.GetSubKeyNames()){ Fix "$sub\$c" }; $k.Close() } }
if($root.OpenSubKey('${rel}',[Microsoft.Win32.RegistryKeyPermissionCheck]::Default,$R::ReadPermissions)){ Fix '${rel}'; $root.DeleteSubKeyTree('${rel}') }
[bool]$root.OpenSubKey('${rel}',[Microsoft.Win32.RegistryKeyPermissionCheck]::Default,$R::ReadPermissions)`;
  const usersAce=(verb:'Add'|'Purge')=>`$k=Get-Item -LiteralPath '${paths.revocations}';$a=$k.GetAccessControl();$u=New-Object Security.Principal.SecurityIdentifier('S-1-5-32-545')
${verb==='Add'?"$a.AddAccessRule((New-Object Security.AccessControl.RegistryAccessRule($u,'SetValue','None','None','Allow')))":'$a.PurgeAccessRules($u)'};Set-Acl -LiteralPath '${paths.revocations}' -AclObject $a`;
  function composeSigned(epoch=1){
    const hostBinding=windowsHostBinding();
    if(!hostBinding)throw new Error('Host binding is unavailable.');
    const unsigned=hostConfig();
    composeWindowsAppContainerHost(ENV,io(unsigned));
    const {statement,text}=buildApprovalStatement({input:seen.at(-1)!,hostBinding,securityReviewRef:'SYNTHETIC-NOT-A-SECURITY-REVIEW',operatorSourceLockRef:'SYNTHETIC-NOT-A-SOURCE-LOCK',supersessionEpoch:epoch,validDays:1});
    const signatures=ROLES.map(role=>signApprovalStatement({statementText:text,role,privateKey:loadRolePrivateKey(readFileSync(join(keyDir,`${role}.pem`),'utf8'))}));
    const config={...unsigned,approvalRecord:assembleApprovalRecord({statementText:text,signatures,trustedKeys:keys})};
    const compose=()=>composeWindowsAppContainerHost(ENV,io(config,{verifyApproval:(record,input,roleKeyIds)=>checkApprovalRecordOffline({record,input,hostBinding,anchor:readAnchor(),roleKeyIds}),readTrustAnchorAsync:readAnchorAsync}));
    return{composed:compose(),compose,statementId:statement.statementId};
  }
  beforeAll(()=>{
    keyDir=mkdtempSync(join(tmpdir(),'gen-m03-synthetic-keys-'));
    keys=ROLES.map(role=>generateRoleKey({role,privateKeyPath:join(keyDir,`${role}.pem`),publicKeyPath:join(keyDir,`${role}.pub.json`),unencrypted:true}));
    ps(`New-Item -Path '${base}' | Out-Null`);
    ps(buildTrustAnchorProvisioningScript({keys,paths,minimumEpoch:1}));
  },120_000);
  afterAll(()=>{
    try{results.leftAfterCleanup=ps(cleanup).trim();console.info(JSON.stringify({...SYNTHETIC,results}));expect(results.leftAfterCleanup).toBe('False');}
    finally{if(keyDir)rmSync(keyDir,{recursive:true,force:true});}
  },120_000);
  it('composes from a correctly signed synthetic statement and revokes it live; only a fresh statement composes again',async()=>{
    expect(readAnchor().status).toBe('AVAILABLE');
    const first=composeSigned(),composed=first.composed;
    if(composed.status!=='COMPOSED')throw new Error(composed.reason);
    expect((await composed.fence.check()).state).toBe('CURRENT');
    ps(buildRevocationScript({statementIds:[first.statementId],paths}));
    await composed.fence.check();
    expect(composed.fence.state.state).toBe('REVOKED');
    expect(()=>composed.fence.assertCurrent()).toThrow();
    const again=first.compose();
    expect(again.status==='HELD'&&again.hold).toBe('APPROVAL_RECORD_UNVERIFIED');
    expect(composeSigned().composed.status).toBe('COMPOSED');
    results.statementRevocation='REVOKED live; replayed record held; fresh statement composed';
  },240_000);
  it('fails UNKNOWN when the staged anchor becomes writable by Users',async()=>{
    const {composed}=composeSigned();
    if(composed.status!=='COMPOSED')throw new Error(composed.reason);
    ps(usersAce('Add'));
    try{
      await composed.fence.check();
      expect(composed.fence.state).toMatchObject({state:'UNKNOWN',reason:expect.stringMatching(/rights beyond read/)});
    }finally{ps(usersAce('Purge'));}
    expect(readAnchor().status).toBe('AVAILABLE');
    expect(composed.status==='COMPOSED'&&composed.fence.state.state).toBe('UNKNOWN');
    results.anchorTamper='UNKNOWN latched';
  },240_000);
  it('enforces the MinimumEpoch floor and live key revocation',async()=>{
    ps(buildRevocationScript({minimumEpoch:2,paths}));
    const stale=composeSigned(1).composed;
    expect(stale.status==='HELD'&&stale.hold).toBe('APPROVAL_RECORD_UNVERIFIED');
    const {composed}=composeSigned(2);
    if(composed.status!=='COMPOSED')throw new Error(composed.reason);
    ps(buildRevocationScript({keyIds:['security-review-v1'],paths}));
    await composed.fence.check();
    expect(composed.fence.state.state).toBe('REVOKED');
    expect(composeSigned(2).composed.status).toBe('HELD');
    results.epochAndKeyRevocation='epoch 1 held at floor 2; key revocation REVOKED live';
  },240_000);
});
