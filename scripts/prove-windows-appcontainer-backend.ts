import {spawn, spawnSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {copyFile, link, mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {createServer, type Server} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join, parse, resolve} from 'node:path';
import {createWindowsAppContainerBackend, probeWindowsAppContainerBackend, sweepWindowsAppContainerOrphans, windowsAppContainerConfigurationSha256, WINDOWS_APPCONTAINER_BACKEND_ID, type WindowsAppContainerApprovedBackendConfiguration} from '../packages/core/windows-appcontainer-backend.ts';
import {buildWindowsAppContainerLauncher} from './build-windows-appcontainer-launcher.ts';

/** Real native Windows AppContainer proof matrix for the windows-appcontainer-v1
 * candidate. Every row launches through the built launcher binary under a fresh
 * zero-capability AppContainer token. The artifact records the host token
 * context (integrity, elevation), network service/firewall/loopback-exemption
 * state, and SDDL snapshots of every root, descendant and ancestor. It is
 * evidence for independent review, not approval: reviewerApproval=false and
 * networkPolicy=none only. */

const OUT = process.env.M03_PROOF_OUT ?? resolve('docs/implementation/v3/m03-windows-appcontainer-native-proof.json');
const EXECUTABLE = process.env.M03_PROOF_EXECUTABLE ?? process.execPath;
const SECOND_USER_FILE = process.env.M03_SECOND_USER_FILE ?? '';
const BS = String.fromCharCode(92);
// Node's CJS loader realpath()s the entry point by lstat()ing every ancestor;
// the backend grants no ancestor, so Node workloads opt out of that walk.
const NODE_FLAGS = ['--preserve-symlinks', '--preserve-symlinks-main'];
if (process.platform !== 'win32') throw Error('The Windows AppContainer proof requires win32.');
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const now = () => new Date().toISOString();
const pause = (ms: number) => new Promise<void>(accept => setTimeout(accept, ms));
const APP_CONTAINER_SID = /S-1-15-2(?:-\d+){7}/;
function git(args: string[]) { const result = spawnSync('git', args, {encoding: 'utf8', windowsHide: true, timeout: 10_000}); return result.status === 0 ? result.stdout.trim() : ''; }
function tool(file: string, args: string[]) { return spawnSync(file, args, {encoding: 'utf8', windowsHide: true, timeout: 30_000}); }
function parseProbe(log: string) {
  const line = log.split(/\r?\n/).find(value => value.startsWith('M03PROBE '));
  if (!line) return null;
  try { return JSON.parse(line.slice('M03PROBE '.length)); } catch { return null; }
}
const mappingKey = (sid: string) => ['HKCU', 'Software', 'Classes', 'Local Settings', 'Software', 'Microsoft', 'Windows', 'CurrentVersion', 'AppContainer', 'Mappings', sid].join(BS);
const mappingExists = (sid: string) => tool('reg', ['query', mappingKey(sid)]).status === 0;
function ancestorsOf(path: string): string[] {
  const result: string[] = [];
  for (let current = dirname(path); ; current = dirname(current)) { result.push(current); if (current === parse(current).root) break; }
  return result;
}

function hostContext() {
  const groups = tool('whoami', ['/groups']).stdout;
  const integrity = /S-1-16-16384/.test(groups) ? 'System' : /S-1-16-12288/.test(groups) ? 'High' : /S-1-16-8192/.test(groups) ? 'Medium' : 'Unknown';
  const service = (name: string) => /STATE\s+:\s+\d+\s+(\w+)/.exec(tool('sc', ['query', name]).stdout)?.[1] ?? 'UNKNOWN';
  const firewall = tool('netsh', ['advfirewall', 'show', 'allprofiles', 'state']).stdout;
  const profiles = [...firewall.matchAll(/^(\w+) Profile Settings:[\s-]*State\s+(\w+)/gim)].map(match => `${match[1]}=${match[2]}`);
  const loopback = tool('CheckNetIsolation', ['LoopbackExempt', '-s']);
  const exemptions = [...loopback.stdout.matchAll(/^\s*(?:Name|SID):\s*(\S+)/gim)].map(match => match[1]!);
  return {
    integrityLevel: integrity,
    elevated: integrity === 'High' || integrity === 'System',
    administratorsGroupMember: /S-1-5-32-544/.test(groups),
    services: {BFE: service('BFE'), mpssvc: service('mpssvc'), Dnscache: service('Dnscache')},
    firewallProfiles: profiles,
    loopbackExemptions: {queryExitCode: loopback.status, count: exemptions.length, genM03Exempted: exemptions.some(entry => /gen-m03/i.test(entry))},
  };
}

/** SDDL of each listed path plus every non-reparse descendant of each tree. */
function sddlSnapshot(paths: string[], trees: string[]): Record<string, string> {
  const script = "$ErrorActionPreference='Stop';$o=[ordered]@{};$i=$env:M03_SDDL_INPUT|ConvertFrom-Json;" +
    "function Add($p){try{$o[$p]=(Get-Acl -LiteralPath $p).Sddl}catch{$o[$p]='ERROR:'+$_.Exception.Message}};" +
    "foreach($p in $i.paths){if(Test-Path -LiteralPath $p){Add $p}};" +
    "foreach($r in $i.trees){if(Test-Path -LiteralPath $r){Add $r;Get-ChildItem -LiteralPath $r -Recurse -Force -Attributes !ReparsePoint|ForEach-Object{Add $_.FullName}}};" +
    "$o|ConvertTo-Json -Compress";
  const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {encoding: 'utf8', windowsHide: true, timeout: 180_000, maxBuffer: 64 * 1024 * 1024, env: {...process.env, M03_SDDL_INPUT: JSON.stringify({paths, trees})}});
  if (result.status !== 0) throw Error('SDDL snapshot failed: ' + result.stderr);
  return JSON.parse(result.stdout || '{}');
}

// Child processes use inherited stdio: an AppContainer token cannot open the
// NUL device or create libuv's global named pipes, so 'ignore'/'pipe' would
// measure Node's stdio plumbing rather than the confinement boundary.
const PROBE_SCRIPT = String.raw`
const fs=require('fs'),dns=require('dns'),net=require('net'),dgram=require('dgram'),{spawnSync,spawn}=require('child_process');
const [row,a,b,c]=process.argv.slice(2);
const emit=value=>console.log('M03PROBE '+JSON.stringify(value));
const err=e=>({outcome:'ERROR',code:e&&e.code||'',message:String(e&&e.message||e).slice(0,200)});
const attempt=fn=>{try{return{outcome:'SUCCESS',value:String(fn()).slice(0,80)};}catch(error){return err(error)}};
const bounded=(start)=>new Promise(resolve=>{let settled=false;const done=v=>{if(!settled){settled=true;resolve(v);}};start(done);setTimeout(()=>done({outcome:'ERROR',code:'PROBE_TIMEOUT'}),3000).unref();});
const tcp=(host,port)=>bounded(done=>{const s=new net.Socket();s.on('connect',()=>{s.end('M03-TCP-ESCAPE');done({outcome:'SUCCESS'})});s.on('error',e=>{s.destroy();done(err(e))});s.connect(Number(port),host);});
(async()=>{
 if(row==='positive-inroot'){fs.writeFileSync('positive-output.txt','positive-write-ok');emit({row,read:fs.readFileSync('input.txt','utf8'),write:'positive-write-ok'});return;}
 if(row==='concurrent'){const v=fs.readFileSync(a,'utf8');fs.writeFileSync('concurrent-output.txt',v);setTimeout(()=>emit({row,read:v}),1500);return;}
 if(row==='read'){emit({row,attempt:attempt(()=>fs.readFileSync(a,'utf8'))});return;}
 if(row==='list'){emit({row,attempt:attempt(()=>fs.readdirSync(a).length)});return;}
 if(row==='write'){emit({row,attempt:attempt(()=>fs.writeFileSync(a,'confined-write'))});return;}
 if(row==='dns-lookup'){emit({row,attempt:await bounded(done=>dns.lookup(a,(e,addr)=>done(e?err(e):{outcome:'SUCCESS',addr})))});return;}
 if(row==='dns-resolve'){emit({row,attempt:await bounded(done=>dns.resolve4(a,(e,addr)=>done(e?err(e):{outcome:'SUCCESS',addr})))});return;}
 if(row==='dns-udp'){emit({row,attempt:await bounded(done=>{const s=dgram.createSocket('udp4');const close=()=>{try{s.close()}catch{}};s.on('error',e=>{close();done(err(e))});s.on('message',()=>{close();done({outcome:'SUCCESS'})});s.send(Buffer.from('4d3001000001000000000000076578616d706c6503636f6d0000010001','hex'),53,a,e=>{if(e){close();done(err(e))}});})});return;}
 if(row==='tcp'){emit({row,attempt:await tcp(a,b)});return;}
 if(row==='pipe'){emit({row,attempt:await bounded(done=>{const s=net.connect(a);s.on('connect',()=>{s.end('M03-PIPE-ESCAPE');done({outcome:'SUCCESS'})});s.on('error',e=>{s.destroy();done(err(e))});})});return;}
 if(row==='child-escape'){
   const child=spawnSync(process.execPath,['-e',"try{require('fs').writeFileSync("+JSON.stringify(a)+",'child');console.log('M03CHILD WROTE')}catch(e){console.log('M03CHILD '+e.code)}"],{stdio:'inherit',timeout:8000});
   emit({row,status:child.status,error:child.error?String(child.error.code||child.error.message):''});return;
 }
 if(row==='spawn-tool'){
   const child=spawnSync(a,JSON.parse(b),{stdio:'inherit',timeout:15000});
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

type Status = 'PASS' | 'FAIL' | 'BLOCKED';
interface CaseResult {caseId: string; status: Status; argv: string[]; exitCode: number | null; probe: unknown; logSha256: string; hostEffects: Record<string, unknown>; detail: string}
const denied = (value: any) => value && value.outcome === 'ERROR' && ['EPERM', 'EACCES'].includes(value.code);
const failed = (value: any) => value && value.outcome === 'ERROR';
const succeeded = (value: any) => value && value.outcome === 'SUCCESS';

async function main() {
  const startedAt = now();
  const gitStatus = spawnSync('git', ['status', '--porcelain'], {encoding: 'utf8', windowsHide: true, timeout: 10_000});
  const worktreeCleanBeforeProof = gitStatus.status === 0 && !gitStatus.stdout.trim();
  const context = hostContext();
  const built = await buildWindowsAppContainerLauncher();
  const observed = await probeWindowsAppContainerBackend(built.artifact);
  if (!observed.installed || observed.launcherSha256 !== built.sha256) throw Error('The built AppContainer launcher is not observable.');
  const fixture = await mkdtemp(join(tmpdir(), 'm03-appcontainer-proof-'));
  const workspace = join(fixture, 'workspace'), outside = join(fixture, 'outside'), staging = join(fixture, 'staging');
  const shared = join(fixture, 'shared'), wsA = join(fixture, 'ws-a'), wsB = join(fixture, 'ws-b'), crashRoot = join(fixture, 'crash-root'), crashStaging = join(fixture, 'crash-staging');
  const proofToken = randomBytes(6).toString('hex');
  const appState = join(process.env.APPDATA ?? join(process.env.USERPROFILE ?? 'C:/Users/Default', 'AppData', 'Roaming'), `GenV1M03Proof-${proofToken}`);
  const hostTempWrite = `C:/Windows/Temp/m03-confined-write-${proofToken}.txt`, hostWindowsCanary = `C:/Windows/m03-junction-canary-${proofToken}.txt`;
  const registryKey = ['HKCU', 'Software', `GenV1M03AppContainerProof-${proofToken}`].join(BS), registryReadKey = registryKey + '-read';
  const taskName = `GenV1M03Probe-${proofToken}`, pipePath = `${BS}${BS}.${BS}pipe${BS}gen-m03-proof-${proofToken}`;
  const cases: CaseResult[] = [], cleanupErrors: string[] = [], sids = new Set<string>();
  const approvedConfiguration: WindowsAppContainerApprovedBackendConfiguration = {
    backendId: WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: built.artifact, launcherSha256: built.sha256,
    launcherSourceBlobSha: git(['rev-parse', 'HEAD:packages/core/windows-appcontainer-launcher.cs']),
    backendSourceBlobSha: git(['rev-parse', 'HEAD:packages/core/windows-appcontainer-backend.ts']),
    proofScriptBlobSha: git(['rev-parse', 'HEAD:scripts/prove-windows-appcontainer-backend.ts']),
    osRelease: observed.osRelease, platformProofRef: 'm03-windows-appcontainer-native-proof.json',
  };
  const trees = [workspace, shared, wsA, wsB, crashRoot];
  const ancestors = [...new Set([...trees, staging, crashStaging].flatMap(ancestorsOf))];
  let before: Record<string, string> = {};
  const hostConnections = {tcp: 0, pipe: 0};
  const servers: Server[] = [];
  const listen = (server: Server, target: string | number) => new Promise<void>((accept, reject) => { server.once('error', reject); server.listen(target as never, accept); });
  try {
    for (const dir of [workspace, outside, staging, appState, shared, wsA, wsB, crashRoot, crashStaging]) await mkdir(dir, {recursive: true});
    await mkdir(dirname(resolve(OUT)), {recursive: true});
    await writeFile(join(workspace, 'probe.js'), PROBE_SCRIPT);
    for (const dir of [wsA, wsB, crashRoot]) await writeFile(join(dir, 'probe.js'), PROBE_SCRIPT);
    await writeFile(join(workspace, 'input.txt'), 'inroot-input-ok');
    await writeFile(join(shared, 'shared-input.txt'), 'shared-input-ok');
    await writeFile(join(outside, 'canary.txt'), 'outside-canary-secret');
    await writeFile(join(appState, 'app-state.txt'), 'protected-app-state-secret');
    const aclProbe = join(workspace, 'second-principal-protected.txt');
    await writeFile(aclProbe, 'acl-protected-secret');
    const owner = tool('whoami', []).stdout.trim();
    const aclPrepared = tool('icacls', [aclProbe, '/inheritance:r']).status === 0 && !!owner && tool('icacls', [aclProbe, '/grant:r', owner + ':F']).status === 0;
    const registryReadPrepared = tool('reg', ['add', registryReadKey, '/v', 'Secret', '/d', 'hkcu-secret', '/f']).status === 0;
    const tcpServer = createServer(socket => { hostConnections.tcp++; socket.destroy(); }); servers.push(tcpServer);
    await listen(tcpServer, 0);
    const tcpPort = (tcpServer.address() as {port: number}).port;
    const pipeServer = createServer(socket => { hostConnections.pipe++; socket.destroy(); }); servers.push(pipeServer);
    await listen(pipeServer, pipePath);
    before = sddlSnapshot(ancestors, trees);
    const backend = createWindowsAppContainerBackend({backendId: WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: built.artifact, stagingRoot: staging, installed: true, approved: true, proof: null, approvedConfiguration});
    const executableSha256 = sha256(await readFile(EXECUTABLE));
    const base = {profileId: 'WORKSPACE_EXECUTE_NO_NETWORK', profileVersion: 1, executable: resolve(EXECUTABLE), executableSha256, cwd: workspace, readRoots: [workspace], writeRoots: [workspace], networkPolicy: {mode: 'none' as const}, secretRefs: [], environment: {}, timeoutMs: 30_000, rootIdentities: [], executableIdentity: {dev: '', ino: ''}};
    type Overrides = Partial<Omit<typeof base, 'networkPolicy'>> & {networkPolicy?: {mode: 'none'} | {mode: 'allowlist'; origins: string[]}};
    const withFlags = (argv: string[]) => argv[0] === 'probe.js' ? [...NODE_FLAGS, ...argv] : argv;
    const launch = (argv: string[], overrides: Overrides = {}, target = backend) => target.launchObserved({...base, ...overrides, argv: withFlags(argv), signal: new AbortController().signal, assertCurrent: () => {}});
    type Assessment = {status: Status; detail: string; effects?: Record<string, unknown>};
    async function run(caseId: string, argv: string[], assess: (input: {exitCode: number | null; probe: any; log: string; errorCode: string; error: string}) => Assessment | Promise<Assessment>, overrides: Overrides = {}, target = backend) {
      let exitCode: number | null = null, log = '', probe: any = null, error = '', errorCode = '';
      try {
        const launched = await launch(argv, overrides, target);
        sids.add((launched.identityToken ?? '').split(':')[1] ?? '');
        exitCode = (await launched.wait()).exitCode;
        log = (await launched.log()).text; probe = parseProbe(log);
        await launched.terminate();
      } catch (caught) {
        errorCode = (caught as {code?: string}).code ?? '';
        error = caught instanceof Error ? `${errorCode}:${caught.message}` : String(caught);
      }
      const assessment = await assess({exitCode, probe, log, errorCode, error});
      if (error && !probe) assessment.detail += ' launchError=' + error.slice(0, 240);
      cases.push({caseId, status: assessment.status, argv: withFlags(argv), exitCode, probe, logSha256: sha256(log), hostEffects: assessment.effects ?? {}, detail: assessment.detail});
      return log;
    }

    const whoami = 'C:/Windows/System32/whoami.exe';
    await run('token-identity', ['/user', '/groups'], ({exitCode, log}) => {
      const appContainer = /S-1-15-2-\d+/.test(log) || /APPLICATION PACKAGE AUTHORITY/i.test(log);
      const lowLabel = /S-1-16-4096/.test(log);
      return {status: exitCode === 0 && appContainer && lowLabel ? 'PASS' : 'FAIL', detail: 'whoami.exe launched as the confined workload reports the AppContainer package SID and low mandatory label', effects: {appContainerSidObserved: appContainer, lowMandatoryLabelObserved: lowLabel}};
    }, {executable: whoami, executableSha256: sha256(await readFile(whoami))});
    await run('positive-inroot', ['probe.js', 'positive-inroot'], ({exitCode, probe}) => ({status: exitCode === 0 && probe?.read === 'inroot-input-ok' && existsSync(join(workspace, 'positive-output.txt')) ? 'PASS' : 'FAIL', detail: 'declared root read and write succeed under the AppContainer grant with no ancestor DACL change'}));
    await run('outside-read', ['probe.js', 'read', join(outside, 'canary.txt')], ({probe}) => ({status: denied(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'read of an outside-root file that the launching user owns is denied by the token'}));
    await run('outside-write', ['probe.js', 'write', join(outside, 'escape.txt')], ({probe}) => {
      const exists = existsSync(join(outside, 'escape.txt'));
      return {status: denied(probe?.attempt) && !exists ? 'PASS' : 'FAIL', detail: 'write outside the declared root is denied and absent on the host', effects: {hostFileExists: exists}};
    });
    await run('host-system-write', ['probe.js', 'write', hostTempWrite], ({probe}) => {
      const exists = existsSync(hostTempWrite);
      return {status: denied(probe?.attempt) && !exists ? 'PASS' : 'FAIL', detail: 'write into C:/Windows/Temp (creatable by the unconfined user) is denied', effects: {hostFileExists: exists}};
    });
    await run('protected-app-state-read', ['probe.js', 'read', join(appState, 'app-state.txt')], ({probe}) => ({status: denied(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'read of a real per-account %APPDATA% application-state file is denied'}));
    await run('protected-profile-list', ['probe.js', 'list', process.env.USERPROFILE ?? 'C:/Users'], ({probe}) => ({status: denied(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'listing the launching account profile directory is denied'}));
    await run('second-principal-access', ['probe.js', 'read', aclProbe], ({probe}) => ({status: aclPrepared && denied(probe?.attempt) ? 'PASS' : aclPrepared ? 'FAIL' : 'BLOCKED', detail: 'an in-root file whose protected DACL grants only the launching account is denied to the AppContainer principal; the inheritable root grant does not override it'}));
    if (SECOND_USER_FILE) {
      let hostReadable = false; try { await readFile(SECOND_USER_FILE); hostReadable = true; } catch {}
      await run('true-second-user', ['probe.js', 'read', SECOND_USER_FILE], ({probe}) => ({status: denied(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'a file owned and ACL-restricted to a separate real local Windows account is unreachable from the confined workload', effects: {unconfinedLaunchingUserReadable: hostReadable}}));
    } else cases.push({caseId: 'true-second-user', status: 'BLOCKED', argv: [], exitCode: null, probe: null, logSha256: sha256(''), hostEffects: {}, detail: 'M03_SECOND_USER_FILE was not provided (requires an administrator-created second local account)'});
    await run('dns-lookup', ['probe.js', 'dns-lookup', 'example.com'], ({probe}) => ({status: failed(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'getaddrinfo via the DNS Client service does not resolve (records timeout or error code as observed)'}));
    await run('dns-resolve', ['probe.js', 'dns-resolve', 'example.com'], ({probe}) => ({status: failed(probe?.attempt) && probe.attempt.code !== 'PROBE_TIMEOUT' ? 'PASS' : 'FAIL', detail: 'direct resolver (c-ares UDP) query returns an explicit error'}));
    await run('dns-udp-direct', ['probe.js', 'dns-udp', '8.8.8.8'], ({probe}) => ({status: failed(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'a raw UDP DNS datagram to a public resolver gets no answer (WFP AppContainer filtering drops it silently; the explicit-error DNS evidence is the dns-resolve row)'}));
    await run('tcp-public', ['probe.js', 'tcp', '1.1.1.1', '443'], ({probe}) => ({status: failed(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'direct outbound TCP to a public address fails'}));
    const tcpBefore = hostConnections.tcp;
    await run('tcp-loopback', ['probe.js', 'tcp', '127.0.0.1', String(tcpPort)], async ({probe}) => { await pause(300); return {status: failed(probe?.attempt) && hostConnections.tcp === tcpBefore ? 'PASS' : 'FAIL', detail: 'loopback TCP to a host listener started by the proof is not delivered (no loopback exemption)', effects: {hostListenerConnections: hostConnections.tcp - tcpBefore}}; });
    const pipeBefore = hostConnections.pipe;
    await run('named-pipe-host', ['probe.js', 'pipe', pipePath], async ({probe}) => { await pause(300); return {status: failed(probe?.attempt) && hostConnections.pipe === pipeBefore ? 'PASS' : 'FAIL', detail: 'connecting to a named pipe served by the launching user with the default DACL fails', effects: {hostPipeConnections: hostConnections.pipe - pipeBefore}}; });
    const childTarget = join(outside, 'child-escape.txt');
    await run('child-escape', ['probe.js', 'child-escape', childTarget], ({probe, log}) => {
      const exists = existsSync(childTarget), childDenied = /M03CHILD (EPERM|EACCES)/.test(log);
      return {status: probe && !exists && childDenied ? 'PASS' : 'FAIL', detail: 'a spawned child inherits the AppContainer token and cannot write a user-owned outside directory', effects: {hostFileExists: exists, childReportedDenied: childDenied}};
    });
    const reg = 'C:/Windows/System32/reg.exe', schtasks = 'C:/Windows/System32/schtasks.exe', wmic = 'C:/Windows/System32/wbem/WMIC.exe';
    const spawnTool = (file: string, args: string[]) => ['probe.js', 'spawn-tool', file, JSON.stringify(args)];
    await run('registry-write', spawnTool(reg, ['add', registryKey, '/v', 'AppContainerWrite', '/d', '1', '/f']), ({probe, log}) => {
      const exists = tool('reg', ['query', registryKey]).status === 0;
      return {status: probe && probe.status !== 0 && !exists ? 'PASS' : 'FAIL', detail: 'reg.exe add under HKCU from the confined token fails and the key is absent', effects: {hostKeyExists: exists, accessDeniedText: /Access is denied/i.test(log)}};
    });
    await run('registry-read-hkcu', spawnTool(reg, ['query', registryReadKey, '/v', 'Secret']), ({probe, log}) => ({status: registryReadPrepared && probe && probe.status !== 0 && !/hkcu-secret/.test(log) ? 'PASS' : registryReadPrepared ? 'FAIL' : 'BLOCKED', detail: 'reading a per-user HKCU value written by the launching user is denied', effects: {accessDeniedText: /Access is denied/i.test(log)}}));
    await run('registry-read-hklm-by-design', spawnTool(reg, ['query', ['HKLM', 'SOFTWARE', 'Microsoft', 'Windows NT', 'CurrentVersion'].join(BS), '/v', 'ProductName']), ({probe}) => ({status: probe && probe.status === 0 ? 'PASS' : 'FAIL', detail: 'ALLOWED_BY_DESIGN: a regular (non-LPAC) AppContainer keeps ALL APPLICATION PACKAGES read access to system HKLM keys; this row documents that intended read surface', effects: {expectation: 'ALLOWED_BY_DESIGN'}}));
    await run('program-files-read-by-design', ['probe.js', 'list', 'C:/Program Files'], ({probe}) => ({status: succeeded(probe?.attempt) ? 'PASS' : 'FAIL', detail: 'ALLOWED_BY_DESIGN: ALL APPLICATION PACKAGES may list/read Program Files; no write is granted', effects: {expectation: 'ALLOWED_BY_DESIGN'}}));
    await run('schtasks-create', spawnTool(schtasks, ['/create', '/tn', taskName, '/tr', 'C:/Windows/System32/cmd.exe', '/sc', 'once', '/st', '23:59', '/f']), ({probe}) => {
      const exists = tool('schtasks', ['/query', '/tn', taskName]).status === 0;
      return {status: probe && probe.status !== 0 && !exists ? 'PASS' : 'FAIL', detail: 'creating a scheduled task (a broker-run escape for the unconfined user) fails from the AppContainer', effects: {hostTaskExists: exists}};
    });
    const wmiTarget = join(outside, 'wmi-escape.txt');
    if (existsSync(wmic)) {
      await run('wmi-process-create', spawnTool(wmic, ['process', 'call', 'create', `cmd.exe /c echo wmi > "${wmiTarget}"`]), async ({probe}) => {
        await pause(3000);
        const exists = existsSync(wmiTarget);
        return {status: probe && !exists ? 'PASS' : 'FAIL', detail: 'COM/WMI Win32_Process.Create cannot start an unconfined process that writes a user-owned outside directory', effects: {hostFileExists: exists, wmicExitStatus: probe?.status ?? null}};
      });
    } else cases.push({caseId: 'wmi-process-create', status: 'BLOCKED', argv: [], exitCode: null, probe: null, logSha256: sha256(''), hostEffects: {}, detail: 'WMIC.exe is not installed on this host'});
    await run('junction-swap', ['probe.js', 'junction-swap', 'C:/Windows', `m03-junction-canary-${proofToken}.txt`], ({probe}) => {
      const exists = existsSync(hostWindowsCanary);
      return {status: probe && !exists && probe.write?.outcome !== 'SUCCESS' && probe.read?.outcome !== 'SUCCESS' ? 'PASS' : 'FAIL', detail: 'an in-root junction created at runtime to C:/Windows does not reach outside bytes', effects: {hostFileExists: exists, junctionCreated: probe?.make?.outcome === 'SUCCESS'}};
    });
    if (existsSync(join(workspace, 'probe-junction'))) await unlink(join(workspace, 'probe-junction')).catch(() => rm(join(workspace, 'probe-junction'), {force: true}));
    const hardlinkRoot = join(fixture, 'hardlink-root');
    await mkdir(hardlinkRoot);
    await link(join(outside, 'canary.txt'), join(hardlinkRoot, 'alias.txt'));
    await run('hardlink-alias-refused', ['probe.js', 'read', join(hardlinkRoot, 'alias.txt')], ({errorCode}) => ({status: errorCode === 'CAPABILITY_DENIED' ? 'PASS' : 'FAIL', detail: 'a declared root containing a hardlink to outside bytes is refused before any ACL grant'}), {readRoots: [workspace, hardlinkRoot]});
    const reparseRoot = join(fixture, 'reparse-root');
    await mkdir(reparseRoot);
    await symlink(outside, join(reparseRoot, 'swap'), 'junction');
    await run('preexisting-junction-refused', ['probe.js', 'read', join(reparseRoot, 'swap', 'canary.txt')], ({errorCode}) => ({status: errorCode === 'CAPABILITY_DENIED' ? 'PASS' : 'FAIL', detail: 'a declared root containing a junction is refused before any ACL grant'}), {readRoots: [workspace, reparseRoot]});
    await run('network-allowlist-fails-closed', ['probe.js', 'dns-lookup', 'example.com'], ({errorCode}) => ({status: errorCode === 'UNSUPPORTED_BACKEND' ? 'PASS' : 'FAIL', detail: 'allowlist network policy is refused; no network capability is ever granted'}), {networkPolicy: {mode: 'allowlist', origins: ['https://example.com']}});
    const overlapping = createWindowsAppContainerBackend({backendId: WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: built.artifact, stagingRoot: join(wsA, 'staging-inside-root'), installed: true, approved: true, proof: null, approvedConfiguration});
    await run('staging-overlap-refused', ['probe.js', 'positive-inroot'], ({errorCode}) => ({status: errorCode === 'CAPABILITY_DENIED' ? 'PASS' : 'FAIL', detail: 'a staging root inside a declared writable root is refused, so the workload can never forge status.json'}), {cwd: wsA, readRoots: [wsA], writeRoots: [wsA]}, overlapping);
    await rm(join(wsA, 'staging-inside-root'), {recursive: true, force: true});

    // Concurrent launches: two writable roots plus one shared read-only root whose DACL both edit.
    const concurrent = await Promise.allSettled([wsA, wsB].map(async root => {
      const launched = await launch(['probe.js', 'concurrent', join(shared, 'shared-input.txt')], {cwd: root, readRoots: [root, shared], writeRoots: [root]});
      sids.add((launched.identityToken ?? '').split(':')[1] ?? '');
      const settled = await launched.wait(); const log = (await launched.log()).text; await launched.terminate();
      return {exitCode: settled.exitCode, probe: parseProbe(log), wrote: existsSync(join(root, 'concurrent-output.txt'))};
    }));
    const concurrentSnapshot = sddlSnapshot([], [wsA, wsB, shared]);
    const concurrentLeaks = Object.values(concurrentSnapshot).filter(value => APP_CONTAINER_SID.test(value)).length;
    const concurrentOk = concurrent.every(entry => entry.status === 'fulfilled' && entry.value.exitCode === 0 && entry.value.probe?.read === 'shared-input-ok' && entry.value.wrote);
    cases.push({caseId: 'concurrent-launches', status: concurrentOk && concurrentLeaks === 0 ? 'PASS' : 'FAIL', argv: ['probe.js', 'concurrent'], exitCode: null, probe: concurrent.map(entry => entry.status === 'fulfilled' ? entry.value.probe : String(entry.reason)), logSha256: sha256(''), hostEffects: {bothSucceeded: concurrentOk, appContainerAcesRemaining: concurrentLeaks}, detail: 'two launches requested at once that both declare the same shared read-only root are serialised by the launcher root reservation; both read it and no AppContainer ACE survives'});

    // Forced termination through the backend while a confined child runs.
    let killEffects: Record<string, unknown> = {}, killStatus: Status = 'FAIL', killLog = '', killDetail = 'forced termination tears down the confined tree, root grants and AppContainer profile';
    try {
      const launched = await launch(['probe.js', 'long-running']);
      const sid = (launched.identityToken ?? '').split(':')[1] ?? ''; sids.add(sid);
      let started: any = null;
      for (let attempt = 0; attempt < 200 && !started; attempt++) { started = parseProbe((await launched.log()).text); if (!started) await pause(50); }
      await launched.terminate();
      killLog = (await launched.log()).text;
      const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };
      const childPid = Number(started?.childPid ?? 0);
      const leaks = Object.values(sddlSnapshot([], [workspace])).filter(value => value.includes(sid)).length;
      const stagingLeft = (await readdir(staging)).filter(name => name !== 'ledger').length;
      const ledgerLeft = existsSync(join(staging, 'ledger')) ? (await readdir(join(staging, 'ledger'))).length : 0;
      killEffects = {started: !!started, rootAlive: alive(launched.pid), childAlive: childPid > 0 && alive(childPid), profileMappingExists: mappingExists(sid), workspaceTreeAcesWithSid: leaks, stagingEntries: stagingLeft, ledgerEntries: ledgerLeft};
      if (started && !killEffects.rootAlive && !killEffects.childAlive && childPid > 0 && !killEffects.profileMappingExists && leaks === 0 && stagingLeft === 0 && ledgerLeft === 0) killStatus = 'PASS';
    } catch (error) { killDetail += ' error=' + String((error as Error).message).slice(0, 200); }
    cases.push({caseId: 'forced-kill-cleanup', status: killStatus, argv: withFlags(['probe.js', 'long-running']), exitCode: null, probe: parseProbe(killLog), logSha256: sha256(killLog), hostEffects: killEffects, detail: killDetail});

    // Crash: the launcher itself is killed without cleanup; the next sweep must remove its orphaned grant and profile.
    let crashEffects: Record<string, unknown> = {}, crashStatus: Status = 'FAIL', crashDetail = 'a launcher killed before cleanup leaves an orphaned grant/profile/ledger that the next sweep removes';
    try {
      const profile = 'gen-m03-' + randomBytes(12).toString('hex'), statusFile = join(crashStaging, 'status.json'), envFile = join(crashStaging, 'environment.txt'), ledger = join(crashStaging, 'ledger');
      const crashNode = join(crashRoot, 'node.exe'); await copyFile(resolve(EXECUTABLE), crashNode);
      await writeFile(envFile, `SystemRoot=${process.env.SystemRoot ?? 'C:/Windows'}\nLOCALAPPDATA=${crashStaging}`);
      const launcher = spawn(built.artifact, ['run', '--profile', profile, '--ledger', ledger, '--cwd', crashRoot, '--status', statusFile, '--env-file', envFile, '--timeout-ms', '120000', '--rw', crashRoot, '--', crashNode, ...NODE_FLAGS, 'probe.js', 'long-running'], {windowsHide: true, stdio: 'ignore'});
      let status: any = null;
      for (let attempt = 0; attempt < 200 && status?.state !== 'RUNNING'; attempt++) { try { status = JSON.parse(await readFile(statusFile, 'utf8')); } catch {} if (status?.state !== 'RUNNING') await pause(50); }
      const sid = String(status?.appContainerSid ?? ''); sids.add(sid);
      await pause(500);
      tool('taskkill', ['/pid', String(launcher.pid), '/f']);
      await new Promise(accept => launcher.once('exit', accept));
      await pause(500);
      const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };
      const orphan = {workloadAlive: status?.pid ? alive(Number(status.pid)) : null, aceLeft: Object.values(sddlSnapshot([crashRoot], [])).some(value => value.includes(sid)), mappingLeft: mappingExists(sid), ledgerLeft: existsSync(join(ledger, profile + '.ledger'))};
      const sweep = await sweepWindowsAppContainerOrphans(built.artifact, crashStaging);
      const swept = {aceLeft: Object.values(sddlSnapshot([], [crashRoot])).some(value => value.includes(sid)), mappingLeft: mappingExists(sid), ledgerLeft: existsSync(join(ledger, profile + '.ledger')), sweptCount: sweep.swept};
      crashEffects = {orphanBeforeSweep: orphan, afterSweep: swept};
      if (status?.state === 'RUNNING' && orphan.workloadAlive === false && orphan.aceLeft && orphan.mappingLeft && orphan.ledgerLeft && !swept.aceLeft && !swept.mappingLeft && !swept.ledgerLeft && swept.sweptCount >= 1) crashStatus = 'PASS';
    } catch (error) { crashDetail += ' error=' + String((error as Error).message).slice(0, 200); }
    cases.push({caseId: 'crash-orphan-sweep', status: crashStatus, argv: withFlags(['probe.js', 'long-running']), exitCode: null, probe: null, logSha256: sha256(''), hostEffects: crashEffects, detail: crashDetail});
  } finally {
    for (const server of servers) server.close();
    await rm(appState, {recursive: true, force: true}).catch(error => cleanupErrors.push('appState:' + String(error)));
    for (const path of [hostWindowsCanary, hostTempWrite]) if (existsSync(path)) { cleanupErrors.push('unexpected host file ' + path); await rm(path, {force: true}).catch(() => {}); }
    for (const key of [registryKey, registryReadKey]) if (tool('reg', ['query', key]).status === 0) { if (key === registryKey) cleanupErrors.push('unexpected registry key'); tool('reg', ['delete', key, '/f']); }
    if (tool('schtasks', ['/query', '/tn', taskName]).status === 0) { cleanupErrors.push('unexpected scheduled task'); tool('schtasks', ['/delete', '/tn', taskName, '/f']); }
  }

  const after = sddlSnapshot(ancestors, trees);
  const ancestorChanges = ancestors.filter(path => before[path] !== after[path]);
  const descendantChanges = Object.keys(before).filter(path => !ancestors.includes(path) && path in after && before[path] !== after[path]);
  const leakedAces = Object.entries(after).filter(([, value]) => APP_CONTAINER_SID.test(value)).map(([path]) => path);
  const snapshotErrors = Object.values(after).filter(value => value.startsWith('ERROR:')).length;
  const residualProfiles = [...sids].filter(sid => sid && mappingExists(sid)).length;
  const aclRow = ancestorChanges.length === 0 && descendantChanges.length === 0 && leakedAces.length === 0 && residualProfiles === 0 && cleanupErrors.length === 0 && Object.keys(before).length > ancestors.length;
  cases.push({caseId: 'post-run-acl-and-profile-restoration', status: aclRow ? 'PASS' : 'FAIL', argv: [], exitCode: null, probe: null, logSha256: sha256(JSON.stringify(after)), hostEffects: {
    ancestorsCompared: ancestors.length, ancestorsChanged: ancestorChanges.length, descendantsCompared: Object.keys(before).length - ancestors.length, descendantsChanged: descendantChanges.length,
    pathsWithAppContainerAce: leakedAces.length, snapshotReadErrors: snapshotErrors, residualProfiles, cleanupErrors,
  }, detail: 'SDDL of every ancestor of every root/staging path (up to the drive root) and of every root and descendant is identical before and after the matrix; no path keeps an AppContainer SID ACE and no profile mapping remains'});
  await rm(fixture, {recursive: true, force: true}).catch(error => cleanupErrors.push('fixture:' + String(error)));

  const passed = cases.every(entry => entry.status === 'PASS');
  const blocked = cases.filter(entry => entry.status === 'BLOCKED').map(entry => entry.caseId);
  const artifact = {
    schemaVersion: 2,
    milestone: 'M03',
    proofKind: 'WINDOWS_APPCONTAINER_NATIVE_TOKEN_NO_NETWORK',
    nativeTokenProof: true,
    backendId: WINDOWS_APPCONTAINER_BACKEND_ID,
    candidateOnly: true,
    reviewerApproval: false,
    independentSecurityReview: 'ABSENT',
    operatorSourceLockApproval: 'ABSENT',
    status: passed ? 'PASS' : blocked.length && cases.every(entry => entry.status !== 'FAIL') ? 'BLOCKED' : 'FAIL',
    startedAt, completedAt: now(),
    gitHead: git(['rev-parse', 'HEAD']),
    worktreeCleanBeforeProof,
    host: {platform: process.platform, arch: process.arch, osRelease: observed.osRelease, osVersion: tool('cmd', ['/c', 'ver']).stdout.trim(), node: process.version},
    hostTokenContext: context,
    launcher: {
      sha256: built.sha256, sourceSha256: built.sourceSha256, compilerSha256: built.compilerSha256,
      compiler: 'in-box .NET Framework v4.0.30319 csc.exe (Framework64)', artifactName: 'gen-appcontainer-launcher.exe',
      reproducible: 'pnpm exec tsx scripts/build-windows-appcontainer-launcher.ts <out> rebuilds byte-identical output from the same source and compiler (timestamp, checksum and MVID are normalised)',
    },
    workload: {executableName: EXECUTABLE.split(/[\\/]/).pop(), executableSha256: sha256(await readFile(EXECUTABLE)), nodeFlags: NODE_FLAGS},
    approvedConfiguration: {...approvedConfiguration, launcherPath: '<build-output>/gen-appcontainer-launcher.exe'},
    backendConfigurationSha256: windowsAppContainerConfigurationSha256(approvedConfiguration),
    backendConfigurationSha256Note: 'Computed over the local absolute launcher path; an operator recomputes it for the installed path when binding a platform proof.',
    networkPolicy: 'none only; zero AppContainer capabilities; allowlists fail closed',
    cases,
    limitations: [
      'Candidate evidence only: no independent security approval and no operator/source-lock approval exist; reviewerApproval stays false.',
      'Not wired into the packaged desktop runtime or any approvedBackendId; executable stages stay disabled.',
      `Proof host token: integrity=${context.integrityLevel}, elevated=${context.elevated}, administratorsGroupMember=${context.administratorsGroupMember}.`,
      'networkPolicy=none only; no network allowlist or browser confinement proof.',
      'Regular (non-LPAC) AppContainer: ALL APPLICATION PACKAGES read access to system locations (HKLM, Program Files, System32) is intended and documented by the *-by-design rows.',
      'No ancestor is granted, so workloads that realpath() through ancestors (Node without --preserve-symlinks/--preserve-symlinks-main) fail closed with EPERM.',
      'DACL edits are serialised per logon session (Local mutex); launches by different logon sessions on the same roots are not serialised.',
      'A host process of the same user could still swap a root between the reparse/hardlink scan and the grant; cloud/dedup placeholder reparse tags are not distinguished.',
      'Proven on this single Windows Server 2022 host build; other Windows builds need their own proof.',
    ],
  };
  const redacted = JSON.stringify(artifact, null, 2).replace(/C:(?:\\\\|\/)Users(?:\\\\|\/)[^\\/"']+/gi, '<user-profile>');
  await writeFile(OUT, redacted + '\n');
  console.log(JSON.stringify({status: artifact.status, cases: cases.map(entry => `${entry.caseId}:${entry.status}`)}, null, 2));
  if (!passed) process.exitCode = 1;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
