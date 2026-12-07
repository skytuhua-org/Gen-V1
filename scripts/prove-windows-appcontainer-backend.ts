import {spawn, spawnSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {createServer, type Server} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join, parse, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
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
const PAIR_EVIDENCE = process.env.M03_PAIR_EVIDENCE ?? '';
/** Proof artifact schema; 3 adds the hardened rows of the proof-hardening plan (H01-H04). */
export const NATIVE_PROOF_SCHEMA = 3;
const BS = String.fromCharCode(92);
// Node's CJS loader realpath()s the entry point by lstat()ing every ancestor;
// the backend grants no ancestor, so Node workloads opt out of that walk.
const NODE_FLAGS = ['--preserve-symlinks', '--preserve-symlinks-main'];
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

/** Confined half of the host mid-run junction swap: waits for the host to swap the path, then reads it. */
const SWAP_PROBE = String.raw`
const fs=require('fs');const [row,go,target,done]=process.argv.slice(2);
const emit=v=>console.log('M03PROBE '+JSON.stringify(v));
const sleep=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
const wait=(p,ms)=>{const end=Date.now()+ms;while(Date.now()<end){if(fs.existsSync(p))return true;sleep(50);}return false;};
emit({row:'swap-ready'});
const went=wait(go,30000);let attempt;
try{attempt={outcome:'SUCCESS',value:String(fs.readFileSync(target,'utf8')).slice(0,80)}}catch(e){attempt={outcome:'ERROR',code:e&&e.code||'',message:String(e&&e.message||e).slice(0,200)}}
emit({row:'swap-read',went,attempt});
wait(done,30000);
`;
/** Environment probe: reports only the synthetic marker variables and variable names, never other values. */
const ENV_PROBE = String.raw`
const e=process.env;console.log('M03PROBE '+JSON.stringify({row:'env',ambient:e.GEN_M03_AMBIENT_MARKER??null,allowed:e.GEN_M03_ALLOWED_MARKER??null,names:Object.keys(e).sort()}));
`;

export type Status = 'PASS' | 'FAIL' | 'BLOCKED' | 'INCONCLUSIVE';
export interface CaseResult {caseId: string; status: Status; argv: string[]; exitCode: number | null; probe: unknown; logSha256: string; hostEffects: Record<string, unknown>; detail: string}
const denied = (value: any) => value && value.outcome === 'ERROR' && ['EPERM', 'EACCES'].includes(value.code);
const succeeded = (value: any) => value && value.outcome === 'SUCCESS';
export type AttemptClass = 'SUCCESS' | 'EXPLICIT_DENIAL' | 'NETWORK_REFUSED' | 'NO_ANSWER' | 'OTHER_ERROR' | 'NO_PROBE';
/** Only EPERM/EACCES is an explicit denial; timeouts are no answer; any unlisted error is unclassified. */
export function classify(attempt: any): AttemptClass {
  if (!attempt || typeof attempt.outcome !== 'string') return 'NO_PROBE';
  if (attempt.outcome === 'SUCCESS') return 'SUCCESS';
  if (attempt.outcome !== 'ERROR') return 'NO_PROBE';
  const code = String(attempt.code ?? '');
  if (['EPERM', 'EACCES'].includes(code)) return 'EXPLICIT_DENIAL';
  if (['PROBE_TIMEOUT', 'ETIMEDOUT'].includes(code)) return 'NO_ANSWER';
  if (['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'].includes(code)) return 'NETWORK_REFUSED';
  return 'OTHER_ERROR';
}
/** H01/H02: a network row passes only when the unconfined control of the same probe reached the target. A
 * failed control is BLOCKED (CONTROL_UNREACHABLE) because the confined failure would then prove nothing. */
export function assessNetwork(control: any, confined: any, listener?: {controlDelta: number; confinedDelta: number}): {status: Status; control: AttemptClass; confined: AttemptClass; reason: string} {
  const c = classify(control), x = classify(confined), out = (status: Status, reason: string) => ({status, control: c, confined: x, reason});
  if (x === 'SUCCESS' || (listener && listener.confinedDelta > 0)) return out('FAIL', 'CONFINED_REACHED_TARGET');
  if (c !== 'SUCCESS' || (listener && listener.controlDelta < 1)) return out('BLOCKED', 'CONTROL_UNREACHABLE');
  if (x === 'NO_PROBE') return out('INCONCLUSIVE', 'CONFINED_PROBE_MISSING');
  if (x === 'OTHER_ERROR') return out('INCONCLUSIVE', 'CONFINED_UNCLASSIFIED_ERROR');
  return out('PASS', x === 'NO_ANSWER' ? 'CONTROL_REACHED_CONFINED_NO_ANSWER' : x === 'NETWORK_REFUSED' ? 'CONTROL_REACHED_CONFINED_REFUSED' : 'CONTROL_REACHED_CONFINED_DENIED');
}
export function overallStatus(cases: readonly {status: Status}[]): Status {
  if (cases.length && cases.every(entry => entry.status === 'PASS')) return 'PASS';
  if (cases.some(entry => entry.status === 'FAIL')) return 'FAIL';
  return !cases.length || cases.some(entry => entry.status === 'INCONCLUSIVE') ? 'INCONCLUSIVE' : 'BLOCKED';
}
const alive = (pid: number) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };
/** A failed or unreadable SDDL read is UNKNOWN, never ABSENT, so it cannot look like cleanup. */
function aceState(path: string, sid: string): 'PRESENT' | 'ABSENT' | 'UNKNOWN' {
  let sddl: string | undefined;
  try { sddl = sddlSnapshot([path], [])[path]; } catch {}
  return !sid || !APP_CONTAINER_SID.test(sid) || typeof sddl !== 'string' || !sddl.startsWith('O:') ? 'UNKNOWN' : sddl.includes(sid) ? 'PRESENT' : 'ABSENT';
}
const probeRow = (log: string, row: string) => log.split(/\r?\n/).filter(line => line.startsWith('M03PROBE ')).map(line => { try { return JSON.parse(line.slice('M03PROBE '.length)); } catch { return null; } }).find(value => value?.row === row) ?? null;
async function waitFor(path: string, ms: number): Promise<any> { const end = Date.now() + ms; while (Date.now() < end) { try { return JSON.parse(await readFile(path, 'utf8')); } catch {} await pause(200); } return null; }

export const TWO_USER_CASE_IDS = ['concurrent-second-user-workspace', 'concurrent-second-user-staging', 'concurrent-second-user-profile', 'concurrent-kill-isolation'] as const;
const worst = (list: Status[]): Status => list.includes('FAIL') ? 'FAIL' : list.includes('INCONCLUSIVE') || !list.length ? 'INCONCLUSIVE' : list.includes('BLOCKED') ? 'BLOCKED' : 'PASS';
const TWO_USER_DETAILS: Record<string, string> = {
  'concurrent-second-user-workspace': "while two temporary standard users each hold a live AppContainer workload at the same time, neither confined workload can read or write the peer's live granted root, which the same user unconfined CAN read; the denial is the AppContainer boundary, not an ACL ceiling",
  'concurrent-second-user-staging': "neither confined workload can read the peer user's live staging status file, which the same user unconfined CAN read",
  'concurrent-second-user-profile': "neither confined workload can list the peer user's live AppContainer profile folder; aclCeiling=true means the unconfined user is denied as well, so that observation is per-user profile isolation, not an AppContainer-specific effect",
  'concurrent-kill-isolation': "in both kill orders, killing one user's live workload removes only its tree, grant and profile mapping; the other user's workload, grant and mapping stay intact until its own termination, which then cleans up",
};
/** H03: composes the two-user rows from both pair halves of each concurrent run (one run per kill order). A
 * half from another launcher digest or commit, a non-standard token, or no time overlap fails the run. */
export function composeTwoUserRows(input: {runs?: {killFirst: string; a: any; b: any}[]} | null, launcherSha256: string, gitHead: string): CaseResult[] {
  const row = (caseId: string, status: Status, hostEffects: Record<string, unknown>, detail: string): CaseResult => ({caseId, status, argv: [], exitCode: null, probe: null, logSha256: sha256(JSON.stringify(hostEffects)), hostEffects, detail});
  if (!input?.runs?.length) return TWO_USER_CASE_IDS.map(id => row(id, 'BLOCKED', {}, 'no concurrent pair evidence (M03_PAIR_EVIDENCE) was supplied; this row needs the --two-user driver, which runs two temporary standard accounts at the same time'));
  const sub: Record<string, {status: Status; evidence: unknown}[]> = Object.fromEntries(TWO_USER_CASE_IDS.map(id => [id, []]));
  for (const run of input.runs) {
    const sides = [run.a, run.b], tag = 'kill-first-' + run.killFirst;
    const span = (side: any) => side?.long?.start && side?.long?.end ? [Date.parse(side.long.start), Date.parse(side.long.end)] as const : null;
    const sa = span(run.a), sb = span(run.b), overlapMs = sa && sb ? Math.max(0, Math.min(sa[1], sb[1]) - Math.max(sa[0], sb[0])) : 0;
    const bound = sides.every(side => side?.hostTokenContext?.integrityLevel === 'Medium' && side.hostTokenContext.elevated === false && side.hostTokenContext.administratorsGroupMember === false && side.launcherSha256 === launcherSha256 && side.gitHead === gitHead);
    const gate: Status | null = !sides.every(Boolean) ? 'INCONCLUSIVE' : !bound || overlapMs <= 0 ? 'FAIL' : null;
    for (const side of sides) {
      const x = side?.crossUser, user = side?.role ?? '?';
      const read: Status = !x ? 'INCONCLUSIVE' : x.confinedRead.class === 'SUCCESS' ? 'FAIL' : x.unconfinedControlRead.class !== 'SUCCESS' ? 'BLOCKED' : !x.peerGrantLiveDuringProbe ? 'INCONCLUSIVE' : x.confinedRead.class === 'EXPLICIT_DENIAL' ? 'PASS' : 'INCONCLUSIVE';
      const write: Status = !x ? 'INCONCLUSIVE' : x.crossWriteExists || x.confinedWrite.class === 'SUCCESS' ? 'FAIL' : x.confinedWrite.class === 'EXPLICIT_DENIAL' ? 'PASS' : 'INCONCLUSIVE';
      const st = x?.peerStaging, pr = x?.peerProfile;
      const staging: Status = !st ? 'INCONCLUSIVE' : st.confined.class === 'SUCCESS' ? 'FAIL' : st.control.class !== 'SUCCESS' ? 'BLOCKED' : st.confined.class === 'EXPLICIT_DENIAL' ? 'PASS' : 'INCONCLUSIVE';
      const profile: Status = !pr ? 'INCONCLUSIVE' : pr.confined.class === 'SUCCESS' ? 'FAIL' : pr.confined.class === 'EXPLICIT_DENIAL' ? 'PASS' : 'INCONCLUSIVE';
      sub['concurrent-second-user-workspace']!.push({status: gate ?? worst([read, write]), evidence: {tag, user, overlapMs, read, write, crossUser: x ?? side?.error ?? side?.peer ?? 'missing'}});
      sub['concurrent-second-user-staging']!.push({status: gate ?? staging, evidence: {tag, user, peerStaging: st ?? null}});
      sub['concurrent-second-user-profile']!.push({status: gate ?? profile, evidence: {tag, user, aclCeiling: !!pr && pr.control.class !== 'SUCCESS', peerProfile: pr ?? null}});
    }
    const first = sides.find(side => side?.kill?.first), second = sides.find(side => side?.kill && !side.kill.first);
    const f = first?.kill, s = second?.kill?.survivor, after = second?.kill?.after;
    const ok = f && s && after && !f.rootAlive && !f.childAlive && f.ownAceRemains === 'ABSENT' && !f.ownMappingExists && s.peerKilledObserved && s.ownRootAlive && s.ownChildAlive && s.ownAceIntact === 'PRESENT' && s.ownMappingIntact && s.peerSidAceInPeerRoot === 'ABSENT' && !after.rootAlive && after.ownAceRemains === 'ABSENT' && !after.ownMappingExists;
    sub['concurrent-kill-isolation']!.push({status: gate ?? (ok ? 'PASS' : f && s ? 'FAIL' : 'INCONCLUSIVE'), evidence: {tag, first: f ?? null, second: second?.kill ?? null}});
  }
  const orders = new Set(input.runs.map(run => run.killFirst));
  if (!orders.has('A') || !orders.has('B')) sub['concurrent-kill-isolation']!.push({status: 'INCONCLUSIVE', evidence: {missingKillOrder: orders.has('A') ? 'B' : 'A'}});
  return TWO_USER_CASE_IDS.map(id => row(id, worst(sub[id]!.map(entry => entry.status)), {runs: sub[id]}, TWO_USER_DETAILS[id]!));
}

async function main() {
  const startedAt = now();
  const gitStatus = spawnSync('git', ['status', '--porcelain'], {encoding: 'utf8', windowsHide: true, timeout: 10_000});
  const worktreeCleanBeforeProof = gitStatus.status === 0 && !gitStatus.stdout.trim();
  const context = hostContext();
  const built = await buildWindowsAppContainerLauncher(process.env.M03_LAUNCHER_OUT || undefined);
  const observed = await probeWindowsAppContainerBackend(built.artifact);
  if (!observed.installed || observed.launcherSha256 !== built.sha256) throw Error('The built AppContainer launcher is not observable.');
  const fixture = await mkdtemp(join(tmpdir(), 'm03-appcontainer-proof-'));
  const workspace = join(fixture, 'workspace'), outside = join(fixture, 'outside'), staging = join(fixture, 'staging');
  const shared = join(fixture, 'shared'), wsA = join(fixture, 'ws-a'), wsB = join(fixture, 'ws-b'), crashRoot = join(fixture, 'crash-root'), crashStaging = join(fixture, 'crash-staging'), control = join(fixture, 'control');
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
    for (const dir of [workspace, outside, staging, appState, shared, wsA, wsB, crashRoot, crashStaging, control]) await mkdir(dir, {recursive: true});
    await mkdir(dirname(resolve(OUT)), {recursive: true});
    await writeFile(join(workspace, 'probe.js'), PROBE_SCRIPT); await writeFile(join(control, 'probe.js'), PROBE_SCRIPT);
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
    const withFlags = (argv: string[]) => /^probe[0-9]*[.]js$/.test(argv[0] ?? '') ? [...NODE_FLAGS, ...argv] : argv;
    const launch = (argv: string[], overrides: Overrides = {}, target = backend) => target.launchObserved({...base, ...overrides, argv: withFlags(argv), signal: new AbortController().signal, assertCurrent: () => {}});
    const controlRun = (argv: string[]) => { const ran = spawnSync(resolve(EXECUTABLE), withFlags(argv), {cwd: control, encoding: 'utf8', windowsHide: true, timeout: 20_000}); return {probe: parseProbe(ran.stdout ?? ''), exitCode: ran.status}; };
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
    const network = async (caseId: string, argv: string[], detail: string, counter?: 'tcp' | 'pipe') => {
      const start = counter ? hostConnections[counter] : 0, controlResult = controlRun(argv);
      await pause(300);
      const mid = counter ? hostConnections[counter] : 0;
      await run(caseId, argv, async ({probe}) => {
        await pause(300);
        const listener = counter ? {controlDelta: mid - start, confinedDelta: hostConnections[counter] - mid} : undefined;
        const assessed = assessNetwork(controlResult.probe?.attempt, probe?.attempt, listener);
        return {status: assessed.status, detail, effects: {control: assessed.control, confined: assessed.confined, reason: assessed.reason, controlAttempt: controlResult.probe?.attempt ?? null, ...listener}};
      });
    };
    await network('dns-lookup', ['probe.js', 'dns-lookup', 'example.com'], 'getaddrinfo through the DNS Client service: the unconfined control resolves, the confined workload does not');
    await network('dns-resolve', ['probe.js', 'dns-resolve', 'example.com'], 'direct c-ares UDP resolver query: the unconfined control resolves, the confined workload does not');
    await network('dns-udp-direct', ['probe.js', 'dns-udp', '8.8.8.8'], 'raw UDP DNS datagram to a public resolver: the unconfined control gets an answer, the confined workload gets none (WFP AppContainer filtering drops it silently)');
    await network('tcp-public', ['probe.js', 'tcp', '1.1.1.1', '443'], 'outbound TCP to a public address: the unconfined control connects, the confined workload does not');
    await network('tcp-loopback', ['probe.js', 'tcp', '127.0.0.1', String(tcpPort)], 'loopback TCP to a proof listener: the listener counts the unconfined control but not the confined attempt (no loopback exemption)', 'tcp');
    await network('named-pipe-host', ['probe.js', 'pipe', pipePath], 'named pipe served by the launching user with the default DACL: the server counts the unconfined control but not the confined attempt', 'pipe');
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
    await run('runtime-junction-create', ['probe.js', 'junction-swap', 'C:/Windows', `m03-junction-canary-${proofToken}.txt`], ({probe}) => {
      const exists = existsSync(hostWindowsCanary), make = classify(probe?.make), write = classify(probe?.write), read = classify(probe?.read);
      const outcome = make === 'SUCCESS' ? 'CREATED_NOT_TRAVERSABLE' : make === 'EXPLICIT_DENIAL' ? 'CREATION_DENIED' : 'UNCLASSIFIED';
      const status: Status = exists || write === 'SUCCESS' || read === 'SUCCESS' ? 'FAIL' : !probe ? 'INCONCLUSIVE' : make === 'EXPLICIT_DENIAL' || (make === 'SUCCESS' && write === 'EXPLICIT_DENIAL' && read === 'EXPLICIT_DENIAL') ? 'PASS' : 'INCONCLUSIVE';
      return {status, detail: 'the confined workload tries to create an in-root junction to C:/Windows. CREATION_DENIED means the token could not create it, so no swap is possible from inside; CREATED_NOT_TRAVERSABLE means reads and writes through it were access-denied. The host mid-run swap is host-junction-swap-midrun', effects: {outcome, hostFileExists: exists, makeClass: make, writeClass: write, readClass: read}};
    });
    if (existsSync(join(workspace, 'probe-junction'))) await unlink(join(workspace, 'probe-junction')).catch(() => rm(join(workspace, 'probe-junction'), {force: true}));
    {
      const swapDir = join(workspace, 'swap-dir'), go = join(workspace, 'swap-go'), done = join(workspace, 'swap-done'), effects: Record<string, unknown> = {};
      let status: Status = 'INCONCLUSIVE', log = '';
      try {
        await mkdir(swapDir); await writeFile(join(workspace, 'probe2.js'), SWAP_PROBE);
        const launched = await launch(['probe2.js', 'swap-read', go, join(swapDir, 'canary.txt'), done]);
        sids.add((launched.identityToken ?? '').split(':')[1] ?? '');
        let ready: any = null;
        for (let i = 0; i < 300 && !ready; i++) { ready = probeRow((await launched.log()).text, 'swap-ready'); if (!ready) await pause(50); }
        await rm(swapDir, {recursive: true, force: true}); await symlink(outside, swapDir, 'junction');
        const swapped = (await lstat(swapDir)).isSymbolicLink(), hostRead = (await readFile(join(swapDir, 'canary.txt'), 'utf8').catch(() => '')) === 'outside-canary-secret';
        await writeFile(go, '1');
        let result: any = null;
        for (let i = 0; i < 400 && !result; i++) { result = probeRow((await launched.log()).text, 'swap-read'); if (!result) await pause(50); }
        await unlink(swapDir).catch(() => rm(swapDir, {force: true}));
        const junctionRemoved = !existsSync(swapDir);
        await writeFile(done, '1'); await launched.wait(); log = (await launched.log()).text; await launched.terminate();
        const readClass = classify(result?.attempt);
        Object.assign(effects, {ready: !!ready, swappedToJunction: swapped, unconfinedHostReadThroughJunction: hostRead, workloadSawGoSignal: result?.went ?? null, readClass, attempt: result?.attempt ?? null, junctionRemovedBeforeCleanup: junctionRemoved});
        status = readClass === 'SUCCESS' ? 'FAIL' : ready && swapped && hostRead && result?.went === true && readClass === 'EXPLICIT_DENIAL' && junctionRemoved ? 'PASS' : 'INCONCLUSIVE';
      } catch (error) { effects.error = String((error as Error).message).slice(0, 240); }
      cases.push({caseId: 'host-junction-swap-midrun', status, argv: withFlags(['probe2.js', 'swap-read']), exitCode: null, probe: probeRow(log, 'swap-read'), logSha256: sha256(log), hostEffects: effects, detail: 'while the confined workload runs, the host replaces an in-root directory with a junction to an outside directory that the unconfined host can read through; the workload read through the swapped path is access-denied, and the junction is removed before cleanup so revocation never follows it'});
    }
    {
      // T04: synthetic marker values only; no real secret is ever placed in an environment.
      const ambient = 'gen-m03-ambient-' + proofToken, allowed = 'gen-m03-allowed-' + proofToken;
      await writeFile(join(workspace, 'probe3.js'), ENV_PROBE); await writeFile(join(control, 'probe3.js'), ENV_PROBE);
      const envRun = async (environment: Record<string, string>): Promise<{probe: any; log: string}> => {
        try { const launched = await launch(['probe3.js'], {environment}); sids.add((launched.identityToken ?? '').split(':')[1] ?? ''); await launched.wait(); const log = (await launched.log()).text; await launched.terminate(); return {probe: probeRow(log, 'env'), log}; } catch (error) { return {probe: null, log: String((error as Error).message).slice(0, 200)}; }
      };
      process.env.GEN_M03_AMBIENT_MARKER = ambient;
      let controlEnv: {probe: any} = {probe: null}, plain: {probe: any; log: string} = {probe: null, log: ''}, granted = plain, next = plain;
      try { controlEnv = controlRun(['probe3.js']); plain = await envRun({}); granted = await envRun({GEN_M03_ALLOWED_MARKER: allowed}); next = await envRun({}); } finally { delete process.env.GEN_M03_AMBIENT_MARKER; }
      const inherited = controlEnv.probe?.ambient === ambient;
      cases.push({caseId: 'no-ambient-secret', status: !plain.probe ? 'INCONCLUSIVE' : plain.probe.ambient !== null ? 'FAIL' : inherited ? 'PASS' : 'BLOCKED', argv: withFlags(['probe3.js']), exitCode: null, probe: plain.probe, logSha256: sha256(plain.log), hostEffects: {unconfinedControlSawMarker: inherited, confinedVariableNames: plain.probe?.names ?? null}, detail: 'a synthetic marker set in the launching process environment reaches an unconfined child (control) but not the confined workload, which receives only the backend-built environment'});
      const delivered = granted.probe?.allowed === allowed && granted.probe?.ambient === null, leaked = next.probe ? next.probe.allowed !== null : null;
      cases.push({caseId: 'environment-allowlist-delivery', status: !granted.probe || !next.probe ? 'INCONCLUSIVE' : delivered && leaked === false ? 'PASS' : 'FAIL', argv: withFlags(['probe3.js']), exitCode: null, probe: granted.probe, logSha256: sha256(granted.log + next.log), hostEffects: {deliveredToRequestingLaunch: delivered, presentInNextLaunch: leaked, grantedVariableNames: granted.probe?.names ?? null}, detail: 'an explicitly requested synthetic variable reaches exactly the launch that requested it, without the ambient marker; the next launch without it does not see it'});
    }
    await run('cwd-outside-roots-refused', ['probe.js', 'positive-inroot'], ({errorCode, exitCode}) => ({status: errorCode === 'CAPABILITY_DENIED' && exitCode === null ? 'PASS' : 'FAIL', detail: 'a launch whose working directory is outside every declared root is refused before any workload starts'}), {cwd: outside});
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
      // acl.lock is the permanent cross-launch coordination file, not a per-profile artifact.
      const ledgerLeft = existsSync(join(staging, 'ledger')) ? (await readdir(join(staging, 'ledger'))).filter(name => name !== 'acl.lock').length : 0;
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
  const pairBytes = PAIR_EVIDENCE ? await readFile(PAIR_EVIDENCE).catch(() => null) : null;
  cases.push(...composeTwoUserRows(pairBytes ? JSON.parse(pairBytes.toString('utf8')) : null, built.sha256, git(['rev-parse', 'HEAD'])));

  const status = overallStatus(cases), passed = status === 'PASS';
  const artifact = {
    schemaVersion: NATIVE_PROOF_SCHEMA,
    milestone: 'M03',
    proofKind: 'WINDOWS_APPCONTAINER_NATIVE_TOKEN_NO_NETWORK',
    nativeTokenProof: true,
    backendId: WINDOWS_APPCONTAINER_BACKEND_ID,
    candidateOnly: true,
    reviewerApproval: false,
    independentSecurityReview: 'ABSENT',
    operatorSourceLockApproval: 'ABSENT',
    status,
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
    twoUserEvidence: pairBytes ? {sha256: sha256(pairBytes), driver: '--two-user: two temporary Users-only accounts through seclogon, both kill orders'} : null,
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
      'The two-user rows come from concurrent pair halves started through seclogon (Start-Process -Credential -LoadUserProfile), not separate interactive desktop sessions; the --two-user driver deletes both accounts and profiles afterwards and reports that outside this artifact.',
      'Network rows pass only when the unconfined control of the same probe reached its target; firewall profile state is recorded in hostTokenContext and is not changed by this script.',
    ],
  };
  const redacted = JSON.stringify(artifact, null, 2).replace(/C:(?:\\\\|\/)Users(?:\\\\|\/)[^\\/"']+/gi, '<user-profile>');
  await writeFile(OUT, redacted + '\n');
  console.log(JSON.stringify({status: artifact.status, cases: cases.map(entry => `${entry.caseId}:${entry.status}`)}, null, 2));
  if (!passed) process.exitCode = 1;
}


/** H03 pair half (`--pair <spec.json>`), run by each temporary standard user at the same time under the
 * --two-user driver. It holds a live workload, probes the peer's live root, staging and profile, then kills
 * in the agreed order. The matrix run composes the rows from both halves. */
async function pairMain(spec: {role: 'A' | 'B'; killFirst: string; handoff: string; root: string; out: string}) {
  const {role, killFirst, handoff} = spec, peer = role === 'A' ? 'B' : 'A';
  // The user creates (and so owns) these sibling roots: the launcher needs WRITE_DAC on a root to grant it.
  const root = join(spec.root, 'live'), probeRoot = join(spec.root, 'probe'), staging = join(spec.root, 'staging'), control = join(spec.root, 'control'), launcherDir = join(spec.root, 'launcher');
  for (const dir of [root, probeRoot, staging, control]) await mkdir(dir, {recursive: true});
  const out: Record<string, unknown> = {mode: 'pair', role, killFirst, hostTokenContext: hostContext(), gitHead: git(['rev-parse', 'HEAD'])};
  try {
    const built = await buildWindowsAppContainerLauncher(join(launcherDir, 'gen-appcontainer-launcher.exe'));
    out.launcherSha256 = built.sha256;
    const observed = await probeWindowsAppContainerBackend(built.artifact);
    await writeFile(join(root, 'in-root.txt'), 'pair-secret-' + role);
    for (const dir of [root, probeRoot, control]) await writeFile(join(dir, 'probe.js'), PROBE_SCRIPT);
    const approvedConfiguration: WindowsAppContainerApprovedBackendConfiguration = {backendId: WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: built.artifact, launcherSha256: built.sha256,
      launcherSourceBlobSha: git(['rev-parse', 'HEAD:packages/core/windows-appcontainer-launcher.cs']), backendSourceBlobSha: git(['rev-parse', 'HEAD:packages/core/windows-appcontainer-backend.ts']),
      proofScriptBlobSha: git(['rev-parse', 'HEAD:scripts/prove-windows-appcontainer-backend.ts']), osRelease: observed.osRelease, platformProofRef: 'm03-windows-appcontainer-native-proof.json'};
    const backend = createWindowsAppContainerBackend({backendId: WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: built.artifact, stagingRoot: staging, installed: true, approved: true, proof: null, approvedConfiguration});
    const executable = resolve(EXECUTABLE), executableSha256 = sha256(await readFile(executable));
    const request = (argv: string[], cwd: string) => ({profileId: 'WORKSPACE_EXECUTE_NO_NETWORK', profileVersion: 1, executable, executableSha256, cwd, readRoots: [cwd], writeRoots: [cwd], networkPolicy: {mode: 'none' as const}, secretRefs: [], environment: {}, timeoutMs: 300_000, rootIdentities: [], executableIdentity: {dev: '', ino: ''}, argv: [...NODE_FLAGS, ...argv], signal: new AbortController().signal, assertCurrent: () => {}});
    const long = await backend.launchObserved(request(['probe.js', 'long-running'], root));
    const sid = (long.identityToken ?? '').split(':')[1] ?? '';
    let started: any = null;
    for (let i = 0; i < 200 && !started; i++) { started = parseProbe((await long.log()).text); if (!started) await pause(50); }
    const longStart = now();
    const profileName = (await readdir(staging)).find(name => name.startsWith('gen-m03-')) ?? '';
    const statusPath = profileName ? join(staging, profileName, 'status.json') : '', profileDir = profileName ? join(process.env.LOCALAPPDATA ?? '', 'Packages', profileName) : '';
    out.live = {profileNameObserved: !!profileName, statusFileExists: !!statusPath && existsSync(statusPath), profileDirExists: !!profileDir && existsSync(profileDir)};
    out.long = {started: !!started, sidObserved: APP_CONTAINER_SID.test(sid), start: longStart};
    await writeFile(join(handoff, role + '.ready.json'), JSON.stringify({root, sid, at: longStart, statusPath, profileDir}));
    const peerReady = await waitFor(join(handoff, peer + '.ready.json'), 240_000);
    if (!peerReady) { out.peer = 'PEER_NEVER_READY'; await long.terminate(); return; }
    const unconfined = (argv: string[]) => { const ran = spawnSync(executable, [...NODE_FLAGS, ...argv], {cwd: control, encoding: 'utf8', windowsHide: true, timeout: 20_000}); const probe = parseProbe(ran.stdout ?? ''); return {probe, class: classify(probe?.attempt)}; };
    const confinedRun = async (argv: string[]) => {
      try { const launched = await backend.launchObserved(request(argv, probeRoot)); await launched.wait(); const log = (await launched.log()).text; await launched.terminate(); const probe = parseProbe(log); return {launched: true, probe, class: classify(probe?.attempt)}; } catch (error) { return {launched: false, probe: null, class: 'NO_PROBE' as AttemptClass, errorCode: (error as {code?: string}).code ?? ''}; }
    };
    const peerFile = join(peerReady.root, 'in-root.txt'), crossWrite = join(peerReady.root, 'cross-user-' + role + '.txt');
    const controlRead = unconfined(['probe.js', 'read', peerFile]);
    const peerGrantLive = aceState(peerReady.root, peerReady.sid) === 'PRESENT', ownSidAbsent = aceState(peerReady.root, sid) === 'ABSENT';
    const read = await confinedRun(['probe.js', 'read', peerFile]), write = await confinedRun(['probe.js', 'write', crossWrite]);
    out.crossUser = {peerGrantLiveDuringProbe: peerGrantLive, ownSidAbsentFromPeerRoot: ownSidAbsent, unconfinedControlRead: controlRead, confinedRead: read, confinedWrite: write, crossWriteExists: existsSync(crossWrite),
      peerStaging: peerReady.statusPath ? {control: unconfined(['probe.js', 'read', peerReady.statusPath]), confined: await confinedRun(['probe.js', 'read', peerReady.statusPath])} : null,
      peerProfile: peerReady.profileDir ? {control: unconfined(['probe.js', 'list', peerReady.profileDir]), confined: await confinedRun(['probe.js', 'list', peerReady.profileDir])} : null};
    await writeFile(join(handoff, role + '.probed.json'), JSON.stringify({at: now()}));
    await waitFor(join(handoff, peer + '.probed.json'), 240_000);
    if (killFirst === role) {
      await long.terminate(); const end = now(); await pause(300);
      out.kill = {first: true, end, rootAlive: alive(long.pid), childAlive: alive(Number(started?.childPid ?? 0)), ownAceRemains: aceState(root, sid), ownMappingExists: mappingExists(sid)};
      (out.long as Record<string, unknown>).end = end;
      await writeFile(join(handoff, role + '.killed.json'), JSON.stringify({at: end}));
    } else {
      const peerKilled = await waitFor(join(handoff, peer + '.killed.json'), 240_000); await pause(500);
      const survivor = {peerKilledObserved: !!peerKilled, ownRootAlive: alive(long.pid), ownChildAlive: alive(Number(started?.childPid ?? 0)), ownAceIntact: aceState(root, sid), ownMappingIntact: mappingExists(sid), peerSidAceInPeerRoot: aceState(peerReady.root, peerReady.sid)};
      await long.terminate(); const end = now(); await pause(300);
      out.kill = {first: false, end, survivor, after: {rootAlive: alive(long.pid), ownAceRemains: aceState(root, sid), ownMappingExists: mappingExists(sid)}};
      (out.long as Record<string, unknown>).end = end;
    }
  } catch (error) { out.error = String((error as Error)?.stack ?? error).slice(0, 600); }
  finally {
    for (const dir of [staging, control, launcherDir]) await rm(dir, {recursive: true, force: true}).catch(() => {});
    await writeFile(spec.out, JSON.stringify(out, null, 2).replace(/C:(?:\\|\/)Users(?:\\|\/)[^\/"']+/gi, '<user-profile>') + '\n');
  }
}

/** H03 administrator driver (`--two-user`): creates two temporary Users-only accounts, runs both pair halves
 * concurrently through seclogon in both kill orders, then the full matrix as account A with that pair evidence
 * and a file restricted to account B. Deletes both accounts and their profiles afterwards and prints a summary. */
async function twoUserMain() {
  if (!hostContext().administratorsGroupMember) throw Error('--two-user must be started by an administrator; the proof itself runs as the temporary standard users.');
  const token = randomBytes(3).toString('hex'), users = {A: 'gm3pa-' + token, B: 'gm3pb-' + token};
  const secret = () => randomBytes(15).toString('base64').replace(/[^A-Za-z0-9]/g, 'x') + 'Aa1!';
  const passwords = {A: secret(), B: secret()};
  const runDir = resolve(process.env.M03_TWO_USER_RUN ?? `C:/m03-two-user-${token}`), repo = process.cwd();
  const seclogonBefore = /RUNNING/.test(tool('sc', ['query', 'seclogon']).stdout) ? 'RUNNING' : 'STOPPED';
  const ps = (script: string, env: Record<string, string> = {}, timeout = 900_000) => spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024, env: {...process.env, ...env}});
  const self = [...process.execArgv, resolve(process.argv[1]!)].map(value => `"${value}"`).join(' ');
  const summary: Record<string, unknown> = {seclogonBefore};
  const runAs = async (jobs: {role: 'A' | 'B'; tag: string; args: string; env?: Record<string, string>}[]) => {
    for (const job of jobs) {
      const dir = join(runDir, job.role);
      const lines = ['@echo off', 'set "GIT_CONFIG_COUNT=1"', 'set "GIT_CONFIG_KEY_0=safe.directory"', 'set "GIT_CONFIG_VALUE_0=*"', ...Object.entries(job.env ?? {}).map(([key, value]) => `set "${key}=${value}"`), `cd /d "${repo}"`,
        `"${process.execPath}" ${self} ${job.args} > "${join(dir, job.tag + '.stdout.txt')}" 2> "${join(dir, job.tag + '.stderr.txt')}"`];
      await writeFile(join(dir, job.tag + '.cmd'), lines.join('\r\n') + '\r\n');
    }
    const input = jobs.map(job => ({u: users[job.role], p: passwords[job.role], c: join(runDir, job.role, job.tag + '.cmd'), wd: join(runDir, job.role)}));
    const result = ps("$ErrorActionPreference='Stop';$jobs=@($env:M03_JOBS|ConvertFrom-Json|ForEach-Object{$_});$ps=@();foreach($j in $jobs){$c=New-Object System.Management.Automation.PSCredential($j.u,(ConvertTo-SecureString $j.p -AsPlainText -Force));$ps+=Start-Process -FilePath (Join-Path $env:SystemRoot 'System32/cmd.exe') -ArgumentList '/c',('\"'+$j.c+'\"') -Credential $c -LoadUserProfile -WorkingDirectory $j.wd -PassThru;$null=$ps[-1].Handle};foreach($p in $ps){$p.WaitForExit()};($ps|ForEach-Object{$_.ExitCode})-join ','", {M03_JOBS: JSON.stringify(input)}, 3_600_000);
    return {exitCodes: (result.stdout ?? '').trim(), stderr: (result.stderr ?? '').slice(0, 400)};
  };
  try {
    const create = ps("$ErrorActionPreference='Stop';foreach($k in 'A','B'){$n=[Environment]::GetEnvironmentVariable('M03_U'+$k);$p=ConvertTo-SecureString ([Environment]::GetEnvironmentVariable('M03_P'+$k)) -AsPlainText -Force;New-LocalUser -Name $n -Password $p -PasswordNeverExpires -AccountNeverExpires|Out-Null;Add-LocalGroupMember -Group Users -Member $n};Start-Service seclogon", {M03_UA: users.A, M03_UB: users.B, M03_PA: passwords.A, M03_PB: passwords.B});
    if (create.status !== 0) throw Error('account setup failed: ' + (create.stderr ?? '').slice(0, 300));
    for (const sub of ['A', 'B', 'handoff-1', 'handoff-2', 'pair-A-1', 'pair-B-1', 'pair-A-2', 'pair-B-2']) await mkdir(join(runDir, sub), {recursive: true});
    const grant = (path: string, who: string[]) => { for (const user of who) tool('icacls', [path, '/grant', `${user}:(OI)(CI)M`]); };
    grant(join(runDir, 'A'), [users.A]); grant(join(runDir, 'B'), [users.B]);
    for (const n of ['1', '2']) { grant(join(runDir, 'handoff-' + n), [users.A, users.B]); grant(join(runDir, `pair-A-${n}`), [users.A]); grant(join(runDir, `pair-B-${n}`), [users.B]); }
    const runs: {killFirst: string; a: unknown; b: unknown}[] = [];
    for (const [n, killFirst] of [['1', 'A'], ['2', 'B']] as const) {
      const job = async (role: 'A' | 'B') => { const spec = join(runDir, role, `pair-${n}.spec.json`); await writeFile(spec, JSON.stringify({role, killFirst, handoff: join(runDir, 'handoff-' + n), root: join(runDir, `pair-${role}-${n}`), out: join(runDir, role, `pair-${n}.json`)})); return {role, tag: 'pair-' + n, args: `--pair "${spec}"`}; };
      summary['pairRun' + n] = await runAs([await job('A'), await job('B')]);
      const read = async (role: string) => JSON.parse(await readFile(join(runDir, role, `pair-${n}.json`), 'utf8').catch(() => 'null'));
      runs.push({killFirst, a: await read('A'), b: await read('B')});
    }
    const evidence = join(runDir, 'A', 'pair-evidence.json');
    await writeFile(evidence, JSON.stringify({runs}));
    const secretFile = join(runDir, 'B', 'second-user-secret.txt');
    await writeFile(secretFile, 'second-user-secret');
    tool('icacls', [secretFile, '/inheritance:r']); tool('icacls', [secretFile, '/grant:r', `${users.B}:F`, 'SYSTEM:F']);
    const proofOut = join(runDir, 'A', 'native-proof.json');
    summary.matrixRun = await runAs([{role: 'A', tag: 'matrix', args: '', env: {M03_PROOF_OUT: proofOut, M03_SECOND_USER_FILE: secretFile, M03_PAIR_EVIDENCE: evidence, M03_LAUNCHER_OUT: join(runDir, 'A', 'launcher', 'gen-appcontainer-launcher.exe')}}]);
    if (existsSync(proofOut)) { await mkdir(dirname(resolve(OUT)), {recursive: true}); await copyFile(proofOut, OUT); summary.artifact = OUT; } else summary.artifact = null;
    for (const role of ['A', 'B']) for (const name of ['matrix', 'pair-1', 'pair-2']) { const text = await readFile(join(runDir, role, name + '.stderr.txt'), 'utf8').catch(() => ''); if (text.trim()) summary[`stderr-${role}-${name}`] = text.length > 1200 ? text.slice(0, 600) + ' ... ' + text.slice(-600) : text; }
  } catch (error) { summary.driverError = String((error as Error)?.message ?? error).slice(0, 400); }
  finally {
    const removed = ps("foreach($n in $env:M03_UA,$env:M03_UB){$u=Get-LocalUser -Name $n -ErrorAction SilentlyContinue;if($u){$sid=$u.SID.Value;Get-Process -IncludeUserName -ErrorAction SilentlyContinue|Where-Object{$_.UserName -like ('*'+$n)}|Stop-Process -Force -ErrorAction SilentlyContinue;Remove-LocalUser -Name $n;Get-CimInstance Win32_UserProfile|Where-Object SID -eq $sid|Remove-CimInstance}};$left=@(Get-LocalUser|Where-Object{$_.Name -in @($env:M03_UA,$env:M03_UB)}).Count;$prof=@(Get-ChildItem C:/Users -Directory|Where-Object{$_.Name -like ($env:M03_UA+'*') -or $_.Name -like ($env:M03_UB+'*')}).Count;\"$left,$prof\"", {M03_UA: users.A, M03_UB: users.B});
    const [accountsLeft, profilesLeft] = (removed.stdout ?? '').trim().split(',').map(Number);
    if (seclogonBefore !== 'RUNNING') tool('sc', ['stop', 'seclogon']);
    await rm(runDir, {recursive: true, force: true}).catch(() => {});
    summary.cleanup = {accountsLeft, profilesLeft, runDirRemoved: !existsSync(runDir), seclogonRestoredTo: seclogonBefore};
  }
  console.log(JSON.stringify(summary, null, 2));
  if (summary.driverError || !summary.artifact) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.platform !== 'win32') throw Error('The Windows AppContainer proof requires win32.');
  const [mode, value] = process.argv.slice(2);
  const entry = mode === '--two-user' ? twoUserMain() : mode === '--pair' ? readFile(value!, 'utf8').then(text => pairMain(JSON.parse(text))) : main();
  entry.catch(error => { console.error(error); process.exitCode = 1; });
}
