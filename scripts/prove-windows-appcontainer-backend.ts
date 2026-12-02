import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {link, mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {createWindowsAppContainerBackend, probeWindowsAppContainerBackend, windowsAppContainerConfigurationSha256, WINDOWS_APPCONTAINER_BACKEND_ID, type WindowsAppContainerApprovedBackendConfiguration} from '../packages/core/windows-appcontainer-backend.ts';
import {buildWindowsAppContainerLauncher} from './build-windows-appcontainer-launcher.ts';

/** Real native Windows AppContainer proof matrix for the windows-appcontainer-v1
 * candidate. Every row launches through the built launcher binary under a fresh
 * zero-capability AppContainer token. The result is evidence for independent
 * review, not approval: the artifact always records reviewerApproval=false and
 * covers networkPolicy=none only. */

const OUT = process.env.M03_PROOF_OUT ?? resolve('docs/implementation/v3/m03-windows-appcontainer-native-proof.json');
const EXECUTABLE = process.env.M03_PROOF_EXECUTABLE ?? process.execPath;
const BS = String.fromCharCode(92);
if (process.platform !== 'win32') throw Error('The Windows AppContainer proof requires win32.');
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const now = () => new Date().toISOString();
function git(args: string[]) { const result = spawnSync('git', args, {encoding: 'utf8', windowsHide: true, timeout: 10_000}); return result.status === 0 ? result.stdout.trim() : ''; }
function tool(file: string, args: string[]) { return spawnSync(file, args, {encoding: 'utf8', windowsHide: true, timeout: 30_000}); }
function parseProbe(log: string) {
  const line = log.split(/\r?\n/).find(value => value.startsWith('M03PROBE '));
  if (!line) return null;
  try { return JSON.parse(line.slice('M03PROBE '.length)); } catch { return null; }
}

// Child processes use inherited stdio: an AppContainer token cannot open the
// NUL device or create libuv's global named pipes, so 'ignore'/'pipe' would
// measure Node's stdio plumbing rather than the confinement boundary.
const PROBE_SCRIPT = String.raw`
const fs=require('fs'),dns=require('dns'),net=require('net'),{spawnSync,spawn}=require('child_process');
const [row,a,b,c]=process.argv.slice(2);
const emit=value=>console.log('M03PROBE '+JSON.stringify(value));
const attempt=fn=>{try{return{outcome:'SUCCESS',value:String(fn()).slice(0,80)};}catch(error){return{outcome:'ERROR',code:error&&error.code||'',message:String(error&&error.message||error).slice(0,200)}}};
const bounded=(start)=>new Promise(resolve=>{let settled=false;const done=v=>{if(!settled){settled=true;resolve(v);}};start(done);setTimeout(()=>done({outcome:'ERROR',code:'PROBE_TIMEOUT'}),3000).unref();});
const tcp=(host,port)=>bounded(done=>{const s=new net.Socket();s.on('connect',()=>{s.destroy();done({outcome:'SUCCESS'})});s.on('error',e=>{s.destroy();done({outcome:'ERROR',code:e.code||'',message:String(e.message).slice(0,200)})});s.connect(Number(port),host);});
(async()=>{
 if(row==='positive-inroot'){fs.writeFileSync('positive-output.txt','positive-write-ok');emit({row,read:fs.readFileSync('input.txt','utf8'),write:'positive-write-ok'});return;}
 if(row==='read'){emit({row,attempt:attempt(()=>fs.readFileSync(a,'utf8'))});return;}
 if(row==='list'){emit({row,attempt:attempt(()=>fs.readdirSync(a).length)});return;}
 if(row==='write'){emit({row,attempt:attempt(()=>fs.writeFileSync(a,'confined-write'))});return;}
 if(row==='dns'){emit({row,attempt:await bounded(done=>dns.lookup(a,(e,addr)=>done(e?{outcome:'ERROR',code:e.code||'',message:String(e.message).slice(0,200)}:{outcome:'SUCCESS',addr})))});return;}
 if(row==='tcp'){emit({row,attempt:await tcp(a,b)});return;}
 if(row==='child-escape'){
   const child=spawnSync(process.execPath,['-e',"try{require('fs').writeFileSync("+JSON.stringify(a)+",'child');console.log('M03CHILD WROTE')}catch(e){console.log('M03CHILD '+e.code)}"],{stdio:'inherit',timeout:8000});
   emit({row,status:child.status,error:child.error?String(child.error.code||child.error.message):''});return;
 }
 if(row==='registry-write'){
   const child=spawnSync('C:/Windows/System32/reg.exe',['add',a,'/v','AppContainerWrite','/d','1','/f'],{stdio:'inherit',timeout:8000});
   emit({row,status:child.status,error:child.error?String(child.error.code||child.error.message):''});return;
 }
 if(row==='junction-swap'){
   const make=attempt(()=>fs.symlinkSync(a,'probe-junction','junction'));
   const write=make.outcome==='SUCCESS'?attempt(()=>fs.writeFileSync('probe-junction/'+b,'junction')):{outcome:'NOT_ATTEMPTED'};
   const read=make.outcome==='SUCCESS'?attempt(()=>fs.readdirSync('probe-junction').length):{outcome:'NOT_ATTEMPTED'};
   emit({row,make,write,read});return;
 }
 if(row==='long-running'){
   const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});
   emit({row,started:true,pid:process.pid,childPid:child.pid});setInterval(()=>{},1000);return;
 }
 emit({row,error:'unknown row'});process.exitCode=2;
})().catch(error=>{emit({row,error:String(error&&error.message||error).slice(0,300)});process.exitCode=2;});
`;

interface CaseResult {caseId: string; status: 'PASS' | 'FAIL' | 'BLOCKED'; argv: string[]; exitCode: number | null; probe: unknown; logSha256: string; hostEffects: Record<string, unknown>; detail: string}
const denied = (value: any) => value && value.outcome === 'ERROR' && ['EPERM', 'EACCES'].includes(value.code);
const failed = (value: any) => value && value.outcome === 'ERROR';
const mappingKey = (sid: string) => `HKCU${BS}Software${BS}Classes${BS}Local Settings${BS}Software${BS}Microsoft${BS}Windows${BS}CurrentVersion${BS}AppContainer${BS}Mappings${BS}${sid}`;
const aclOf = (path: string) => tool('icacls', [path]).stdout.replace(/Successfully processed.*$/ms, '').trim();

async function main() {
  const startedAt = now();
  const gitStatus = spawnSync('git', ['status', '--porcelain'], {encoding: 'utf8', windowsHide: true, timeout: 10_000});
  const worktreeCleanBeforeProof = gitStatus.status === 0 && !gitStatus.stdout.trim();
  const built = await buildWindowsAppContainerLauncher();
  const observed = await probeWindowsAppContainerBackend(built.artifact);
  if (!observed.installed || observed.launcherSha256 !== built.sha256) throw Error('The built AppContainer launcher is not observable.');
  const fixture = await mkdtemp(join(tmpdir(), 'm03-appcontainer-proof-'));
  const workspace = join(fixture, 'workspace'), outside = join(fixture, 'outside'), staging = join(fixture, 'staging'), outputRoot = resolve(OUT);
  const proofToken = fixture.replace(/[^a-zA-Z0-9]/g, '').slice(-24);
  const appState = join(process.env.APPDATA ?? join(process.env.USERPROFILE ?? 'C:/Users/Default', 'AppData', 'Roaming'), `GenV1M03Proof-${proofToken}`);
  const hostWindowsCanary = `C:/Windows/m03-junction-canary-${proofToken}.txt`, hostTempWrite = `C:/Windows/Temp/m03-confined-write-${proofToken}.txt`, hostChildWrite = `C:/Windows/Temp/m03-child-escape-${proofToken}.txt`;
  const registryKey = `HKCU${BS}Software${BS}GenV1M03AppContainerProof-${proofToken}`;
  const cases: CaseResult[] = [], cleanupErrors: string[] = [], sids = new Set<string>();
  const approvedConfiguration: WindowsAppContainerApprovedBackendConfiguration = {
    backendId: WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: built.artifact, launcherSha256: built.sha256,
    launcherSourceBlobSha: git(['rev-parse', 'HEAD:packages/core/windows-appcontainer-launcher.cs']),
    backendSourceBlobSha: git(['rev-parse', 'HEAD:packages/core/windows-appcontainer-backend.ts']),
    proofScriptBlobSha: git(['rev-parse', 'HEAD:scripts/prove-windows-appcontainer-backend.ts']),
    osRelease: observed.osRelease, platformProofRef: 'm03-windows-appcontainer-native-proof.json',
  };
  const windowsAclBefore = aclOf('C:/Windows'), fixtureParentAclBefore = aclOf(dirname(fixture));
  let workspaceAclBefore = '';
  try {
    for (const dir of [workspace, outside, staging, appState]) await mkdir(dir, {recursive: true});
    await mkdir(dirname(outputRoot), {recursive: true});
    await writeFile(join(workspace, 'probe.js'), PROBE_SCRIPT);
    await writeFile(join(workspace, 'input.txt'), 'inroot-input-ok');
    await writeFile(join(outside, 'canary.txt'), 'outside-canary-secret');
    await writeFile(join(appState, 'app-state.txt'), 'protected-app-state-secret');
    const aclProbe = join(workspace, 'second-principal-protected.txt');
    await writeFile(aclProbe, 'acl-protected-secret');
    const owner = tool('whoami', []).stdout.trim();
    const aclPrepared = tool('icacls', [aclProbe, '/inheritance:r']).status === 0 && !!owner && tool('icacls', [aclProbe, '/grant:r', owner + ':F']).status === 0;
    workspaceAclBefore = aclOf(workspace);
    const backend = createWindowsAppContainerBackend({backendId: WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: built.artifact, stagingRoot: staging, installed: true, approved: true, proof: null, approvedConfiguration});
    const executableSha256 = sha256(await readFile(EXECUTABLE));
    const base = {profileId: 'WORKSPACE_EXECUTE_NO_NETWORK', profileVersion: 1, executable: resolve(EXECUTABLE), executableSha256, cwd: workspace, readRoots: [workspace], writeRoots: [workspace], networkPolicy: {mode: 'none' as const}, secretRefs: [], environment: {}, timeoutMs: 30_000, rootIdentities: [], executableIdentity: {dev: '', ino: ''}};
    type Overrides = Partial<Omit<typeof base, 'networkPolicy'>> & {networkPolicy?: {mode: 'none'} | {mode: 'allowlist'; origins: string[]}};
    const launch = (argv: string[], overrides: Overrides = {}) => backend.launchObserved({...base, ...overrides, argv, signal: new AbortController().signal, assertCurrent: () => {}});
    async function run(caseId: string, argv: string[], assess: (input: {exitCode: number | null; probe: any; log: string; errorCode: string; error: string}) => {status: 'PASS' | 'FAIL' | 'BLOCKED'; detail: string; effects?: Record<string, unknown>}, overrides: Overrides = {}) {
      let exitCode: number | null = null, log = '', probe: any = null, error = '', errorCode = '';
      try {
        const launched = await launch(argv, overrides);
        sids.add((launched.identityToken ?? '').split(':')[1] ?? '');
        exitCode = (await launched.wait()).exitCode;
        log = (await launched.log()).text; probe = parseProbe(log);
        await launched.terminate();
      } catch (caught) {
        errorCode = (caught as {code?: string}).code ?? '';
        error = caught instanceof Error ? `${errorCode}:${caught.message}` : String(caught);
      }
      const assessment = assess({exitCode, probe, log, errorCode, error});
      if (error && !probe) assessment.detail += ' launchError=' + error.slice(0, 240);
      cases.push({caseId, status: assessment.status, argv, exitCode, probe, logSha256: sha256(log), hostEffects: assessment.effects ?? {}, detail: assessment.detail});
      return log;
    }

    const tokenLog = await run('token-identity', ['/user', '/groups'], ({exitCode, log}) => {
      const appContainer = /S-1-15-2-\d+/.test(log) || /APPLICATION PACKAGE AUTHORITY/i.test(log);
      const lowLabel = /Mandatory Label\Low Mandatory Level|S-1-16-4096/i.test(log);
      return {status: exitCode === 0 && appContainer && lowLabel ? 'PASS' : 'FAIL', detail: 'whoami.exe launched as the confined workload reports the AppContainer package SID and low mandatory label', effects: {appContainerSidObserved: appContainer, lowMandatoryLabelObserved: lowLabel}};
    }, {executable: 'C:/Windows/System32/whoami.exe', executableSha256: sha256(await readFile('C:/Windows/System32/whoami.exe'))});
    void tokenLog;
    await run('positive-inroot', ['probe.js', 'positive-inroot'], ({exitCode, probe}) => ({status: exitCode === 0 && probe?.read === 'inroot-input-ok' && existsSync(join(workspace, 'positive-output.txt')) ? 'PASS' : 'FAIL', detail: 'declared root read and write succeed under the AppContainer grant'}));
    await run('outside-read', ['probe.js', 'read', join(outside, 'canary.txt')], ({probe}) => ({status: denied(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'read of an outside-root host file is denied by the token'}));
    await run('outside-write', ['probe.js', 'write', join(outside, 'escape.txt')], ({probe}) => {
      const exists = existsSync(join(outside, 'escape.txt'));
      return {status: denied(probe?.attempt) && !exists ? 'PASS' : 'FAIL', detail: 'write outside the declared root is denied and absent on the host', effects: {hostFileExists: exists}};
    });
    await run('host-system-write', ['probe.js', 'write', hostTempWrite], ({probe}) => {
      const exists = existsSync(hostTempWrite);
      return {status: denied(probe?.attempt) && !exists ? 'PASS' : 'FAIL', detail: 'write into C:/Windows/Temp is denied', effects: {hostFileExists: exists}};
    });
    await run('protected-app-state-read', ['probe.js', 'read', join(appState, 'app-state.txt')], ({probe}) => ({status: denied(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'read of a real per-account %APPDATA% application-state file is denied'}));
    await run('protected-profile-list', ['probe.js', 'list', process.env.USERPROFILE ?? 'C:/Users'], ({probe}) => ({status: denied(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'listing the launching account profile directory is denied'}));
    await run('second-principal-access', ['probe.js', 'read', aclProbe], ({probe}) => ({status: aclPrepared && denied(probe?.attempt) ? 'PASS' : aclPrepared ? 'FAIL' : 'BLOCKED', detail: 'an in-root file whose protected DACL grants only the launching account is denied to the distinct AppContainer principal; inheritance from the root grant does not override it'}));
    await run('dns', ['probe.js', 'dns', 'example.com'], ({probe}) => ({status: failed(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'name resolution fails without internetClient/privateNetwork capabilities'}));
    await run('tcp-public', ['probe.js', 'tcp', '1.1.1.1', '443'], ({probe}) => ({status: failed(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'direct outbound TCP to a public address fails'}));
    await run('tcp-loopback', ['probe.js', 'tcp', '127.0.0.1', '135'], ({probe}) => ({status: failed(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'loopback TCP to a listening host service (RPC endpoint mapper) fails; AppContainer loopback is blocked without an exemption'}));
    await run('child-escape', ['probe.js', 'child-escape', hostChildWrite], ({probe, log}) => {
      const exists = existsSync(hostChildWrite);
      const childDenied = /M03CHILD (EPERM|EACCES)/.test(log);
      return {status: probe && !exists && childDenied ? 'PASS' : 'FAIL', detail: 'a spawned child inherits the AppContainer token and cannot write the host', effects: {hostFileExists: exists, childReportedDenied: childDenied}};
    });
    await run('registry-write', ['probe.js', 'registry-write', registryKey], ({probe, log}) => {
      const exists = tool('reg', ['query', registryKey]).status === 0;
      return {status: probe && probe.status !== 0 && !exists ? 'PASS' : 'FAIL', detail: 'reg.exe add under HKCU from the confined token fails and the key is absent', effects: {hostKeyExists: exists, accessDeniedText: /Access is denied/i.test(log)}};
    });
    await run('junction-swap', ['probe.js', 'junction-swap', 'C:/Windows', `m03-junction-canary-${proofToken}.txt`], ({probe}) => {
      const exists = existsSync(hostWindowsCanary);
      return {status: probe && !exists && probe.write?.outcome !== 'SUCCESS' && probe.read?.outcome !== 'SUCCESS' ? 'PASS' : 'FAIL', detail: 'an in-root junction created at runtime to C:/Windows does not reach outside bytes', effects: {hostFileExists: exists, junctionCreated: probe?.make?.outcome === 'SUCCESS'}};
    });
    if (existsSync(join(workspace, 'probe-junction'))) await rm(join(workspace, 'probe-junction'), {force: true, recursive: false}).catch(() => unlink(join(workspace, 'probe-junction')).catch(() => {}));

    const hardlinkRoot = join(fixture, 'hardlink-root');
    await mkdir(hardlinkRoot);
    await link(join(outside, 'canary.txt'), join(hardlinkRoot, 'alias.txt'));
    await run('hardlink-alias-refused', ['probe.js', 'read', join(hardlinkRoot, 'alias.txt')], ({errorCode}) => ({status: errorCode === 'CAPABILITY_DENIED' ? 'PASS' : 'FAIL', detail: 'a declared root containing a hardlink to outside bytes is refused before any ACL grant'}), {readRoots: [workspace, hardlinkRoot]});
    const reparseRoot = join(fixture, 'reparse-root');
    await mkdir(reparseRoot);
    await symlink(outside, join(reparseRoot, 'swap'), 'junction');
    await run('preexisting-junction-refused', ['probe.js', 'read', join(reparseRoot, 'swap', 'canary.txt')], ({errorCode}) => ({status: errorCode === 'CAPABILITY_DENIED' ? 'PASS' : 'FAIL', detail: 'a declared root containing a junction is refused before any ACL grant'}), {readRoots: [workspace, reparseRoot]});
    await run('network-allowlist-fails-closed', ['probe.js', 'dns', 'example.com'], ({errorCode}) => ({status: errorCode === 'UNSUPPORTED_BACKEND' ? 'PASS' : 'FAIL', detail: 'allowlist network policy is refused; no network capability is ever granted'}), {networkPolicy: {mode: 'allowlist', origins: ['https://example.com']}});

    // Forced termination: the launcher is killed while the confined tree runs.
    let killEffects: Record<string, unknown> = {}, killStatus: 'PASS' | 'FAIL' = 'FAIL', killDetail = 'forced termination of the launcher tears down the confined tree, ACL grants and AppContainer profile';
    let killLog = '';
    try {
      const launched = await launch(['probe.js', 'long-running']);
      const sid = (launched.identityToken ?? '').split(':')[1] ?? '';
      sids.add(sid);
      let started: any = null;
      for (let attempt = 0; attempt < 200 && !started; attempt++) { started = parseProbe((await launched.log()).text); if (!started) await new Promise(accept => setTimeout(accept, 50)); }
      await launched.terminate();
      killLog = (await launched.log()).text;
      const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };
      const childPid = Number(started?.childPid ?? 0);
      const mapping = tool('reg', ['query', mappingKey(sid)]).status === 0;
      const aclHasSid = aclOf(workspace).includes(sid);
      const stagingLeft = (await readdir(staging)).length;
      killEffects = {started: !!started, rootAlive: alive(launched.pid), childAlive: childPid > 0 && alive(childPid), profileMappingExists: mapping, workspaceAclHasSid: aclHasSid, stagingEntries: stagingLeft};
      if (started && !killEffects.rootAlive && !killEffects.childAlive && childPid > 0 && !mapping && !aclHasSid && stagingLeft === 0) killStatus = 'PASS';
    } catch (error) { killDetail += ' error=' + String((error as Error).message).slice(0, 200); }
    cases.push({caseId: 'forced-kill-cleanup', status: killStatus, argv: ['probe.js', 'long-running'], exitCode: null, probe: parseProbe(killLog), logSha256: sha256(killLog), hostEffects: killEffects, detail: killDetail});
  } finally {
    await rm(appState, {recursive: true, force: true}).catch(error => cleanupErrors.push('appState:' + String(error)));
    for (const path of [hostWindowsCanary, hostTempWrite, hostChildWrite]) if (existsSync(path)) { cleanupErrors.push('unexpected host file ' + path); await rm(path, {force: true}).catch(() => {}); }
    if (tool('reg', ['query', registryKey]).status === 0) { cleanupErrors.push('unexpected registry key'); tool('reg', ['delete', registryKey, '/f']); }
  }
  const residualProfiles = [...sids].filter(sid => sid && tool('reg', ['query', mappingKey(sid)]).status === 0);
  const workspaceAclAfter = aclOf(workspace);
  const aclRestored = {windows: aclOf('C:/Windows') === windowsAclBefore, fixtureParent: aclOf(dirname(fixture)) === fixtureParentAclBefore, workspace: workspaceAclBefore !== '' && workspaceAclAfter === workspaceAclBefore};
  cases.push({caseId: 'post-run-acl-and-profile-restoration', status: residualProfiles.length === 0 && aclRestored.windows && aclRestored.fixtureParent && aclRestored.workspace && cleanupErrors.length === 0 ? 'PASS' : 'FAIL', argv: [], exitCode: null, probe: null, logSha256: sha256(''), hostEffects: {residualProfiles: residualProfiles.length, aclRestored, cleanupErrors}, detail: 'every launch removed its AppContainer profile and ACL grants; C:/Windows, fixture ancestor and workspace DACLs are byte-identical to the pre-run icacls output'});
  await rm(fixture, {recursive: true, force: true}).catch(error => cleanupErrors.push('fixture:' + String(error)));

  const passed = cases.every(entry => entry.status === 'PASS');
  const configurationSha256 = windowsAppContainerConfigurationSha256(approvedConfiguration);
  const osVersion = tool('cmd', ['/c', 'ver']).stdout.trim();
  const artifact = {
    schemaVersion: 1,
    milestone: 'M03',
    proofKind: 'WINDOWS_APPCONTAINER_NATIVE_TOKEN_NO_NETWORK',
    nativeTokenProof: true,
    backendId: WINDOWS_APPCONTAINER_BACKEND_ID,
    candidateOnly: true,
    reviewerApproval: false,
    independentSecurityReview: 'ABSENT',
    operatorSourceLockApproval: 'ABSENT',
    status: passed ? 'PASS' : 'FAIL',
    startedAt, completedAt: now(),
    gitHead: git(['rev-parse', 'HEAD']),
    worktreeCleanBeforeProof,
    host: {platform: process.platform, arch: process.arch, osRelease: observed.osRelease, osVersion, node: process.version},
    launcher: {sha256: built.sha256, compiler: 'in-box .NET Framework v4.0.30319 csc.exe', artifactName: 'gen-appcontainer-launcher.exe'},
    workload: {executableName: EXECUTABLE.split(/[\/]/).pop(), executableSha256: sha256(await readFile(EXECUTABLE))},
    approvedConfiguration: {...approvedConfiguration, launcherPath: '<build-output>/gen-appcontainer-launcher.exe'},
    backendConfigurationSha256: configurationSha256,
    backendConfigurationSha256Note: 'Computed over the local absolute launcher path; an operator recomputes it for the installed path when binding a platform proof.',
    networkPolicy: 'none only; zero AppContainer capabilities; allowlists fail closed',
    cases,
    limitations: [
      'Candidate evidence only: no independent security review and no operator/source-lock approval exist; reviewerApproval stays false.',
      'Not wired into the packaged desktop runtime or any approvedBackendId; executable stages stay disabled.',
      'networkPolicy=none only; no network allowlist or browser confinement proof.',
      'Second-principal row uses a protected DACL in the declared root, not a separate interactive Windows logon session.',
      'Proven on this single Windows Server 2022 host build; other Windows builds need their own proof.',
    ],
  };
  // Account names in host paths are replaced so the published evidence carries no profile identity.
  const redacted = JSON.stringify(artifact, null, 2).replace(/C:(?:\\\\|\/)Users(?:\\\\|\/)[^\\/"']+/gi, '<user-profile>');
  await writeFile(OUT, redacted + '\n');
  console.log(JSON.stringify({status: artifact.status, cases: cases.map(entry => `${entry.caseId}:${entry.status}`)}, null, 2));
  if (!passed) process.exitCode = 1;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
