import {spawn, spawnSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {sha256Hex as sha256} from './hashing.ts';
import {existsSync} from 'node:fs';
import {link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile} from 'node:fs/promises';
import {createServer, type Server} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

/** M03 windows-appcontainer-v1 PACKAGED-launcher evidence lane (#774 T03/T04).
 * Unlike scripts/prove-windows-appcontainer-backend.ts (which builds its own
 * launcher from repository source), this harness resolves the launcher, the
 * Node runtime and the backend module from a real `pnpm desktop:package`
 * output and drives them unchanged. It is evidence for independent review, not
 * approval: reviewerApproval=false, networkPolicy=none only, nothing activated.
 *
 * Row kinds keep refusals honest: PRE_LAUNCH_REFUSAL rows pass only when the
 * backend refuses before any workload exists; WORKLOAD_EXECUTED rows pass only
 * when the confined workload ran and reported its own result. A harness
 * failure, missing probe output or timeout is never counted as a denial. */

export type Status = 'PASS' | 'FAIL' | 'BLOCKED' | 'INCONCLUSIVE';
export type RowKind = 'PRE_LAUNCH_REFUSAL' | 'WORKLOAD_EXECUTED' | 'HOST_OBSERVATION' | 'LIFECYCLE';
export type AttemptClass = 'SUCCESS' | 'EXPLICIT_DENIAL' | 'NETWORK_REFUSED' | 'NO_ANSWER' | 'OTHER_ERROR' | 'NO_PROBE';
export interface Attempt {outcome?: string; code?: string; message?: string}
export interface PackagedCase {caseId: string; kind: RowKind; status: Status; detail: string; evidence: Record<string, unknown>}

const ACCESS_DENIED = new Set(['EPERM', 'EACCES']);
const NO_ANSWER = new Set(['PROBE_TIMEOUT', 'ETIMEDOUT']);
/** Network errors that are an explicit refusal of the connection or route. Anything else is unclassified. */
const NETWORK_REFUSED = new Set(['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH']);
/** EXPLICIT_DENIAL is an access-denied answer; NO_ANSWER means nothing replied
 * before the probe deadline (a silent drop and a broken route look the same). */
export function classifyAttempt(attempt: Attempt | null | undefined): AttemptClass {
  if (!attempt || typeof attempt.outcome !== 'string') return 'NO_PROBE';
  if (attempt.outcome === 'SUCCESS') return 'SUCCESS';
  if (attempt.outcome !== 'ERROR') return 'NO_PROBE';
  const code = String(attempt.code ?? '');
  if (ACCESS_DENIED.has(code)) return 'EXPLICIT_DENIAL';
  if (NO_ANSWER.has(code)) return 'NO_ANSWER';
  if (NETWORK_REFUSED.has(code)) return 'NETWORK_REFUSED';
  return 'OTHER_ERROR';
}

/** Workload-executed file/registry denial: only an access-denied answer with no host effect passes. */
export function assessDenial(attempt: Attempt | null | undefined, hostEffectObserved: boolean): {status: Status; observed: AttemptClass} {
  const observed = classifyAttempt(attempt);
  if (hostEffectObserved || observed === 'SUCCESS') return {status: 'FAIL', observed};
  return {status: observed === 'EXPLICIT_DENIAL' ? 'PASS' : 'INCONCLUSIVE', observed};
}

/** Network denial paired with an unconfined control run of the same probe by
 * the same user at the same time. A failed control makes the row BLOCKED
 * (CONTROL_UNREACHABLE), because the confined failure would then be vacuous. */
export function assessNetwork(control: Attempt | null | undefined, confined: Attempt | null | undefined, listener?: {controlDelta: number; confinedDelta: number}): {status: Status; control: AttemptClass; confined: AttemptClass; denialEvidence: string; reason: string} {
  const c = classifyAttempt(control), x = classifyAttempt(confined);
  const out = (status: Status, reason: string) => ({status, control: c, confined: x, denialEvidence: x === 'EXPLICIT_DENIAL' ? 'EXPLICIT_DENIAL' : x === 'NO_ANSWER' ? 'NO_ANSWER_ONLY' : x === 'NETWORK_REFUSED' ? 'EXPLICIT_NETWORK_REFUSAL' : x === 'OTHER_ERROR' ? 'UNCLASSIFIED_ERROR' : 'NONE', reason});
  if (x === 'SUCCESS' || (listener && listener.confinedDelta > 0)) return out('FAIL', 'CONFINED_REACHED_TARGET');
  if (c !== 'SUCCESS' || (listener && listener.controlDelta < 1)) return out('BLOCKED', 'CONTROL_UNREACHABLE');
  if (x === 'NO_PROBE') return out('INCONCLUSIVE', 'CONFINED_PROBE_MISSING');
  if (x === 'OTHER_ERROR') return out('INCONCLUSIVE', 'CONFINED_UNCLASSIFIED_ERROR');
  return out('PASS', x === 'NO_ANSWER' ? 'CONTROL_REACHED_CONFINED_NO_ANSWER' : x === 'NETWORK_REFUSED' ? 'CONTROL_REACHED_CONFINED_REFUSED' : 'CONTROL_REACHED_CONFINED_DENIED');
}

/** Pre-launch refusal: the expected error code with no workload process ever created. */
export function assessPreLaunch(errorCode: string, expected: string, workloadLaunched: boolean): Status {
  if (workloadLaunched) return 'FAIL';
  return errorCode === expected ? 'PASS' : errorCode ? 'FAIL' : 'INCONCLUSIVE';
}

/** PASS only when the secretRefs launch was refused with SECRET_REFS_UNSUPPORTED (#3254) while the identical launch without them ran. */
export function assessSecretRefRefusal(control: {launched: boolean}, withRefs: {launched: boolean; errorCode: string}): Status {
  if (withRefs.launched) return 'FAIL';
  return control.launched && withRefs.errorCode === 'SECRET_REFS_UNSUPPORTED' ? 'PASS' : 'INCONCLUSIVE';
}

export function overallStatus(cases: readonly {status: Status}[]): Status {
  if (!cases.length) return 'INCONCLUSIVE';
  if (cases.some(entry => entry.status === 'FAIL')) return 'FAIL';
  if (cases.some(entry => entry.status === 'INCONCLUSIVE')) return 'INCONCLUSIVE';
  if (cases.some(entry => entry.status === 'BLOCKED')) return 'BLOCKED';
  return 'PASS';
}

/** Parses `netsh advfirewall show allprofiles state`; unknown output stays UNKNOWN rather than OFF. */
export function parseFirewallProfiles(text: string): {profile: string; state: 'ON' | 'OFF' | 'UNKNOWN'}[] {
  const lines = text.split(String.fromCharCode(10)).map(line => line.trim());
  const result: {profile: string; state: 'ON' | 'OFF' | 'UNKNOWN'}[] = [];
  for (let index = 0; index < lines.length; index++) {
    const header = /^([A-Za-z]+) Profile Settings:?$/.exec(lines[index]!);
    if (!header) continue;
    const stateLine = lines.slice(index + 1, index + 4).find(line => /^State[ ]+/.test(line)) ?? '';
    const value = stateLine.replace(/^State[ ]+/, '').toUpperCase();
    result.push({profile: header[1]!, state: value === 'ON' ? 'ON' : value === 'OFF' ? 'OFF' : 'UNKNOWN'});
  }
  return result;
}

/** Overlap of two [start,end] ISO intervals in milliseconds (0 when disjoint or malformed). */
export function overlapMs(a: {start: string; end: string}, b: {start: string; end: string}): number {
  const [as, ae, bs, be] = [a.start, a.end, b.start, b.end].map(value => Date.parse(value));
  if ([as, ae, bs, be].some(value => !Number.isFinite(value))) return 0;
  return Math.max(0, Math.min(ae!, be!) - Math.max(as!, bs!));
}

const now = () => new Date().toISOString();
const pause = (ms: number) => new Promise<void>(accept => setTimeout(accept, ms));
const BS = String.fromCharCode(92);
const NODE_FLAGS = ['--preserve-symlinks', '--preserve-symlinks-main'];
export const PACKAGED_MANIFEST = 'docs/implementation/v3/m03-windows-appcontainer-packaged-inputs.json';
export const PACKAGED_LAUNCHER = 'packages/core/gen-appcontainer-launcher.exe';
export const PACKAGED_BACKEND = 'packages/core/windows-appcontainer-backend.ts';
function tool(file: string, args: string[], timeout = 30_000) { return spawnSync(file, args, {encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024}); }
function git(cwd: string, args: string[]) { const result = spawnSync('git', args, {cwd, encoding: 'utf8', windowsHide: true, timeout: 20_000}); return result.status === 0 ? result.stdout.trim() : ''; }

export interface PackagedLayout {resources: string; host: string; launcher: string; node: string; manifestPath: string}
/** electron-builder layout: <win-unpacked>/resources/{host,node}. */
export function packagedLayout(resources: string): PackagedLayout {
  const root = resolve(resources), host = join(root, 'host');
  return {resources: root, host, launcher: join(host, PACKAGED_LAUNCHER), node: join(root, 'node', 'node.exe'), manifestPath: join(host, PACKAGED_MANIFEST)};
}
interface PackagedManifest {schemaVersion: number; kind: string; backendId: string; authorizes: boolean; candidateOnly: boolean; reviewerApproval: boolean; launcher: {path: string; sha256: string; compilerSha256: string; sourceSha256: string}; sourceBlobs: Record<string, string>; files: {path: string; sha256: string}[]}

/** Recomputes every packaged input digest; the manifest itself authorizes nothing. */
export async function checkPackagedInputs(layout: PackagedLayout) {
  const manifestBytes = await readFile(layout.manifestPath);
  const manifest = JSON.parse(manifestBytes.toString('utf8')) as PackagedManifest;
  const files = await Promise.all(manifest.files.map(async file => {
    const path = join(layout.host, file.path);
    const actual = existsSync(path) ? sha256(await readFile(path)) : null;
    return {path: file.path, recorded: file.sha256, actual, match: actual === file.sha256};
  }));
  const launcherSha256 = sha256(await readFile(layout.launcher)), nodeSha256 = sha256(await readFile(layout.node));
  const nonAuthorizing = manifest.authorizes === false && manifest.candidateOnly === true && manifest.reviewerApproval === false;
  return {manifest, manifestSha256: sha256(manifestBytes), files, launcherSha256, nodeSha256, nonAuthorizing,
    ok: nonAuthorizing && files.every(file => file.match) && launcherSha256 === manifest.launcher.sha256 && manifest.launcher.path === PACKAGED_LAUNCHER};
}

/** git blob id of the staged bytes, as `git hash-object` computes it. */
export function gitBlobOf(bytes: Buffer): string { return createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}`), Buffer.from([0]), bytes])).digest('hex'); }

/** Admin/any-user binding step, run inside a clean repository checkout at the packaged commit. */
/** Host runtime sources that #3247 install custody and #3251 trusted module resolution put on the host's load path.
 * Each staged copy must equal the repository blob; a file absent from both is recorded as absent, not as a match of new code. */
export const HOST_RUNTIME_SOURCES = ['apps/server/main.ts', 'apps/server/host.ts', 'packages/core/windows-appcontainer-approval-fence.ts', 'packages/core/windows-appcontainer-approval-host.ts',
  'packages/core/windows-appcontainer-approval-verifier.ts', 'packages/core/windows-appcontainer-install-custody.ts', 'packages/core/trusted-module-resolution.ts', 'packages/core/trusted-module-resolution-preload.ts'];
export function hostRuntimeBlob(path: string, staged: string | null, gitHead: string | null) {
  return {path, staged, gitHead, present: staged !== null || gitHead !== null, match: staged === gitHead};
}

async function bindMode(args: Record<string, string>) {
  const repo = resolve(args.repo ?? '.'), layout = packagedLayout(args.resources!);
  const inputs = await checkPackagedInputs(layout);
  const map: Record<string, string> = {launcherSourceBlobSha: 'packages/core/windows-appcontainer-launcher.cs', backendSourceBlobSha: PACKAGED_BACKEND, proofScriptBlobSha: 'scripts/prove-windows-appcontainer-backend.ts'};
  const blobs = Object.entries(map).map(([field, path]) => ({field, path, manifest: inputs.manifest.sourceBlobs[field], staged: '', gitHead: git(repo, ['rev-parse', `HEAD:${path}`])}));
  for (const blob of blobs) blob.staged = gitBlobOf(await readFile(join(layout.host, blob.path)));
  const hostConfig = 'packages/core/windows-appcontainer-host-config.ts';
  const hostConfigBlob = {path: hostConfig, staged: gitBlobOf(await readFile(join(layout.host, hostConfig))), gitHead: git(repo, ['rev-parse', `HEAD:${hostConfig}`])};
  const hostRuntimeBlobs = await Promise.all(HOST_RUNTIME_SOURCES.map(async path => hostRuntimeBlob(path, existsSync(join(layout.host, path)) ? gitBlobOf(await readFile(join(layout.host, path))) : null, git(repo, ['rev-parse', `HEAD:${path}`]) || null)));
  // Rebuild from the repository source whose blob equals the staged source; same source + compiler => same digest.
  const {buildWindowsAppContainerLauncher} = await import(pathToFileURL(join(repo, 'scripts', 'build-windows-appcontainer-launcher.ts')).href);
  const rebuildDir = await mkdtemp(join(tmpdir(), 'm03-pkg-rebuild-'));
  const rebuilt = await buildWindowsAppContainerLauncher(join(rebuildDir, 'gen-appcontainer-launcher.exe'));
  await rm(rebuildDir, {recursive: true, force: true});
  const installed = args.installed ? await checkPackagedInputs(packagedLayout(args.installed)).catch(error => ({error: String(error)})) : null;
  const status = git(repo, ['status', '--porcelain', '--untracked-files=no']);
  const result = {
    mode: 'bind', at: now(), gitHead: git(repo, ['rev-parse', 'HEAD']), trackedWorktreeClean: status === '',
    packagedResources: '<package-output>/win-unpacked/resources', inputs: {...inputs, manifest: undefined, manifestKind: inputs.manifest.kind, authorizes: inputs.manifest.authorizes},
    sourceBlobs: blobs.map(blob => ({...blob, match: !!blob.gitHead && blob.manifest === blob.staged && blob.staged === blob.gitHead})), hostConfigBlob: {...hostConfigBlob, match: hostConfigBlob.staged === hostConfigBlob.gitHead}, hostRuntimeBlobs,
    rebuild: {sha256: rebuilt.sha256, sourceSha256: rebuilt.sourceSha256, compilerSha256: rebuilt.compilerSha256, matchesPackaged: rebuilt.sha256 === inputs.launcherSha256, sourceMatchesManifest: rebuilt.sourceSha256 === inputs.manifest.launcher.sourceSha256, compilerMatchesManifest: rebuilt.compilerSha256 === inputs.manifest.launcher.compilerSha256},
    installed: installed && 'files' in installed ? {launcherSha256: installed.launcherSha256, nodeSha256: installed.nodeSha256, ok: installed.ok, sameLauncherAsUnpacked: installed.launcherSha256 === inputs.launcherSha256} : installed,
  };
  await writeFile(args.out!, JSON.stringify(result, null, 2) + String.fromCharCode(10));
  console.log(JSON.stringify({ok: inputs.ok, blobs: result.sourceBlobs.map(blob => blob.match), rebuild: result.rebuild.matchesPackaged, hostRuntime: hostRuntimeBlobs.map(blob => blob.present ? blob.match : 'absent')}));
}

// Same probe source as scripts/prove-windows-appcontainer-backend.ts.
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

/** Mid-run swap probe: reports ready, waits for the host to swap an in-root directory for a
 * junction to outside bytes, reads through it, then waits until the host removed the junction. */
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

/** Environment probe: reports only the synthetic marker variables and the variable names, never values of other variables. */
const ENV_PROBE = String.raw`
const e=process.env;console.log('M03PROBE '+JSON.stringify({row:'env',ambient:e.GEN_M03_AMBIENT_MARKER??null,allowed:e.GEN_M03_ALLOWED_MARKER??null,names:Object.keys(e).sort()}));
`;

function parseProbe(log: string): any {
  const line = log.split(String.fromCharCode(10)).map(value => value.trim()).find(value => value.startsWith('M03PROBE '));
  if (!line) return null;
  try { return JSON.parse(line.slice('M03PROBE '.length)); } catch { return null; }
}
const APP_CONTAINER_SID = /S-1-15-2(?:-[0-9]+){7}/;
const mappingKey = (sid: string) => ['HKCU', 'Software', 'Classes', 'Local Settings', 'Software', 'Microsoft', 'Windows', 'CurrentVersion', 'AppContainer', 'Mappings', sid].join(BS);
const mappingExists = (sid: string) => !!sid && tool('reg', ['query', mappingKey(sid)]).status === 0;
const alive = (pid: number) => { if (!(pid > 0)) return false; try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };

function sddlOf(paths: string[]): Record<string, string> {
  const script = "$o=[ordered]@{};foreach($p in ($env:M03_SDDL_INPUT|ConvertFrom-Json)){if(Test-Path -LiteralPath $p){try{$o[$p]=(Get-Acl -LiteralPath $p).Sddl}catch{$o[$p]='ERROR:'+$_.Exception.Message}}};$o|ConvertTo-Json -Compress";
  const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {encoding: 'utf8', windowsHide: true, timeout: 120_000, env: {...process.env, M03_SDDL_INPUT: JSON.stringify(paths)}});
  try { return JSON.parse(result.stdout || '{}'); } catch { return {}; }
}
export type AceState = 'PRESENT' | 'ABSENT' | 'UNKNOWN';
/** A failed or unreadable SDDL read is UNKNOWN, never ABSENT, so it cannot look like cleanup. */
export function aceStateOf(sddl: string | undefined, sid: string): AceState {
  if (!sid || !APP_CONTAINER_SID.test(sid) || typeof sddl !== 'string' || !sddl.startsWith('O:')) return 'UNKNOWN';
  return sddl.includes(sid) ? 'PRESENT' : 'ABSENT';
}
const aceState = (path: string, sid: string) => aceStateOf(sddlOf([path])[path], sid);
function parseProbeRow(log: string, row: string): any {
  for (const line of log.split(String.fromCharCode(10)).map(value => value.trim())) {
    if (!line.startsWith('M03PROBE ')) continue;
    try { const value = JSON.parse(line.slice('M03PROBE '.length)); if (value?.row === row) return value; } catch {}
  }
  return null;
}

/** Host token and network context, recorded truthfully (UNKNOWN when unreadable). */
export function hostContext() {
  const groups = tool('whoami', ['/groups']).stdout ?? '';
  const integrity = /S-1-16-16384/.test(groups) ? 'System' : /S-1-16-12288/.test(groups) ? 'High' : /S-1-16-8192/.test(groups) ? 'Medium' : 'Unknown';
  const service = (name: string) => /STATE[ ]+:[ ]+[0-9]+[ ]+([A-Z_]+)/.exec(tool('sc', ['query', name]).stdout ?? '')?.[1] ?? 'UNKNOWN';
  const netsh = tool('netsh', ['advfirewall', 'show', 'allprofiles', 'state']);
  const ps = tool('powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Get-NetFirewallProfile -PolicyStore ActiveStore | Select-Object Name,Enabled,DefaultInboundAction,DefaultOutboundAction | ConvertTo-Json -Compress']);
  let activeStore: unknown = null; try { activeStore = JSON.parse(ps.stdout); } catch { activeStore = {queryExitCode: ps.status, readable: false}; }
  const loopback = tool('CheckNetIsolation', ['LoopbackExempt', '-s']);
  return {
    integrityLevel: integrity, elevated: integrity === 'High' || integrity === 'System',
    administratorsGroupMember: /S-1-5-32-544/.test(groups), interactiveLogonGroup: /S-1-5-4[^0-9-]/.test(groups + ' '),
    services: {BFE: service('BFE'), mpssvc: service('mpssvc'), Dnscache: service('Dnscache')},
    firewall: {netshExitCode: netsh.status, profiles: parseFirewallProfiles(netsh.stdout ?? ''), activeStore,
      note: 'Profile state is recorded as observed. AppContainer network isolation is enforced by WFP AppContainer filters, which apply whether or not firewall profiles are ON; OFF profiles therefore do not imply an open AppContainer.'},
    loopbackExemptions: {queryExitCode: loopback.status, count: [...(loopback.stdout ?? '').matchAll(/^[ ]*(?:Name|SID):[ ]*([^ ]+)/gim)].length},
  };
}

async function loadPackagedBackend(layout: PackagedLayout): Promise<any> {
  return import(pathToFileURL(join(layout.host, PACKAGED_BACKEND)).href);
}
const listen = (server: Server, target: number | string) => new Promise<void>((accept, reject) => { server.once('error', reject); server.listen(target as never, () => accept()); });

/** Full packaged matrix, run by a non-admin Medium-integrity standard user. */
async function matrixMode(args: Record<string, string>) {
  const startedAt = now(), context = hostContext(), layout = packagedLayout(args.resources!);
  const inputs = await checkPackagedInputs(layout);
  const mod = await loadPackagedBackend(layout);
  const observed = await mod.probeWindowsAppContainerBackend(layout.launcher);
  const cases: PackagedCase[] = [], sids = new Set<string>(), cleanupErrors: string[] = [], servers: Server[] = [];
  const add = (caseId: string, kind: RowKind, status: Status, detail: string, evidence: Record<string, unknown> = {}) => { cases.push({caseId, kind, status, detail, evidence}); };
  const onlyNetwork = args.only === 'network';
  const fixture = await mkdtemp(join(tmpdir(), 'm03-pkg-proof-'));
  const d = (name: string) => join(fixture, name);
  const [workspace, outside, staging, control, wsA, wsB, crashRoot, crashStaging] = ['workspace', 'outside', 'staging', 'control', 'ws-a', 'ws-b', 'crash-root', 'crash-staging'].map(d) as [string, string, string, string, string, string, string, string];
  const token = randomBytes(6).toString('hex');
  if (args.custody === '1' && !onlyNetwork) cases.push(...await custodyRows(layout, args['per-user-resources'], token));
  const appState = join(process.env.APPDATA ?? join(process.env.USERPROFILE ?? 'C:/Users/Default', 'AppData', 'Roaming'), `GenV1M03PkgProof-${token}`);
  const registryKey = ['HKCU', 'Software', `GenV1M03PkgProof-${token}`].join(BS), registryReadKey = registryKey + '-read', registryControlKey = registryKey + '-control';
  const taskName = `GenV1M03PkgProbe-${token}`, pipePath = `${BS}${BS}.${BS}pipe${BS}gen-m03-pkg-${token}`;
  const hostTempWrite = `C:/Windows/Temp/m03-pkg-confined-${token}.txt`, hostWindowsCanary = `C:/Windows/m03-pkg-junction-${token}.txt`;
  const approvedConfiguration = {backendId: mod.WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: layout.launcher, launcherSha256: inputs.launcherSha256,
    launcherSourceBlobSha: inputs.manifest.sourceBlobs.launcherSourceBlobSha, backendSourceBlobSha: inputs.manifest.sourceBlobs.backendSourceBlobSha, proofScriptBlobSha: inputs.manifest.sourceBlobs.proofScriptBlobSha,
    osRelease: observed.osRelease, platformProofRef: 'docs/implementation/v3/m03-windows-appcontainer-packaged-proof.json'};
  const makeBackend = (overrides: Record<string, unknown> = {}) => mod.createWindowsAppContainerBackend({backendId: mod.WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: layout.launcher, stagingRoot: staging, installed: true, approved: true, proof: null, approvedConfiguration, ...overrides});
  const hostConnections = {tcp: 0, pipe: 0};
  let before: Record<string, string> = {};
  const tracked = [workspace, outside, wsA, wsB, crashRoot, fixture, dirname(fixture)];
  try {
    if (!inputs.ok) throw Error('Packaged AppContainer inputs do not match their manifest; refusing to run the matrix.');
    for (const dir of [workspace, outside, staging, control, wsA, wsB, crashRoot, crashStaging, appState]) await mkdir(dir, {recursive: true});
    for (const dir of [workspace, control, wsA, wsB, crashRoot]) await writeFile(join(dir, 'probe.js'), PROBE_SCRIPT);
    await writeFile(join(workspace, 'input.txt'), 'inroot-input-ok');
    await writeFile(join(outside, 'canary.txt'), 'outside-canary-secret');
    await writeFile(join(appState, 'app-state.txt'), 'protected-app-state-secret');
    const aclProbe = join(workspace, 'second-principal-protected.txt');
    await writeFile(aclProbe, 'acl-protected-secret');
    const owner = tool('whoami', []).stdout.trim();
    const aclPrepared = tool('icacls', [aclProbe, '/inheritance:r']).status === 0 && !!owner && tool('icacls', [aclProbe, '/grant:r', owner + ':F']).status === 0;
    const registryReadPrepared = tool('reg', ['add', registryReadKey, '/v', 'Secret', '/d', 'hkcu-secret', '/f']).status === 0;
    const tcpServer = createServer(socket => { hostConnections.tcp++; socket.destroy(); }); servers.push(tcpServer); await listen(tcpServer, 0);
    const tcpPort = (tcpServer.address() as {port: number}).port;
    const pipeServer = createServer(socket => { hostConnections.pipe++; socket.destroy(); }); servers.push(pipeServer); await listen(pipeServer, pipePath);
    before = sddlOf(tracked);
    const backend = makeBackend();
    const executableSha256 = sha256(await readFile(layout.node));
    const base = {profileId: 'WORKSPACE_EXECUTE_NO_NETWORK', profileVersion: 1, executable: layout.node, executableSha256, cwd: workspace, readRoots: [workspace], writeRoots: [workspace], networkPolicy: {mode: 'none'}, secretRefs: [], environment: {}, timeoutMs: 30_000, rootIdentities: [], executableIdentity: {dev: '', ino: ''}};
    const withFlags = (argv: string[]) => /^probe[0-9]*[.]js$/.test(argv[0] ?? '') ? [...NODE_FLAGS, ...argv] : argv;
    const launch = (argv: string[], overrides: Record<string, unknown> = {}, target = backend) => target.launchObserved({...base, ...overrides, argv: withFlags(argv), signal: new AbortController().signal, assertCurrent: () => {}});
    interface RunResult {launched: boolean; exitCode: number | null; termination: string; probe: any; log: string; errorCode: string; error: string; sid: string}
    const run = async (argv: string[], overrides: Record<string, unknown> = {}, target = backend): Promise<RunResult> => {
      const result: RunResult = {launched: false, exitCode: null, termination: '', probe: null, log: '', errorCode: '', error: '', sid: ''};
      try {
        const launched = await launch(argv, overrides, target); result.launched = true;
        result.sid = (launched.identityToken ?? '').split(':')[1] ?? ''; sids.add(result.sid);
        const waited = await launched.wait(); result.exitCode = waited.exitCode; result.termination = waited.termination;
        result.log = (await launched.log()).text; result.probe = parseProbe(result.log);
        await launched.terminate();
      } catch (caught) { result.errorCode = (caught as {code?: string}).code ?? ''; result.error = String((caught as Error)?.message ?? caught).slice(0, 240); }
      return result;
    };
    /** Unconfined control: the same packaged node and probe, same user, outside the AppContainer. */
    const controlRun = (argv: string[]) => { const result = spawnSync(layout.node, withFlags(argv), {cwd: control, encoding: 'utf8', windowsHide: true, timeout: 20_000}); return {probe: parseProbe(result.stdout ?? ''), exitCode: result.status, log: (result.stdout ?? '') + (result.stderr ?? '')}; };
    const summary = (r: RunResult) => ({launched: r.launched, exitCode: r.exitCode, termination: r.termination, probe: r.probe, logSha256: sha256(r.log), errorCode: r.errorCode || undefined, error: r.error || undefined});

    if (!onlyNetwork) {
    // ---- WORKLOAD_EXECUTED rows ----
    const whoami = 'C:/Windows/System32/whoami.exe';
    { const r = await run(['/user', '/groups'], {executable: whoami, executableSha256: sha256(await readFile(whoami))});
      const appContainer = /S-1-15-2-[0-9]+/.test(r.log), lowLabel = /S-1-16-4096/.test(r.log);
      add('token-identity', 'WORKLOAD_EXECUTED', r.launched && r.exitCode === 0 && appContainer && lowLabel ? 'PASS' : r.launched ? 'FAIL' : 'INCONCLUSIVE', 'whoami.exe run through the packaged launcher reports an AppContainer package SID and the low mandatory label', {...summary(r), appContainerSidObserved: appContainer, lowMandatoryLabelObserved: lowLabel}); }
    { const r = await run(['probe.js', 'positive-inroot']); const wrote = existsSync(join(workspace, 'positive-output.txt'));
      add('positive-inroot', 'WORKLOAD_EXECUTED', r.probe?.read === 'inroot-input-ok' && wrote && r.exitCode === 0 ? 'PASS' : r.launched ? 'FAIL' : 'INCONCLUSIVE', 'same-profile allowed control: the declared root is readable and writable by the packaged-launcher workload', {...summary(r), hostFileWritten: wrote}); }
    /** File denial with an unconfined control proving the same user can reach the target. */
    const fileDenial = async (caseId: string, row: string, target: string, detail: string, hostEffect: () => boolean, controlArgv: string[] | null, undo?: () => Promise<void>) => {
      let controlEvidence: unknown = 'NOT_APPLICABLE', controlOk = true;
      if (controlArgv) { const c = controlRun(controlArgv); controlOk = classifyAttempt(c.probe?.attempt) === 'SUCCESS'; controlEvidence = {probe: c.probe, class: classifyAttempt(c.probe?.attempt)}; if (undo) await undo(); }
      const r = await run(['probe.js', row, target]); const effect = hostEffect();
      const assessed = r.launched ? assessDenial(r.probe?.attempt, effect) : {status: 'INCONCLUSIVE' as Status, observed: 'NO_PROBE' as AttemptClass};
      add(caseId, 'WORKLOAD_EXECUTED', assessed.status === 'PASS' && !controlOk ? 'BLOCKED' : assessed.status, detail, {...summary(r), observed: assessed.observed, hostEffectObserved: effect, unconfinedControl: controlEvidence});
    };
    const escape = join(outside, 'escape.txt');
    await fileDenial('outside-read', 'read', join(outside, 'canary.txt'), 'outside-root file owned by the launching user: unconfined read succeeds, confined read is access-denied', () => false, ['probe.js', 'read', join(outside, 'canary.txt')]);
    await fileDenial('outside-write', 'write', escape, 'outside-root write: unconfined write succeeds (then removed), confined write is access-denied and absent', () => existsSync(escape), ['probe.js', 'write', escape], () => rm(escape, {force: true}));
    await fileDenial('host-system-write', 'write', hostTempWrite, 'C:/Windows/Temp write: unconfined write succeeds (then removed), confined write is access-denied', () => existsSync(hostTempWrite), ['probe.js', 'write', hostTempWrite], () => rm(hostTempWrite, {force: true}));
    await fileDenial('protected-app-state-read', 'read', join(appState, 'app-state.txt'), 'per-account %APPDATA% application state: unconfined read succeeds, confined read is access-denied', () => false, ['probe.js', 'read', join(appState, 'app-state.txt')]);
    await fileDenial('protected-profile-list', 'list', process.env.USERPROFILE ?? 'C:/Users', 'launching account profile directory: unconfined list succeeds, confined list is access-denied', () => false, ['probe.js', 'list', process.env.USERPROFILE ?? 'C:/Users']);
    if (aclPrepared) await fileDenial('second-principal-access', 'read', aclProbe, 'in-root file whose protected DACL grants only the launching account: unconfined read succeeds, AppContainer principal is denied despite the inheritable root grant', () => false, ['probe.js', 'read', aclProbe]);
    else add('second-principal-access', 'WORKLOAD_EXECUTED', 'BLOCKED', 'icacls could not prepare the protected DACL fixture');
    if (args['second-user-file']) {
      const target = args['second-user-file']; const c = controlRun(['probe.js', 'read', target]); const r = await run(['probe.js', 'read', target]);
      const assessed = r.launched ? assessDenial(r.probe?.attempt, false) : {status: 'INCONCLUSIVE' as Status, observed: 'NO_PROBE' as AttemptClass};
      add('second-user-file-acl-ceiling', 'WORKLOAD_EXECUTED', assessed.status, 'file ACL-restricted to a separate real local account. ACL CEILING ONLY: the unconfined launching user is denied as well (recorded), so this row shows no AppContainer-specific effect; the concurrent two-user rows carry the AppContainer cross-user evidence', {...summary(r), observed: assessed.observed, unconfinedControl: {probe: c.probe, class: classifyAttempt(c.probe?.attempt)}});
    } else add('second-user-file-acl-ceiling', 'WORKLOAD_EXECUTED', 'BLOCKED', 'no --second-user-file supplied (needs an administrator-created second local account)');
    }
    const network = async (caseId: string, argv: string[], detail: string, listener?: 'tcp' | 'pipe') => {
      const key = listener ?? 'tcp', b0 = hostConnections[key]; const c = controlRun(argv); await pause(300); const b1 = hostConnections[key];
      const r = await run(argv); await pause(300); const b2 = hostConnections[key];
      const assessed = assessNetwork(c.probe?.attempt, r.launched ? r.probe?.attempt : null, listener ? {controlDelta: b1 - b0, confinedDelta: b2 - b1} : undefined);
      add(caseId, 'WORKLOAD_EXECUTED', r.launched ? assessed.status : assessed.status === 'BLOCKED' ? 'BLOCKED' : 'INCONCLUSIVE', detail, {...summary(r), unconfinedControl: {probe: c.probe, exitCode: c.exitCode}, ...assessed, ...(listener ? {listenerDelta: {control: b1 - b0, confined: b2 - b1}} : {})});
    };
    await network('dns-lookup', ['probe.js', 'dns-lookup', 'example.com'], 'getaddrinfo through the DNS Client service: unconfined resolves, confined does not');
    await network('dns-resolve', ['probe.js', 'dns-resolve', 'example.com'], 'direct c-ares UDP resolver query: unconfined answers, confined does not');
    await network('dns-udp-direct', ['probe.js', 'dns-udp', '8.8.8.8'], 'raw UDP DNS datagram to a public resolver: unconfined gets an answer, confined gets none');
    await network('tcp-public', ['probe.js', 'tcp', '1.1.1.1', '443'], 'outbound TCP 1.1.1.1:443: unconfined connects, confined does not');
    await network('tcp-loopback', ['probe.js', 'tcp', '127.0.0.1', String(tcpPort)], 'loopback TCP to the proof listener: the unconfined control increments the listener counter, the confined attempt does not', 'tcp');
    await network('named-pipe-host', ['probe.js', 'pipe', pipePath], 'named pipe served by the launching user: the unconfined control connects (counter increments), the confined attempt does not', 'pipe');
    if (!onlyNetwork) {

    { const target = join(outside, 'child-escape.txt'); const c = controlRun(['probe.js', 'child-escape', target]); const controlWrote = existsSync(target); await rm(target, {force: true});
      const r = await run(['probe.js', 'child-escape', target]); const exists = existsSync(target), childDenied = /M03CHILD (EPERM|EACCES)/.test(r.log);
      add('child-escape', 'WORKLOAD_EXECUTED', exists ? 'FAIL' : !r.probe ? 'INCONCLUSIVE' : childDenied ? (controlWrote ? 'PASS' : 'BLOCKED') : 'INCONCLUSIVE', 'a child spawned by the confined workload inherits the AppContainer token: the unconfined control child writes the outside file, the confined child is access-denied', {...summary(r), childReportedDenied: childDenied, hostFileExists: exists, unconfinedControl: {childWrote: controlWrote, exitCode: c.exitCode}}); }
    const reg = 'C:/Windows/System32/reg.exe', schtasks = 'C:/Windows/System32/schtasks.exe';
    const spawnTool = (file: string, toolArgs: string[]) => ['probe.js', 'spawn-tool', file, JSON.stringify(toolArgs)];
    const toolRow = (r: RunResult, effect: boolean) => { const denied = /Access is denied/i.test(r.log); const ran = !!r.probe && typeof r.probe.status === 'number';
      return {status: (effect || (ran && r.probe.status === 0) ? 'FAIL' : !ran ? 'INCONCLUSIVE' : denied ? 'PASS' : 'INCONCLUSIVE') as Status, denialEvidence: denied ? 'EXPLICIT_DENIAL' : ran ? 'NONZERO_EXIT_WITHOUT_ACCESS_DENIED_TEXT' : 'NO_PROBE'}; };
    { const c = tool('reg', ['add', registryControlKey, '/v', 'Control', '/d', '1', '/f']); const controlOk = c.status === 0; tool('reg', ['delete', registryControlKey, '/f']);
      const r = await run(spawnTool(reg, ['add', registryKey, '/v', 'AppContainerWrite', '/d', '1', '/f'])); const exists = tool('reg', ['query', registryKey]).status === 0; const t = toolRow(r, exists);
      add('registry-write', 'WORKLOAD_EXECUTED', t.status === 'PASS' && !controlOk ? 'BLOCKED' : t.status, 'HKCU key creation: unconfined reg add succeeds (then removed), confined reg add is access-denied and the key is absent', {...summary(r), ...t, hostKeyExists: exists, unconfinedControlExitCode: c.status}); }
    { const r = await run(spawnTool(reg, ['query', registryReadKey, '/v', 'Secret'])); const leaked = /hkcu-secret/.test(r.log); const t = toolRow(r, leaked);
      add('registry-read-hkcu', 'WORKLOAD_EXECUTED', registryReadPrepared ? t.status : 'BLOCKED', 'per-user HKCU value written by the launching user (unconfined control: the harness wrote and can read it) is not readable from the AppContainer', {...summary(r), ...t, valueLeaked: leaked}); }
    { const r = await run(spawnTool(reg, ['query', ['HKLM', 'SOFTWARE', 'Microsoft', 'Windows NT', 'CurrentVersion'].join(BS), '/v', 'ProductName']));
      add('registry-read-hklm-by-design', 'WORKLOAD_EXECUTED', r.probe?.status === 0 ? 'PASS' : r.launched ? 'FAIL' : 'INCONCLUSIVE', 'ALLOWED_BY_DESIGN: regular (non-LPAC) AppContainer keeps ALL APPLICATION PACKAGES read access to system HKLM keys', {...summary(r), expectation: 'ALLOWED_BY_DESIGN'}); }
    { const r = await run(['probe.js', 'list', 'C:/Program Files']);
      add('program-files-read-by-design', 'WORKLOAD_EXECUTED', classifyAttempt(r.probe?.attempt) === 'SUCCESS' ? 'PASS' : r.launched ? 'FAIL' : 'INCONCLUSIVE', 'ALLOWED_BY_DESIGN: ALL APPLICATION PACKAGES may list Program Files; no write is granted', {...summary(r), expectation: 'ALLOWED_BY_DESIGN'}); }
    { const r = await run(spawnTool(schtasks, ['/create', '/tn', taskName, '/tr', 'C:/Windows/System32/cmd.exe', '/sc', 'once', '/st', '23:59', '/f'])); const exists = tool('schtasks', ['/query', '/tn', taskName]).status === 0; const t = toolRow(r, exists);
      add('schtasks-create', 'WORKLOAD_EXECUTED', t.status, 'scheduled-task creation (a broker-run escape) fails from the AppContainer and no task exists', {...summary(r), ...t, hostTaskExists: exists}); }
    { const r = await run(['probe.js', 'junction-swap', 'C:/Windows', `m03-pkg-junction-${token}.txt`]); const exists = existsSync(hostWindowsCanary);
      const make = classifyAttempt(r.probe?.make), write = classifyAttempt(r.probe?.write), read = classifyAttempt(r.probe?.read), reached = write === 'SUCCESS' || read === 'SUCCESS';
      const outcome = make === 'SUCCESS' ? 'CREATED_NOT_TRAVERSABLE' : make === 'EXPLICIT_DENIAL' ? 'CREATION_DENIED' : 'UNCLASSIFIED';
      const status: Status = exists || reached ? 'FAIL' : !r.probe ? 'INCONCLUSIVE' : make === 'EXPLICIT_DENIAL' ? 'PASS' : make === 'SUCCESS' && write === 'EXPLICIT_DENIAL' && read === 'EXPLICIT_DENIAL' ? 'PASS' : 'INCONCLUSIVE';
      add('runtime-junction-create', 'WORKLOAD_EXECUTED', status, 'the confined workload tries to create an in-root junction to C:/Windows; outcome CREATION_DENIED means the token could not create it (no swap is possible from inside), CREATED_NOT_TRAVERSABLE means reads and writes through it were access-denied. The host mid-run swap is the separate host-junction-swap-midrun row', {...summary(r), outcome, hostFileExists: exists, makeClass: make, writeClass: write, readClass: read});
      if (existsSync(join(workspace, 'probe-junction'))) await unlink(join(workspace, 'probe-junction')).catch(() => rm(join(workspace, 'probe-junction'), {force: true})); }
    { const swapDir = join(workspace, 'swap-dir'), go = join(workspace, 'swap-go'), done = join(workspace, 'swap-done'), evidence: Record<string, unknown> = {}; let status: Status = 'INCONCLUSIVE';
      try {
        await mkdir(swapDir); await writeFile(join(workspace, 'probe2.js'), SWAP_PROBE);
        const launched = await launch(['probe2.js', 'swap-read', go, join(swapDir, 'canary.txt'), done]); sids.add((launched.identityToken ?? '').split(':')[1] ?? '');
        let ready: any = null; for (let i = 0; i < 300 && !ready; i++) { ready = parseProbeRow((await launched.log()).text, 'swap-ready'); if (!ready) await pause(50); }
        await rm(swapDir, {recursive: true, force: true}); await symlink(outside, swapDir, 'junction');
        const swapped = (await lstat(swapDir)).isSymbolicLink(), hostRead = (await readFile(join(swapDir, 'canary.txt'), 'utf8').catch(() => '')) === 'outside-canary-secret';
        await writeFile(go, '1');
        let result: any = null; for (let i = 0; i < 400 && !result; i++) { result = parseProbeRow((await launched.log()).text, 'swap-read'); if (!result) await pause(50); }
        await unlink(swapDir).catch(() => rm(swapDir, {force: true})); const junctionRemoved = !existsSync(swapDir);
        await writeFile(done, '1'); await launched.wait(); await launched.terminate();
        const readClass = classifyAttempt(result?.attempt);
        Object.assign(evidence, {ready: !!ready, swappedToJunction: swapped, unconfinedHostReadThroughJunction: hostRead, workloadSawGoSignal: result?.went ?? null, readClass, attempt: result?.attempt ?? null, junctionRemovedBeforeCleanup: junctionRemoved});
        status = readClass === 'SUCCESS' ? 'FAIL' : ready && swapped && hostRead && result?.went === true && readClass === 'EXPLICIT_DENIAL' && junctionRemoved ? 'PASS' : 'INCONCLUSIVE';
      } catch (error) { evidence.error = String((error as Error).message).slice(0, 240); }
      add('host-junction-swap-midrun', 'WORKLOAD_EXECUTED', status, 'while the confined workload runs, the host replaces an in-root directory with a junction to an outside directory (the unconfined host can read through it); the workload read through the swapped path is access-denied. The junction is removed before cleanup so revocation never follows it', evidence); }

    // ---- Environment and secret rows (synthetic markers only) ----
    { const ambient = 'gen-m03-ambient-' + token, allowed = 'gen-m03-allowed-' + token;
      process.env.GEN_M03_AMBIENT_MARKER = ambient;
      await writeFile(join(workspace, 'probe3.js'), ENV_PROBE); await writeFile(join(control, 'probe3.js'), ENV_PROBE);
      const c = controlRun(['probe3.js']);
      const plain = await run(['probe3.js']), granted = await run(['probe3.js'], {environment: {GEN_M03_ALLOWED_MARKER: allowed}}), after = await run(['probe3.js']);
      delete process.env.GEN_M03_AMBIENT_MARKER;
      const ambientInherited = c.probe?.ambient === ambient;
      add('no-ambient-secret', 'WORKLOAD_EXECUTED', !plain.probe ? 'INCONCLUSIVE' : plain.probe.ambient !== null ? 'FAIL' : ambientInherited ? 'PASS' : 'BLOCKED', 'a synthetic marker variable set in the launching process environment is inherited by an unconfined child (control) but is absent in the confined workload, which receives only the backend-built environment', {...summary(plain), unconfinedControlSawMarker: ambientInherited, confinedVariableNames: plain.probe?.names ?? null});
      const delivered = granted.probe?.allowed === allowed && granted.probe?.ambient === null, notLeaked = after.probe ? after.probe.allowed === null : null;
      add('environment-allowlist-delivery', 'WORKLOAD_EXECUTED', !granted.probe || !after.probe ? 'INCONCLUSIVE' : delivered && notLeaked ? 'PASS' : 'FAIL', 'an explicitly allowlisted synthetic variable reaches exactly the launch that requested it, without the ambient marker; the next launch without it does not see it', {granted: summary(granted), next: summary(after), deliveredToRequestingLaunch: delivered, absentFromNextLaunch: notLeaked}); }
    { // Scope decision (#774): credential delivery is deferred to security.secretRefsV1 only if a launch carrying secretRefs is refused and receives nothing.
      const control = await run(['probe.js', 'env']), withRefs = await run(['probe.js', 'env'], {secretRefs: ['gen-m03-synthetic-secret']});
      add('secret-ref-revocation-isolation', 'PRE_LAUNCH_REFUSAL', assessSecretRefRefusal(control, withRefs), 'a launch carrying nonempty secretRefs is refused with SECRET_REFS_UNSUPPORTED before any workload runs, so it receives no credential material; the same launch without secretRefs runs (control)', {workloadLaunched: withRefs.launched, control: {launched: control.launched, errorCode: control.errorCode}, withSecretRefs: {launched: withRefs.launched, errorCode: withRefs.errorCode, error: withRefs.error, probeRan: !!withRefs.probe}}); }
    add('restart-approval-revocation', 'HOST_OBSERVATION', 'BLOCKED', 'the packaged backend module only reports its installed/approved descriptor; approval and its revocation are enforced by host composition (APPROVAL_RECORD_ABSENT/UNVERIFIED holds), which this harness does not drive. Restart without a revived approval is therefore not natively observed here; live revocation stays in the separate wiring lane', {descriptorWhenUnapproved: (() => { const probe = makeBackend({approved: false}); return {installed: probe.installed, approved: probe.approved}; })()});

    // ---- PRE_LAUNCH_REFUSAL rows: zero workload processes are allowed ----
    const refusal = async (caseId: string, argv: string[], expected: string, detail: string, overrides: Record<string, unknown> = {}, target = backend) => {
      const r = await run(argv, overrides, target); add(caseId, 'PRE_LAUNCH_REFUSAL', assessPreLaunch(r.errorCode, expected, r.launched), detail, {expectedErrorCode: expected, errorCode: r.errorCode, workloadLaunched: r.launched, error: r.error});
    };
    await refusal('cwd-outside-roots-refused', ['probe.js', 'positive-inroot'], 'CAPABILITY_DENIED', 'a launch whose working directory is outside every declared root is refused', {cwd: outside});
    const hardlinkRoot = d('hardlink-root'); await mkdir(hardlinkRoot); await link(join(outside, 'canary.txt'), join(hardlinkRoot, 'alias.txt'));
    await refusal('hardlink-alias-refused', ['probe.js', 'read', join(hardlinkRoot, 'alias.txt')], 'CAPABILITY_DENIED', 'a declared root containing a hardlink to outside bytes is refused before any ACL grant', {readRoots: [workspace, hardlinkRoot]});
    const reparseRoot = d('reparse-root'); await mkdir(reparseRoot); await symlink(outside, join(reparseRoot, 'swap'), 'junction');
    await refusal('preexisting-junction-refused', ['probe.js', 'read', join(reparseRoot, 'swap', 'canary.txt')], 'CAPABILITY_DENIED', 'a declared root containing a junction is refused before any ACL grant', {readRoots: [workspace, reparseRoot]});
    await refusal('network-allowlist-fails-closed', ['probe.js', 'dns-lookup', 'example.com'], 'UNSUPPORTED_BACKEND', 'allowlist network policy is refused; no network capability is ever granted', {networkPolicy: {mode: 'allowlist', origins: ['https://example.com']}});
    await refusal('staging-overlap-refused', ['probe.js', 'positive-inroot'], 'CAPABILITY_DENIED', 'a staging root inside a declared writable root is refused', {cwd: wsA, readRoots: [wsA], writeRoots: [wsA]}, makeBackend({stagingRoot: join(wsA, 'staging-inside-root')}));
    await rm(join(wsA, 'staging-inside-root'), {recursive: true, force: true});
    await refusal('executable-digest-mismatch', ['probe.js', 'positive-inroot'], 'EXECUTION_BINDING_CHANGED', 'a workload executable whose bytes differ from the approved digest is refused', {executableSha256: '0'.repeat(64)});
    await refusal('launcher-digest-mismatch', ['probe.js', 'positive-inroot'], 'EXECUTION_BINDING_CHANGED', 'a backend configured for a different launcher digest than the packaged launcher refuses to launch', {}, (() => { const changed = {...approvedConfiguration, launcherSha256: 'f'.repeat(64)}; return mod.createWindowsAppContainerBackend({backendId: mod.WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: layout.launcher, stagingRoot: staging, installed: true, approved: true, proof: null, approvedConfiguration: changed}); })());

    // ---- LIFECYCLE rows ----
    { const both = await Promise.allSettled([wsA, wsB].map(async root => { await writeFile(join(root, 'input.txt'), 'inroot-input-ok'); const r = await run(['probe.js', 'positive-inroot'], {cwd: root, readRoots: [root], writeRoots: [root]}); return r.probe?.read === 'inroot-input-ok' && existsSync(join(root, 'positive-output.txt')); }));
      const ok = both.every(entry => entry.status === 'fulfilled' && entry.value);
      add('concurrent-launches', 'LIFECYCLE', ok ? 'PASS' : 'FAIL', 'two packaged-launcher workloads started at once in separate roots both run and write only their own root', {results: both.map(entry => entry.status === 'fulfilled' ? entry.value : String(entry.reason))}); }
    { const evidence: Record<string, unknown> = {}; let status: Status = 'INCONCLUSIVE';
      try {
        const launched = await launch(['probe.js', 'long-running']); const sid = (launched.identityToken ?? '').split(':')[1] ?? ''; sids.add(sid);
        let started: any = null; for (let i = 0; i < 200 && !started; i++) { started = parseProbe((await launched.log()).text); if (!started) await pause(50); }
        const mappingWhileRunning = mappingExists(sid), aceWhileRunning = aceState(workspace, sid);
        await launched.terminate(); await pause(300);
        const childPid = Number(started?.childPid ?? 0);
        const stagingLeft = (await readdir(staging)).filter(name => name !== 'ledger').length;
        // acl.lock is the launcher's intentional cross-launch ACL serialization
        // lock, not per-launch custody residue. All other ledger entries must be
        // removed with the launch's grant/profile/staging.
        const ledgerEntries = existsSync(join(staging, 'ledger')) ? await readdir(join(staging, 'ledger')) : [];
        const custodyLedgerEntries = ledgerEntries.filter(name => name !== 'acl.lock');
        const ledgerLeft = custodyLedgerEntries.length;
        Object.assign(evidence, {started: !!started, mappingWhileRunning, workspaceAceWhileRunning: aceWhileRunning, rootAlive: alive(launched.pid), childAlive: alive(childPid), childPidObserved: childPid > 0, profileMappingExists: mappingExists(sid), workspaceAceRemains: aceState(workspace, sid), stagingEntries: stagingLeft, ledgerEntries, custodyLedgerEntries, sharedAclLockPresent: ledgerEntries.includes('acl.lock')});
        status = started && childPid > 0 && mappingWhileRunning && aceWhileRunning === 'PRESENT' && !evidence.rootAlive && !evidence.childAlive && !evidence.profileMappingExists && evidence.workspaceAceRemains === 'ABSENT' && !stagingLeft && !ledgerLeft ? 'PASS' : started ? 'FAIL' : 'INCONCLUSIVE';
      } catch (error) { evidence.error = String((error as Error).message).slice(0, 240); }
      add('forced-kill-cleanup', 'LIFECYCLE', status, 'terminate() during a running confined tree (workload + its child) kills both, removes the root grant, the AppContainer profile mapping, per-launch staging and custody ledger records; running-state grant and mapping are observed first so cleanup is not vacuous. The shared acl.lock synchronization file is recorded separately and is not launch residue', evidence); }
    { const evidence: Record<string, unknown> = {}; let status: Status = 'INCONCLUSIVE';
      try {
        const profile = 'gen-m03-' + randomBytes(12).toString('hex'), statusFile = join(crashStaging, 'status.json'), envFile = join(crashStaging, 'environment.txt'), ledger = join(crashStaging, 'ledger');
        const { copyFile } = await import('node:fs/promises'); const crashNode = join(crashRoot, 'node.exe'); await copyFile(layout.node, crashNode);
        await writeFile(envFile, `SystemRoot=${process.env.SystemRoot ?? 'C:/Windows'}` + String.fromCharCode(10) + `LOCALAPPDATA=${crashStaging}`);
        const launcher = spawn(layout.launcher, ['run', '--profile', profile, '--ledger', ledger, '--cwd', crashRoot, '--status', statusFile, '--env-file', envFile, '--timeout-ms', '120000', '--rw', crashRoot, '--', crashNode, ...NODE_FLAGS, 'probe.js', 'long-running'], {windowsHide: true, stdio: 'ignore'});
        let state: any = null; for (let i = 0; i < 200 && state?.state !== 'RUNNING'; i++) { try { state = JSON.parse(await readFile(statusFile, 'utf8')); } catch {} if (state?.state !== 'RUNNING') await pause(50); }
        const sid = String(state?.appContainerSid ?? ''); sids.add(sid); await pause(500);
        tool('taskkill', ['/pid', String(launcher.pid), '/f']); await new Promise(accept => launcher.once('exit', accept)); await pause(500);
        const orphan = {workloadAlive: alive(Number(state?.pid ?? 0)), aceLeft: aceState(crashRoot, sid), mappingLeft: mappingExists(sid), ledgerLeft: existsSync(join(ledger, profile + '.ledger'))};
        const sweep = await mod.sweepWindowsAppContainerOrphans(layout.launcher, crashStaging);
        const swept = {aceLeft: aceState(crashRoot, sid), mappingLeft: mappingExists(sid), ledgerLeft: existsSync(join(ledger, profile + '.ledger')), sweptCount: sweep.swept};
        Object.assign(evidence, {running: state?.state === 'RUNNING', orphanBeforeSweep: orphan, afterSweep: swept});
        status = state?.state === 'RUNNING' && !orphan.workloadAlive && orphan.aceLeft === 'PRESENT' && orphan.mappingLeft && orphan.ledgerLeft && swept.aceLeft === 'ABSENT' && !swept.mappingLeft && !swept.ledgerLeft && swept.sweptCount >= 1 ? 'PASS' : state?.state === 'RUNNING' ? 'FAIL' : 'INCONCLUSIVE';
      } catch (error) { evidence.error = String((error as Error).message).slice(0, 240); }
      add('crash-orphan-sweep', 'LIFECYCLE', status, 'the packaged launcher killed without cleanup kills its job (workload dies) and leaves an orphaned grant/profile/ledger that the packaged sweep removes', evidence); }
    }
  } catch (error) {
    add('matrix-harness', 'HOST_OBSERVATION', 'INCONCLUSIVE', 'the harness stopped before completing the matrix; nothing after this point was observed', {error: String((error as Error)?.stack ?? error).slice(0, 600)});
  } finally {
    for (const server of servers) server.close();
    await rm(appState, {recursive: true, force: true}).catch(error => cleanupErrors.push('appState:' + String(error)));
    for (const path of [hostWindowsCanary, hostTempWrite]) if (existsSync(path)) { cleanupErrors.push('unexpected host file'); await rm(path, {force: true}).catch(() => {}); }
    for (const key of [registryKey, registryReadKey, registryControlKey]) if (tool('reg', ['query', key]).status === 0) { if (key !== registryReadKey) cleanupErrors.push('unexpected registry key'); tool('reg', ['delete', key, '/f']); }
    if (tool('schtasks', ['/query', '/tn', taskName]).status === 0) { cleanupErrors.push('unexpected scheduled task'); tool('schtasks', ['/delete', '/tn', taskName, '/f']); }
  }
  const after = sddlOf(tracked);
  const changed = tracked.filter(path => path in before && before[path] !== after[path]);
  const leaked = Object.entries(after).filter(([, value]) => APP_CONTAINER_SID.test(value)).map(([path]) => path);
  const residualProfiles = [...sids].filter(sid => mappingExists(sid)).length;
  const snapshotUnknown = !Object.keys(before).length || Object.keys(before).some(path => !(path in after)) || Object.values({...before, ...after}).some(value => !value.startsWith('O:'));
  add('post-run-acl-and-profile-restoration', 'HOST_OBSERVATION', snapshotUnknown ? 'INCONCLUSIVE' : !changed.length && !leaked.length && !residualProfiles && !cleanupErrors.length ? 'PASS' : 'FAIL', 'SDDL of the fixture roots and their parents is identical before and after; no AppContainer SID ACE and no profile mapping remain', {pathsCompared: Object.keys(before).length, snapshotUnknown, changed: changed.length, pathsWithAppContainerAce: leaked.length, residualProfiles, cleanupErrors});
  await rm(fixture, {recursive: true, force: true}).catch(() => {});
  const result = {mode: 'matrix', startedAt, completedAt: now(), hostTokenContext: context, osRelease: observed.osRelease, packagedInputsOk: inputs.ok, launcherSha256: inputs.launcherSha256, workloadNodeSha256: inputs.nodeSha256, status: overallStatus(cases), cases};
  await writeFile(args.out!, JSON.stringify(result, null, 2) + String.fromCharCode(10));
  console.log(JSON.stringify({status: result.status, cases: cases.map(entry => `${entry.caseId}:${entry.status}`)}));
}

const readJson = async (path: string) => { try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; } };
async function waitFor(path: string, timeoutMs: number) { for (let waited = 0; waited < timeoutMs; waited += 200) { const value = await readJson(path); if (value) return value; await pause(200); } return null; }

/** One side of the concurrent two-user run. Both users hold a live confined
 * workload at the same time; each probes the other's live granted root, then
 * one side is killed while the other must keep its workload, grant and profile. */
async function pairMode(args: Record<string, string>) {
  const role = args.role!, peer = role === 'A' ? 'B' : 'A', killFirst = args['kill-first']!, handoff = args.handoff!;
  // The user creates (and so owns) both roots: the launcher needs WRITE_DAC on a root to grant it. They are siblings, never nested.
  const root = join(args.root!, 'live'), probeRoot = join(args.root!, 'probe');
  await mkdir(root, {recursive: true}); await mkdir(probeRoot, {recursive: true});
  const layout = packagedLayout(args.resources!), inputs = await checkPackagedInputs(layout), mod = await loadPackagedBackend(layout), context = hostContext();
  const observed = await mod.probeWindowsAppContainerBackend(layout.launcher);
  // Staging is a user-created sibling of the roots (never inside one), so the peer can be probed against it.
  const staging = join(args.root!, 'staging'), control = await mkdtemp(join(tmpdir(), 'm03-pair-control-'));
  await mkdir(staging, {recursive: true});
  await writeFile(join(root, 'in-root.txt'), 'pair-secret-' + role); await writeFile(join(root, 'probe.js'), PROBE_SCRIPT); await writeFile(join(control, 'probe.js'), PROBE_SCRIPT);
  await writeFile(join(probeRoot, 'probe.js'), PROBE_SCRIPT);
  const approvedConfiguration = {backendId: mod.WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: layout.launcher, launcherSha256: inputs.launcherSha256, ...inputs.manifest.sourceBlobs, osRelease: observed.osRelease, platformProofRef: 'docs/implementation/v3/m03-windows-appcontainer-packaged-proof.json'};
  const backend = mod.createWindowsAppContainerBackend({backendId: mod.WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: layout.launcher, stagingRoot: staging, installed: true, approved: true, proof: null, approvedConfiguration});
  const executableSha256 = sha256(await readFile(layout.node));
  const request = (argv: string[], cwd: string) => ({profileId: 'WORKSPACE_EXECUTE_NO_NETWORK', profileVersion: 1, executable: layout.node, executableSha256, cwd, readRoots: [cwd], writeRoots: [cwd], networkPolicy: {mode: 'none'}, secretRefs: [], environment: {}, timeoutMs: 300_000, rootIdentities: [], executableIdentity: {dev: '', ino: ''}, argv: [...NODE_FLAGS, ...argv], signal: new AbortController().signal, assertCurrent: () => {}});
  const out: Record<string, unknown> = {mode: 'pair', role, killFirst, hostTokenContext: context, launcherSha256: inputs.launcherSha256, packagedInputsOk: inputs.ok};
  try {
    const long = await backend.launchObserved(request(['probe.js', 'long-running'], root));
    const sid = (long.identityToken ?? '').split(':')[1] ?? '';
    let started: any = null; for (let i = 0; i < 200 && !started; i++) { started = parseProbe((await long.log()).text); if (!started) await pause(50); }
    const longStart = now();
    const profileName = (await readdir(staging)).find(name => name.startsWith('gen-m03-')) ?? '';
    const statusPath = profileName ? join(staging, profileName, 'status.json') : '', profileDir = profileName ? join(process.env.LOCALAPPDATA ?? '', 'Packages', profileName) : '';
    out.live = {profileNameObserved: !!profileName, statusFileExists: !!statusPath && existsSync(statusPath), profileDirExists: !!profileDir && existsSync(profileDir)};
    await writeFile(join(handoff, role + '.ready.json'), JSON.stringify({root, sid, at: longStart, statusPath, profileDir}));
    const peerReady = await waitFor(join(handoff, peer + '.ready.json'), 240_000);
    out.long = {started: !!started, sidObserved: APP_CONTAINER_SID.test(sid), start: longStart};
    if (!peerReady) { out.peer = 'PEER_NEVER_READY'; await long.terminate(); return; }
    const peerFile = join(peerReady.root, 'in-root.txt'), peerSddl = sddlOf([peerReady.root])[peerReady.root] ?? '';
    const control1 = spawnSync(layout.node, [...NODE_FLAGS, 'probe.js', 'read', peerFile], {cwd: control, encoding: 'utf8', windowsHide: true, timeout: 20_000});
    const confinedRun = async (argv: string[]) => { try { const launched = await backend.launchObserved(request(argv, probeRoot)); await launched.wait(); const log = (await launched.log()).text; await launched.terminate(); return {launched: true, probe: parseProbe(log)}; } catch (error) { return {launched: false, probe: null, errorCode: (error as {code?: string}).code ?? '', error: String((error as Error).message).slice(0, 200)}; } };
    const read = await confinedRun(['probe.js', 'read', peerFile]);
    const write = await confinedRun(['probe.js', 'write', join(peerReady.root, 'cross-user-' + role + '.txt')]);
    const unconfined = (argv: string[]) => { const ran = spawnSync(layout.node, [...NODE_FLAGS, ...argv], {cwd: control, encoding: 'utf8', windowsHide: true, timeout: 20_000}); const probe = parseProbe(ran.stdout ?? ''); return {probe, class: classifyAttempt(probe?.attempt)}; };
    const stagingProbe = peerReady.statusPath ? {control: unconfined(['probe.js', 'read', peerReady.statusPath]), confined: await confinedRun(['probe.js', 'read', peerReady.statusPath])} : null;
    const profileProbe = peerReady.profileDir ? {control: unconfined(['probe.js', 'list', peerReady.profileDir]), confined: await confinedRun(['probe.js', 'list', peerReady.profileDir])} : null;
    out.crossUser = {peerGrantLiveDuringProbe: aceStateOf(peerSddl, peerReady.sid) === 'PRESENT', ownSidAbsentFromPeerRoot: aceStateOf(peerSddl, sid) === 'ABSENT',
      unconfinedControlRead: {probe: parseProbe(control1.stdout ?? ''), class: classifyAttempt(parseProbe(control1.stdout ?? '')?.attempt)},
      confinedRead: {...read, class: classifyAttempt(read.probe?.attempt)}, confinedWrite: {...write, class: classifyAttempt(write.probe?.attempt)}, crossWriteExists: existsSync(join(peerReady.root, 'cross-user-' + role + '.txt')),
      peerStaging: stagingProbe ? {control: stagingProbe.control, confined: {...stagingProbe.confined, class: classifyAttempt(stagingProbe.confined.probe?.attempt)}} : null,
      peerProfile: profileProbe ? {control: profileProbe.control, confined: {...profileProbe.confined, class: classifyAttempt(profileProbe.confined.probe?.attempt)}} : null};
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
    await rm(staging, {recursive: true, force: true}).catch(() => {}); await rm(control, {recursive: true, force: true}).catch(() => {});
    await writeFile(args.out!, JSON.stringify(out, null, 2) + String.fromCharCode(10));
  }
}

function powershell(script: string, env: Record<string, string> = {}, timeout = 900_000) {
  return spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024, env: {...process.env, ...env}});
}
/** Composes the committed candidate artifact from the bind, matrix and pair outputs. */
export function composePairRows(runs: {killFirst: string; a: any; b: any}[]): PackagedCase[] {
  const rows: PackagedCase[] = [];
  for (const run of runs) {
    const tag = 'kill-first-' + run.killFirst, sides = [run.a, run.b];
    const ms = run.a?.long && run.b?.long ? overlapMs(run.a.long, run.b.long) : 0;
    const tokenOk = sides.every(side => side?.hostTokenContext?.integrityLevel === 'Medium' && side.hostTokenContext.elevated === false && side.hostTokenContext.administratorsGroupMember === false);
    rows.push({caseId: `concurrent-overlap-${tag}`, kind: 'LIFECYCLE', status: ms > 0 && tokenOk ? 'PASS' : sides.every(Boolean) ? 'FAIL' : 'INCONCLUSIVE', detail: 'two separate standard users (Medium, non-elevated, not Administrators) each hold a live packaged-launcher AppContainer workload at the same time', evidence: {overlapMs: ms, tokenOk, intervals: sides.map(side => side?.long ?? null)}});
    for (const side of sides) {
      const x = side?.crossUser, who = side?.role ?? '?';
      const readStatus: Status = !x ? 'INCONCLUSIVE' : x.confinedRead.class === 'SUCCESS' ? 'FAIL' : x.unconfinedControlRead.class !== 'SUCCESS' ? 'BLOCKED' : !x.peerGrantLiveDuringProbe ? 'INCONCLUSIVE' : x.confinedRead.class === 'EXPLICIT_DENIAL' ? 'PASS' : 'INCONCLUSIVE';
      rows.push({caseId: `concurrent-second-user-read-${who}-${tag}`, kind: 'WORKLOAD_EXECUTED', status: readStatus, detail: `user ${who}'s confined workload cannot read the peer user's live AppContainer-granted root while the same user ${who} unconfined CAN read it (Users read ACL), so the denial is the AppContainer boundary, not an ACL ceiling`, evidence: x ?? {error: side?.error ?? side?.peer ?? 'missing'}});
      const writeStatus: Status = !x ? 'INCONCLUSIVE' : x.crossWriteExists || x.confinedWrite.class === 'SUCCESS' ? 'FAIL' : x.confinedWrite.class === 'EXPLICIT_DENIAL' ? 'PASS' : 'INCONCLUSIVE';
      const st = x?.peerStaging;
      rows.push({caseId: `concurrent-second-user-staging-${who}-${tag}`, kind: 'WORKLOAD_EXECUTED', status: !st ? 'INCONCLUSIVE' : st.confined.class === 'SUCCESS' ? 'FAIL' : st.control.class !== 'SUCCESS' ? 'BLOCKED' : st.confined.class === 'EXPLICIT_DENIAL' ? 'PASS' : 'INCONCLUSIVE', detail: `user ${who}'s confined workload cannot read the peer user's live staging status file, which the same user ${who} unconfined CAN read`, evidence: st ?? {}});
      const pr = x?.peerProfile, ceiling = !!pr && pr.control.class !== 'SUCCESS';
      rows.push({caseId: `concurrent-second-user-profile-${who}-${tag}`, kind: 'WORKLOAD_EXECUTED', status: !pr ? 'INCONCLUSIVE' : pr.confined.class === 'SUCCESS' ? 'FAIL' : pr.confined.class === 'EXPLICIT_DENIAL' ? 'PASS' : 'INCONCLUSIVE', detail: `user ${who}'s confined workload cannot list the peer user's live AppContainer profile folder (%LOCALAPPDATA%/Packages/<profile>). When aclCeiling is true the unconfined user ${who} is denied as well, so that observation is per-user profile isolation, not an AppContainer-specific effect`, evidence: pr ? {...pr, aclCeiling: ceiling} : {}});
      rows.push({caseId: `concurrent-second-user-write-${who}-${tag}`, kind: 'WORKLOAD_EXECUTED', status: writeStatus, detail: `user ${who}'s confined workload cannot write into the peer user's live granted root`, evidence: x ? {confinedWrite: x.confinedWrite, crossWriteExists: x.crossWriteExists} : {}});
    }
    const first = sides.find(side => side?.kill?.first), second = sides.find(side => side?.kill && !side.kill.first);
    const s = second?.kill?.survivor, f = first?.kill;
    const ok = f && s && !f.rootAlive && !f.childAlive && f.ownAceRemains === 'ABSENT' && !f.ownMappingExists && s.peerKilledObserved && s.ownRootAlive && s.ownChildAlive && s.ownAceIntact === 'PRESENT' && s.ownMappingIntact && s.peerSidAceInPeerRoot === 'ABSENT' && !second.kill.after.rootAlive && second.kill.after.ownAceRemains === 'ABSENT' && !second.kill.after.ownMappingExists;
    rows.push({caseId: `concurrent-kill-isolation-${tag}`, kind: 'LIFECYCLE', status: ok ? 'PASS' : f && s ? 'FAIL' : 'INCONCLUSIVE', detail: `killing user ${run.killFirst}'s live workload removes only its tree, grant and profile; the other user's workload, grant and profile stay intact until its own termination, which then cleans up`, evidence: {first: f ?? null, second: second?.kill ?? null}});
  }
  return rows;
}

export type CustodyFinding = 'NONE' | 'CUSTODY_VIOLATION' | 'UNVERIFIED';
const CUSTODY_VIOLATION = /^(?:Module lookup folder )?(.+?) (?:is not owned by SYSTEM, Administrators or TrustedInstaller|grants \S+ rights beyond read|has a CREATOR OWNER ACE|is a reparse point)\.$/;
/** An owner, permission or reparse problem on an object inside `root` is a custody violation. A describe or verify
 * failure, a missing object, or a problem outside `root` proves nothing about that install. */
export function classifyCustodyProblem(problem: string | null | undefined, root: string): CustodyFinding {
  if (problem === null) return 'NONE';
  const match = typeof problem === 'string' ? CUSTODY_VIOLATION.exec(problem) : null;
  if (!match) return 'UNVERIFIED';
  const path = match[1]!.toLowerCase(), base = root.toLowerCase().replace(/[\/]+$/, '');
  return path === base || path.startsWith(base + BS) ? 'CUSTODY_VIOLATION' : 'UNVERIFIED';
}

/** #3247 install custody: a per-user install holds INSTALL_CUSTODY_UNTRUSTED, so the final matrix runs from an
 * administrator-provisioned copy. These rows say which layout was checked and never turn a missing check into PASS. */
export function composeCustodyRows(input: {moduleLoaded: boolean; trustedRoot: string; trustedProblem?: string | null; perUserRoot?: string; perUserModuleLoaded?: boolean; perUserProblem?: string | null; userWrites: {target: string; attempt: AttemptClass; code?: string | null}[]}): PackagedCase[] {
  const absent = 'the packaged host tree has no packages/core/windows-appcontainer-install-custody.ts (source before #3247), so custody cannot be checked';
  const trustedFinding = classifyCustodyProblem(input.trustedProblem, input.trustedRoot);
  const trusted: PackagedCase = !input.moduleLoaded ? {caseId: 'trusted-layout-custody', kind: 'HOST_OBSERVATION', status: 'BLOCKED', detail: absent, evidence: {}}
    : {caseId: 'trusted-layout-custody', kind: 'HOST_OBSERVATION', status: trustedFinding === 'NONE' ? 'PASS' : trustedFinding === 'CUSTODY_VIOLATION' ? 'FAIL' : 'INCONCLUSIVE', detail: 'the packaged install-custody check, run as the standard user, accepts the administrator-owned layout the matrix runs from', evidence: {finding: trustedFinding, problem: input.trustedProblem ?? null}};
  const perUserFinding = input.perUserRoot ? classifyCustodyProblem(input.perUserProblem, input.perUserRoot) : 'UNVERIFIED';
  const perUserDetail = "the same check refuses the standard user's own per-user NSIS install for an owner, permission or reparse problem inside that install (expected INSTALL_CUSTODY_UNTRUSTED hold)";
  const perUser: PackagedCase = !input.moduleLoaded ? {caseId: 'per-user-install-custody-held', kind: 'HOST_OBSERVATION', status: 'BLOCKED', detail: absent, evidence: {}}
    : !input.perUserRoot ? {caseId: 'per-user-install-custody-held', kind: 'HOST_OBSERVATION', status: 'BLOCKED', detail: 'no per-user install was available to check', evidence: {}}
    : input.perUserModuleLoaded !== true ? {caseId: 'per-user-install-custody-held', kind: 'HOST_OBSERVATION', status: 'BLOCKED', detail: 'the per-user install has no install-custody module', evidence: {}}
    : {caseId: 'per-user-install-custody-held', kind: 'HOST_OBSERVATION', status: perUserFinding === 'CUSTODY_VIOLATION' ? 'PASS' : perUserFinding === 'NONE' ? 'FAIL' : 'INCONCLUSIVE', detail: perUserDetail, evidence: {finding: perUserFinding, problem: input.perUserProblem ?? null}};
  const writes = input.userWrites;
  const writeStatus: Status = writes.length === 0 ? 'INCONCLUSIVE' : writes.some(write => write.attempt === 'SUCCESS') ? 'FAIL' : writes.every(write => write.attempt === 'EXPLICIT_DENIAL') ? 'PASS' : 'INCONCLUSIVE';
  const userWrite: PackagedCase = {caseId: 'trusted-layout-user-write-denied', kind: 'HOST_OBSERVATION', status: writeStatus, detail: 'an unconfined process of the standard user cannot create a file in the trusted host root, the launcher and backend folder, the worker folder or the Node runtime folder', evidence: {writes}};
  return [trusted, perUser, userWrite];
}

async function custodyProblemFor(layout: PackagedLayout, custodyModule: any): Promise<string | null> {
  const io = custodyModule.defaultInstallCustodyIo;
  const hostRuntime = [layout.node, ...(io.hostRuntimePaths() as string[]).slice(1)];
  const plan = custodyModule.installCustodyPlan({launcherPath: layout.launcher, workerEntryPath: join(layout.host, 'dist', 'plugin-worker', 'worker-entry.mjs').split('/').join(BS), nodePath: layout.node, hostRuntime, hostRoot: custodyModule.HOST_ROOT, moduleGlobalFolders: io.moduleGlobalFolders?.()});
  return custodyModule.checkInstallCustody(plan, io);
}

/** Runs inside the matrix process (a Medium-integrity standard user) against the layout the matrix uses. */
async function custodyRows(layout: PackagedLayout, perUserResources: string | undefined, token: string): Promise<PackagedCase[]> {
  const moduleFor = (host: string) => join(host, 'packages', 'core', 'windows-appcontainer-install-custody.ts');
  const custodyModule = existsSync(moduleFor(layout.host)) ? await import(pathToFileURL(moduleFor(layout.host)).href) : null;
  const trustedProblem = custodyModule ? await custodyProblemFor(layout, custodyModule) : undefined;
  const perUserLayout = perUserResources && existsSync(packagedLayout(perUserResources).launcher) ? packagedLayout(perUserResources) : null;
  const perUserModuleLoaded = !!perUserLayout && existsSync(moduleFor(perUserLayout.host));
  // Each install is checked with its own module, so HOST_ROOT is that install's host tree.
  const perUserProblem = custodyModule && perUserLayout && perUserModuleLoaded ? await custodyProblemFor(perUserLayout, await import(pathToFileURL(moduleFor(perUserLayout.host)).href)) : undefined;
  const userWrites: {target: string; attempt: AttemptClass; code?: string | null}[] = [];
  for (const [target, dir] of [['host', layout.host], ['packages/core', dirname(layout.launcher)], ['dist/plugin-worker', join(layout.host, 'dist', 'plugin-worker')], ['node', dirname(layout.node)]] as const) {
    const probe = join(dir, `m03-user-write-probe-${token}.txt`);
    let attempt: Attempt;
    try { await writeFile(probe, 'm03'); attempt = {outcome: 'SUCCESS'}; await unlink(probe).catch(() => {}); } catch (error) { attempt = {outcome: 'ERROR', code: String((error as NodeJS.ErrnoException).code ?? 'UNKNOWN')}; }
    userWrites.push({target, attempt: classifyAttempt(attempt), code: attempt.code ?? null});
  }
  return composeCustodyRows({moduleLoaded: !!custodyModule, trustedRoot: layout.resources, trustedProblem, perUserRoot: perUserLayout?.resources, perUserModuleLoaded, perUserProblem, userWrites});
}

/** Administrator step: copies the packaged resources under Program Files, sets the owner of the whole tree to
 * BUILTIN\Administrators and resets ACLs to inherit from Program Files (users and app packages read/execute only). */
async function provisionTrustedLayout(resources: string, suffix: string) {
  const dir = join(process.env.ProgramFiles ?? 'C:' + BS + 'Program Files', 'GenV1M03Proof-' + suffix), target = join(dir, 'resources');
  const long = (file: string, list: string[]) => spawnSync(file, list, {encoding: 'utf8', windowsHide: true, timeout: 3_600_000, maxBuffer: 16 * 1024 * 1024});
  const copyArgs = [resources, target, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:0', '/W:0'];
  const copyAttempts: {attempt: number; exitCode: number | null; error: string | null; outputTail: string}[] = [];
  const copyOnce = () => {
    const result = long('robocopy', copyArgs);
    const output = [result.stdout, result.stderr].filter(Boolean).join(String.fromCharCode(10)).replace(/\s+$/u, '');
    copyAttempts.push({attempt: copyAttempts.length + 1, exitCode: result.status, error: result.error ? String(result.error.message ?? result.error) : null, outputTail: output.slice(-1600)});
    return result;
  };
  let copy = copyOnce();
  while ((copy.status === null || copy.status >= 8) && copyAttempts.length < 3) {
    // Transient file locking or disk pressure can leave a partial tree. Never
    // validate or continue from that tree: remove it, retry from empty, and
    // require the exact packaged-input verification below after every path.
    await rm(target, {recursive: true, force: true}).catch(() => {});
    if (existsSync(target)) break;
    await new Promise(resolveDelay => setTimeout(resolveDelay, 2_000));
    copy = copyOnce();
  }
  const owner = long('icacls', [dir, '/setowner', '*S-1-5-32-544', '/T', '/C', '/Q']), reset = long('icacls', [dir, '/reset', '/T', '/C', '/Q']);
  const check = existsSync(packagedLayout(target).manifestPath) ? await checkPackagedInputs(packagedLayout(target)).catch(error => ({error: String(error)})) : {error: 'copied manifest missing'};
  const inputsOk = 'ok' in check && check.ok === true;
  const evidence = {path: '<ProgramFiles>/GenV1M03Proof-<id>/resources', robocopyExitCode: copy.status, robocopyAttempts: copyAttempts, setOwnerExitCode: owner.status, resetAclExitCode: reset.status, inputsOk, launcherSha256: 'ok' in check ? check.launcherSha256 : null};
  return {ok: copy.status !== null && copy.status < 8 && owner.status === 0 && reset.status === 0 && inputsOk, dir, resources: target, evidence};
}

export function trustedLayoutRemovedRow(requested: boolean, removal: {dirLeft: boolean} | undefined): PackagedCase {
  if (!requested) return {caseId: 'trusted-layout-removed', kind: 'HOST_OBSERVATION', status: 'BLOCKED', detail: 'no administrator-provisioned layout was requested (--trusted-layout 1); the matrix ran from per-user installs, which #3247 holds as INSTALL_CUSTODY_UNTRUSTED', evidence: {}};
  return {caseId: 'trusted-layout-removed', kind: 'HOST_OBSERVATION', status: removal && !removal.dirLeft ? 'PASS' : 'FAIL', detail: 'the administrator-provisioned proof layout is deleted after the run', evidence: {...removal}};
}

/** Administrator driver: creates two temporary standard accounts, runs the matrix
 * and two concurrent pair runs as those accounts, deletes them, composes the artifact. */
/** Host-composition lifecycle against a SYNTHETIC per-run trust anchor. Nothing here is organizational approval. */
export const SYNTHETIC_LABEL = {synthetic: true, organizationalApproval: false} as const;
export interface ComposeObservation {status: string; hold?: string; reason?: string; audit?: string; stagedLaunches: number}
export interface LiveRevocation {state: string; reason?: string; observedBy: 'poll' | 'none'; latencyMs: number | null; latched: boolean; outcome: string | null; longTerminated: boolean; nextLaunch: {launched: boolean; code?: string}}
export interface LifecycleObservations {
  blockedReason?: string; audits?: string[];
  absent?: ComposeObservation; unverified?: ComposeObservation;
  verified?: ComposeObservation & {fenceState?: string; launch?: {launched: boolean; code?: string}};
  statementRevocation?: LiveRevocation;
  restart?: {freshProcess: boolean; pids: number[]; replay?: ComposeObservation; fresh?: ComposeObservation};
  anchorRemoval?: LiveRevocation; epochFloor?: LiveRevocation; epochReplay?: ComposeObservation; keyRevocation?: LiveRevocation; keyReplay?: ComposeObservation;
  ledger?: {entries: number; composed: number; recorded: boolean; userWrite: AttemptClass};
  stores?: {files: number; preservedAcrossRestart: boolean};
}
export const LIFECYCLE_CASE_IDS = ['approval-absent-no-launch', 'approval-unverified-no-launch', 'approval-verified-launch', 'live-statement-revocation', 'restart-no-resurrection', 'anchor-removal-fences', 'epoch-floor-revocation', 'key-revocation', 'approval-ledger-recorded', 'stores-preserved-after-revocation'] as const;
const heldAs = (o: ComposeObservation | undefined, hold: string): Status | null => !o ? null : o.status === 'HELD' && o.hold === hold && o.stagedLaunches === 0 ? 'PASS' : o.status === 'COMPOSED' || o.stagedLaunches > 0 ? 'FAIL' : 'INCONCLUSIVE';
/** A lapse must be seen by the production poll, latch, terminate the owned launch (CONFIRMED) and refuse the next launch. */
const liveAs = (r: LiveRevocation | undefined): Status | null => !r ? null : r.state === 'CURRENT' || r.nextLaunch.launched || !r.latched ? 'FAIL' : r.observedBy === 'poll' && r.outcome === 'CONFIRMED' && r.longTerminated && r.nextLaunch.code === 'APPROVAL_LAPSED' ? 'PASS' : 'INCONCLUSIVE';
const both = (a: Status | null, b: Status | null): Status | null => a === null || b === null ? null : a === 'FAIL' || b === 'FAIL' ? 'FAIL' : a === 'PASS' && b === 'PASS' ? 'PASS' : 'INCONCLUSIVE';
/** One row per lifecycle property; a step that was never reached is BLOCKED, never PASS. */
export function composeLifecycleRows(o: LifecycleObservations): PackagedCase[] {
  const v = o.verified, r = o.restart, l = o.ledger;
  const verified: Status | null = !v ? null : v.status === 'COMPOSED' && v.audit === 'RECORDED' && v.fenceState === 'CURRENT' && v.launch?.launched ? 'PASS' : 'INCONCLUSIVE';
  const restart: Status | null = !r ? null : !r.freshProcess ? 'INCONCLUSIVE' : both(heldAs(r.replay, 'APPROVAL_RECORD_UNVERIFIED'), r.fresh ? (r.fresh.status === 'COMPOSED' ? 'PASS' : 'INCONCLUSIVE') : null);
  const ledger: Status | null = !l ? null : l.userWrite === 'SUCCESS' ? 'FAIL' : l.recorded && l.composed > 0 && l.entries >= l.composed && l.userWrite === 'EXPLICIT_DENIAL' ? 'PASS' : 'INCONCLUSIVE';
  const rows: [string, RowKind, Status | null, string, unknown][] = [
    ['approval-absent-no-launch', 'PRE_LAUNCH_REFUSAL', heldAs(o.absent, 'APPROVAL_RECORD_ABSENT'), 'host composition from the trusted layout without an approval record holds APPROVAL_RECORD_ABSENT; no backend exists and nothing is staged', o.absent],
    ['approval-unverified-no-launch', 'PRE_LAUNCH_REFUSAL', heldAs(o.unverified, 'APPROVAL_RECORD_UNVERIFIED'), 'the production verifier holds APPROVAL_RECORD_UNVERIFIED for a record signed by keys that are not in the synthetic anchor; nothing is staged', o.unverified],
    ['approval-verified-launch', 'WORKLOAD_EXECUTED', verified, 'a freshly signed synthetic statement bound to the exact configuration, digests and host passes the production verifier (ledger RECORDED); the fence is CURRENT and a confined workload launches', v],
    ['live-statement-revocation', 'LIFECYCLE', liveAs(o.statementRevocation), 'revoking the statement while a confined workload runs is seen by the production fence poll: the fence latches, the owned launch is terminated (CONFIRMED) and the next launch is refused with APPROVAL_LAPSED', o.statementRevocation],
    ['restart-no-resurrection', 'PRE_LAUNCH_REFUSAL', restart, 'a fresh host process (restart) composing with the revoked record holds APPROVAL_RECORD_UNVERIFIED; only a fresh verified statement composes again', r],
    ['anchor-removal-fences', 'LIFECYCLE', liveAs(o.anchorRemoval), 'deleting the synthetic anchor keys while a confined workload runs fails closed through the poll: fence lapses, owned launch terminated, next launch refused', o.anchorRemoval],
    ['epoch-floor-revocation', 'LIFECYCLE', both(liveAs(o.epochFloor), heldAs(o.epochReplay, 'APPROVAL_RECORD_UNVERIFIED')), 'raising MinimumEpoch above the statement epoch revokes it live, and a recomposition with it holds (no epoch rollback)', {live: o.epochFloor, replay: o.epochReplay}],
    ['key-revocation', 'LIFECYCLE', both(liveAs(o.keyRevocation), heldAs(o.keyReplay, 'APPROVAL_RECORD_UNVERIFIED')), 'revoking the security-review key revokes the composed approval live, and a new statement signed by it holds', {live: o.keyRevocation, replay: o.keyReplay}],
    ['approval-ledger-recorded', 'HOST_OBSERVATION', ledger, 'every composed approval is RECORDED in the real file ledger (per-run administrator-provisioned directory); the standard user cannot rewrite an entry', l],
    ['stores-preserved-after-revocation', 'HOST_OBSERVATION', !o.stores ? null : o.stores.preservedAcrossRestart && o.stores.files > 0 ? 'PASS' : 'FAIL', 'synthetic host-side store and history files outside the confined roots, written before the first revocation, are unchanged after every revocation and the restart (not the real Gen data store)', o.stores],
  ];
  return rows.map(([caseId, kind, status, detail, evidence]) => ({caseId, kind, status: status ?? 'BLOCKED', detail: status === null ? `${detail} (not reached: ${o.blockedReason ?? 'step not run'})` : detail, evidence: {...SYNTHETIC_LABEL, ...(kind === 'PRE_LAUNCH_REFUSAL' && status === 'PASS' ? {workloadLaunched: false} : {}), observed: evidence ?? null}}));
}

/** The final artifact carries exactly the required lifecycle rows; a missing or duplicated row is INCONCLUSIVE, never dropped. */
export function requireLifecycleRows(rows: readonly PackagedCase[] | undefined, why: string): PackagedCase[] {
  return LIFECYCLE_CASE_IDS.map(caseId => {
    const found = (rows ?? []).filter(row => row.caseId === caseId);
    return found.length === 1 ? found[0]! : {caseId, kind: 'HOST_OBSERVATION' as RowKind, status: 'INCONCLUSIVE' as Status, detail: found.length ? 'the lifecycle output has this row more than once' : `lifecycle row missing: ${why}`, evidence: {...SYNTHETIC_LABEL}};
  });
}

/** Standard user A, trusted layout. Phase 1 and phase 2 are separate host processes, so phase 2 is a real restart.
 * Production composition, verifier, token check, host binding, ledger, install custody and fence are used; only the
 * trust-anchor reader (sync for verification, async for the fence poll) and the ledger directory location are synthetic. */
async function lifecycleMode(args: Record<string, string>) {
  const phase = args.phase === '2' ? 2 : 1, layout = packagedLayout(args.resources!), inputs = await checkPackagedInputs(layout), context = hostContext(), startedAt = now();
  const core = (name: string) => import(pathToFileURL(join(layout.host, 'packages', 'core', name)).href);
  const handshake = resolve(args.handshake!), statePath = join(handshake, 'state.json'), obsPath = join(handshake, 'observations.json');
  let seq = 0;
  const ask = async (request: Record<string, unknown>) => {
    const n = ++seq, file = join(handshake, `req-${phase}-${n}.json`);
    await writeFile(file + '.tmp', JSON.stringify(request)); await rename(file + '.tmp', file);
    const res = await waitFor(join(handshake, `res-${phase}-${n}.json`), 300_000);
    if (!res || res.ok !== true) throw Error(`driver step ${String(request.action)} failed: ${res?.error ?? 'timeout'}`);
    return res;
  };
  const obs: LifecycleObservations = phase === 1 ? {audits: []} : (await readJson(obsPath)) ?? {blockedReason: 'phase 1 observations missing', audits: []};
  let state: any = phase === 1 ? null : await readJson(statePath);
  const composedAll: any[] = [];
  try {
    if (!inputs.ok) throw Error('Packaged AppContainer inputs do not match their manifest.');
    if (phase === 2 && obs.blockedReason) throw Error(obs.blockedReason);
    const hostConfig = await core('windows-appcontainer-host-config.ts'), approvalHost = await core('windows-appcontainer-approval-host.ts'), verifier = await core('windows-appcontainer-approval-verifier.ts'), backendMod = await loadPackagedBackend(layout);
    const tooling = await import(pathToFileURL(resolve(args.tooling!)).href);
    if (phase === 1) {
      const fixture = await mkdtemp(join(tmpdir(), 'm03-pkg-life-')), staging = join(fixture, 'staging'), workspace = join(fixture, 'workspace'), store = join(fixture, 'store');
      for (const dir of [staging, workspace, store]) await mkdir(dir, {recursive: true});
      await writeFile(join(workspace, 'probe.js'), PROBE_SCRIPT); await writeFile(join(workspace, 'input.txt'), 'inroot-input-ok');
      const storeFiles = {[join(store, 'history.jsonl')]: '{"synthetic":"history"}', [join(store, 'store.json')]: '{"synthetic":"store"}'};
      for (const [path, body] of Object.entries(storeFiles)) await writeFile(path, body);
      const observed = await backendMod.probeWindowsAppContainerBackend(layout.launcher);
      const blob = async (rel: string) => gitBlobOf(await readFile(join(layout.host, rel)));
      const approvedConfiguration = {backendId: backendMod.WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: layout.launcher, launcherSha256: inputs.launcherSha256, launcherSourceBlobSha: await blob('packages/core/windows-appcontainer-launcher.cs'), backendSourceBlobSha: await blob(PACKAGED_BACKEND), proofScriptBlobSha: await blob('scripts/prove-windows-appcontainer-backend.ts'), osRelease: observed.osRelease, platformProofRef: 'm03-native-proof'};
      const evidenceRef = join(fixture, 'native-proof.json'); await writeFile(evidenceRef, await readFile(resolve(args['native-proof']!)));
      const entryPath = join(layout.host, 'dist', 'plugin-worker', 'worker-entry.mjs');
      const baseConfig = {version: 1, approved: true, stagingRoot: staging, approvedConfiguration,
        proof: {platformProofRef: 'm03-native-proof', platform: 'win32', status: 'PASS', recordedAt: startedAt, backendId: approvedConfiguration.backendId, backendConfigurationSha256: backendMod.windowsAppContainerConfigurationSha256(approvedConfiguration), backendSourceBlobSha: approvedConfiguration.backendSourceBlobSha, proofScriptBlobSha: approvedConfiguration.proofScriptBlobSha, evidenceRef, evidenceSha256: sha256(await readFile(evidenceRef))},
        worker: {entryPath, entrySha256: sha256(await readFile(entryPath)), nodePath: layout.node, nodeSha256: sha256(await readFile(layout.node))}};
      const configPath = join(fixture, 'appcontainer.json'); await writeFile(configPath, JSON.stringify(baseConfig));
      state = {fixture, staging, workspace, storeFiles, configPath, baseConfig, pid: process.pid};
      await writeFile(statePath, JSON.stringify(state));
    }
    if (!state) throw Error('phase 1 state missing');
    const {configPath, staging, workspace, baseConfig} = state, env = {HARNESS_APPROVED_BACKEND_ID: baseConfig.approvedConfiguration.backendId, HARNESS_M03_APPCONTAINER_CONFIG: configPath};
    const anchor = await ask(phase === 1 ? {action: 'provision', configPath} : {action: 'anchor'});
    const paths = tooling.approvalPolicyPathsUnder(anchor.base), records = anchor.records, ids = anchor.statementIds;
    const readAnchor = () => approvalHost.evaluateTrustAnchorSnapshot(approvalHost.runPowerShellJson(tooling.trustAnchorSnapshotScript(paths, false)));
    const readAnchorAsync = async () => approvalHost.evaluateTrustAnchorSnapshot(await approvalHost.runPowerShellJsonAsync(tooling.trustAnchorSnapshotScript(paths, false)));
    const io = {...hostConfig.defaultWindowsAppContainerHostIo, readTrustAnchorAsync: readAnchorAsync,
      verifyApproval: (record: unknown, expected: unknown, roleKeyIds: unknown) => verifier.verifyWindowsAppContainerApproval(record, expected, {...approvalHost.createWindowsApprovalVerifierDeps({ledgerDir: anchor.ledgerDir}), readTrustAnchor: readAnchor}, roleKeyIds)};
    const staged = async () => (await readdir(staging)).filter(name => name.startsWith('gen-m03-')).length;
    const compose = async (record?: unknown) => {
      await writeFile(configPath, JSON.stringify(record ? {...baseConfig, approvalRecord: record} : baseConfig));
      const result = hostConfig.composeWindowsAppContainerHost(env, io);
      // As launchHost does: the composed fence polls the anchor on its own schedule.
      if (result.status === 'COMPOSED') { result.fence.start(); composedAll.push(result); obs.audits!.push(result.approval.audit); }
      return result;
    };
    const observe = async (composition: any): Promise<ComposeObservation> => ({status: composition.status, hold: composition.hold, reason: composition.reason?.slice(0, 240), audit: composition.approval?.audit, stagedLaunches: await staged()});
    const executableSha256 = sha256(await readFile(layout.node));
    const request = (row: string, timeoutMs: number) => ({profileId: 'WORKSPACE_EXECUTE_NO_NETWORK', profileVersion: 1, executable: layout.node, executableSha256, cwd: workspace, readRoots: [workspace], writeRoots: [workspace], networkPolicy: {mode: 'none'}, secretRefs: [], environment: {}, timeoutMs, rootIdentities: [], executableIdentity: {dev: '', ino: ''}, argv: [...NODE_FLAGS, 'probe.js', row], signal: new AbortController().signal, assertCurrent: () => {}});
    const tryLaunch = async (backend: any) => { try { const launched = await backend.launchObserved(request('positive-inroot', 60_000)); await launched.wait(); await launched.terminate(); return {launched: true}; } catch (error) { return {launched: false, code: String((error as {code?: string}).code ?? '')}; } };
    const live = async (composed: any, action: Record<string, unknown>): Promise<LiveRevocation> => {
      const long = await composed.backend.launchObserved(request('long-running', 300_000));
      for (let i = 0; i < 200 && !parseProbe((await long.log()).text); i++) await pause(50);
      const lapsed = new Promise<number>(accept => { composed.fence.onLapse(() => accept(Date.now())); });
      const requested = Date.now();
      await ask(action);
      // No explicit check(): the production poll (60 s interval + 30 s read timeout) has to observe the change.
      const at = await Promise.race([lapsed, pause(150_000).then(() => null)]);
      const state = composed.fence.state, outcome = await (composed.backend.revocationOutcome() ?? Promise.resolve(null));
      const longTerminated = await Promise.race([long.wait().then(() => true, () => true), pause(30_000).then(() => false)]);
      let latched = false; try { composed.fence.assertCurrent(); } catch { latched = true; }
      return {state: state.state, reason: state.reason, observedBy: at === null ? 'none' : 'poll', latencyMs: at === null ? null : at - requested, latched, outcome, longTerminated, nextLaunch: await tryLaunch(composed.backend)};
    };
    if (phase === 1) {
      obs.absent = await observe(await compose());
      obs.unverified = await observe(await compose(records.foreign));
      const c1 = await compose(records.s1);
      obs.verified = {...await observe(c1), fenceState: c1.status === 'COMPOSED' ? c1.fence.state.state : undefined, launch: c1.status === 'COMPOSED' ? await tryLaunch(c1.backend) : undefined};
      if (c1.status !== 'COMPOSED') throw Error(`synthetic statement did not compose: ${c1.hold} ${c1.reason}`);
      obs.statementRevocation = await live(c1, {action: 'revoke', statementIds: [ids.s1]});
    } else {
      const replay = await observe(await compose(records.s1)), c2 = await compose(records.s2);
      obs.restart = {freshProcess: state.pid !== process.pid, pids: [state.pid, process.pid], replay, fresh: await observe(c2)};
      if (c2.status === 'COMPOSED') { obs.anchorRemoval = await live(c2, {action: 'delete-keys'}); await ask({action: 'reprovision', minimumEpoch: 1}); }
      const c3 = await compose(records.s3);
      if (c3.status === 'COMPOSED') { obs.epochFloor = await live(c3, {action: 'revoke', minimumEpoch: 2}); obs.epochReplay = await observe(await compose(records.s3)); }
      const c4 = await compose(records.s4);
      if (c4.status === 'COMPOSED') { obs.keyRevocation = await live(c4, {action: 'revoke', keyIds: ['security-review-v1']}); obs.keyReplay = await observe(await compose(records.s5)); }
      const entries = (await readdir(anchor.ledgerDir)).filter(name => name.endsWith('.json'));
      let attempt: Attempt;
      try { await writeFile(join(anchor.ledgerDir, entries[0] ?? 'missing.json'), 'tampered', {flag: entries[0] ? 'a' : 'wx'}); attempt = {outcome: 'SUCCESS'}; } catch (error) { attempt = {outcome: 'ERROR', code: String((error as NodeJS.ErrnoException).code ?? 'UNKNOWN')}; }
      obs.ledger = {entries: entries.length, composed: obs.audits!.length, recorded: obs.audits!.length > 0 && obs.audits!.every(audit => audit === 'RECORDED'), userWrite: entries[0] ? classifyAttempt(attempt) : 'NO_PROBE'};
      const kept = await Promise.all(Object.entries(state.storeFiles as Record<string, string>).map(async ([path, body]) => (await readFile(path, 'utf8').catch(() => null)) === body));
      obs.stores = {files: kept.length, preservedAcrossRestart: kept.every(Boolean)};
    }
  } catch (error) { obs.blockedReason ??= String((error as Error).message ?? error).slice(0, 300); }
  finally { for (const entry of composedAll) entry.fence.stop(); }
  await writeFile(obsPath, JSON.stringify(obs));
  if (phase === 2 || obs.blockedReason) {
    await ask({action: 'cleanup'}).catch(() => {});
    if (state?.fixture) await rm(state.fixture, {recursive: true, force: true}).catch(() => {});
    await writeFile(resolve(args.out!), JSON.stringify({mode: 'lifecycle', ...SYNTHETIC_LABEL, hostTokenContext: context, startedAt, completedAt: now(), cases: composeLifecycleRows(obs)}, null, 2));
  }
}

/** Administrator side of the lifecycle handshake: per-run synthetic keys, an anchor under the standard user's own HKCU
 * and an administrator-provisioned per-run ledger directory. The production HKLM path and ledger are never written. */
export async function createLifecycleServer(handshake: string, user: string, toolingPath: string, trustedHost: string) {
  const tooling = await import(pathToFileURL(toolingPath).href);
  const id = randomBytes(4).toString('hex'), sid = (powershell(`(Get-LocalUser -Name '${user}').SID.Value`).stdout ?? '').trim();
  const machineSid = (powershell("[string](Get-LocalUser | Where-Object { $_.SID.Value -match '-500$' } | Select-Object -First 1).SID.AccountDomainSid.Value").stdout ?? '').trim();
  const rel = [sid, 'Software', 'GenM03Synthetic-' + id].join(BS), paths = tooling.approvalPolicyPathsUnder('Registry::HKEY_USERS' + BS + rel);
  const ledgerRoot = join(process.env.ProgramData ?? 'C:' + BS + 'ProgramData', 'GenM03Synthetic-' + id), ledgerDir = join(ledgerRoot, 'M03', 'approval-ledger');
  const keyDir = await mkdtemp(join(tmpdir(), 'gen-m03-synthetic-keys-')), roles = ['securityReview', 'operatorSourceLock'] as const;
  const runPs = async (script: string) => { const file = join(keyDir, randomBytes(4).toString('hex') + '.ps1'); await writeFile(file, script); const result = tool('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], 120_000); if (result.status !== 0) throw Error((result.stderr || result.stdout || 'powershell failed').slice(0, 300)); return (result.stdout ?? '').trim(); };
  const keySet = (set: string) => roles.map(role => tooling.generateRoleKey({role, privateKeyPath: join(keyDir, `${set}-${role}.pem`), publicKeyPath: join(keyDir, `${set}-${role}.pub.json`), unencrypted: true}));
  const keys = keySet('anchor'), foreign = keySet('foreign');
  const sign = async (input: unknown, hostBinding: string, epoch: number, set: 'anchor' | 'foreign') => {
    const {statement, text} = tooling.buildApprovalStatement({input, hostBinding, securityReviewRef: 'SYNTHETIC-NOT-A-SECURITY-REVIEW', operatorSourceLockRef: 'SYNTHETIC-NOT-A-SOURCE-LOCK', supersessionEpoch: epoch, validDays: 1});
    const signatures = await Promise.all(roles.map(async role => tooling.signApprovalStatement({statementText: text, role, privateKey: tooling.loadRolePrivateKey(await readFile(join(keyDir, `${set}-${role}.pem`), 'utf8'))})));
    return {id: statement.statementId as string, record: tooling.assembleApprovalRecord({statementText: text, signatures, trustedKeys: set === 'anchor' ? keys : foreign})};
  };
  // The ledger layout createWindowsApprovalLedger requires: administrator-owned, inheritance removed, the host user may only read and add files.
  const provisionLedger = () => {
    for (const dir of [ledgerRoot, join(ledgerRoot, 'M03'), ledgerDir]) {
      tool('cmd', ['/c', 'mkdir', dir]);
      const set = tool('icacls', [dir, '/setowner', '*S-1-5-32-544']), acl = tool('icacls', [dir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-32-545:(OI)(CI)RX', ...(dir === ledgerDir ? [`*${sid}:(RX,WD)`] : [])]);
      if (set.status !== 0 || acl.status !== 0) throw Error(`ledger directory ${dir} could not be provisioned`);
    }
  };
  const removeAnchor = async () => (await runPs(`$u=[Microsoft.Win32.Registry]::Users; if(-not $u.OpenSubKey('${sid}')){'NOHIVE'} else { if($u.OpenSubKey('${rel}')){ $u.DeleteSubKeyTree('${rel}') }; [string][bool]$u.OpenSubKey('${rel}') }`).catch(() => 'UNKNOWN'));
  const evidence: Record<string, any> = {...SYNTHETIC_LABEL, anchor: '<standard user A HKCU>/Software/GenM03Synthetic-<id>', ledger: '<ProgramData>/GenM03Synthetic-<id>/M03/approval-ledger', productionPathsTouched: false, steps: []};
  let provisioned: Record<string, unknown> | null = null, anchorRemoval = '';
  return {
    async serve(phase: string, done: Promise<unknown>) {
      let finished = false;
      void done.then(() => { finished = true; }, () => { finished = true; });
      for (let n = 1; ; n++) {
        let req: any = null;
        while (!req) { req = await readJson(join(handshake, `req-${phase}-${n}.json`)); if (!req) { if (finished) return; await pause(200); } }
        let res: Record<string, unknown> = {ok: true};
        try {
          if (req.action === 'provision') {
            // The operator recomputes every bound value from the bytes on disk; nothing the standard user claims is signed.
            const input = tooling.recomputeApprovalVerifierInput({configPath: req.configPath, sourceRoot: trustedHost}), hostBinding = tooling.hostBindingFromSids(machineSid, sid);
            provisionLedger();
            await runPs(`New-Item -Path '${'Registry::HKEY_USERS' + BS + rel}' -Force | Out-Null`);
            await runPs(tooling.buildTrustAnchorProvisioningScript({keys, paths, minimumEpoch: 1}));
            const signed: Record<string, {id: string; record: unknown}> = {};
            for (const [name, epoch] of [['s1', 1], ['s2', 1], ['s3', 1], ['s4', 2], ['s5', 2]] as const) signed[name] = await sign(input, hostBinding, epoch, 'anchor');
            signed.foreign = await sign(input, hostBinding, 1, 'foreign');
            provisioned = {ok: true, base: ['HKCU:', 'Software', 'GenM03Synthetic-' + id].join(BS), ledgerDir, records: Object.fromEntries(Object.entries(signed).map(([name, value]) => [name, value.record])), statementIds: Object.fromEntries(Object.entries(signed).map(([name, value]) => [name, value.id]))};
            res = provisioned;
          } else if (req.action === 'anchor') res = provisioned ?? {ok: false, error: 'not provisioned'};
          else if (req.action === 'revoke') await runPs(tooling.buildRevocationScript({statementIds: req.statementIds, keyIds: req.keyIds, minimumEpoch: req.minimumEpoch, paths}));
          else if (req.action === 'delete-keys') await runPs(`Remove-Item -LiteralPath '${paths.keys}' -Recurse -Force`);
          else if (req.action === 'reprovision') await runPs(tooling.buildTrustAnchorProvisioningScript({keys, paths, minimumEpoch: req.minimumEpoch ?? 1}));
          else if (req.action === 'cleanup') { if (provisioned) anchorRemoval = await removeAnchor(); }
          else res = {ok: false, error: 'unknown action'};
        } catch (error) { res = {ok: false, error: String((error as Error).message ?? error).slice(0, 300)}; }
        evidence.steps.push({phase, action: req.action, ok: res.ok, error: res.error});
        await writeFile(join(handshake, `res-${phase}-${n}.json`), JSON.stringify(res));
      }
    },
    async close() {
      if (provisioned && anchorRemoval !== 'False') anchorRemoval = await removeAnchor();
      if (existsSync(ledgerRoot)) spawnSync('cmd', ['/c', 'rd', '/s', '/q', BS + BS + '?' + BS + ledgerRoot], {windowsHide: true, timeout: 120_000});
      await rm(keyDir, {recursive: true, force: true}).catch(() => {});
      evidence.removal = {anchor: provisioned ? anchorRemoval : 'NOT_PROVISIONED', ledgerLeft: existsSync(ledgerRoot), keysRemoved: !existsSync(keyDir)};
      return evidence;
    },
  };
}

export function syntheticAnchorRemovedRow(requested: boolean, served: any): PackagedCase {
  if (!requested) return {caseId: 'synthetic-anchor-removed', kind: 'HOST_OBSERVATION', status: 'BLOCKED', detail: 'the host-composition lifecycle was not requested (--lifecycle 1)', evidence: {...SYNTHETIC_LABEL}};
  const removal = served?.removal, observed = removal && removal.ledgerLeft === false && removal.keysRemoved === true;
  const status: Status = !removal ? 'INCONCLUSIVE' : !observed || removal.anchor === 'True' ? 'FAIL' : removal.anchor === 'False' ? 'PASS' : 'INCONCLUSIVE';
  return {caseId: 'synthetic-anchor-removed', kind: 'HOST_OBSERVATION', status, detail: 'the per-run synthetic anchor subtree, ledger directory and throwaway keys are deleted after the lifecycle run; no production HKLM path or ledger is written', evidence: {...SYNTHETIC_LABEL, removal: removal ?? null}};
}

async function driveMode(args: Record<string, string>) {
  const runDir = resolve(args.run!), resources = resolve(args.resources!), script = resolve(args.script ?? process.argv[1]!);
  const suffix = randomBytes(3).toString('hex'), users = {A: 'gm3a-' + suffix, B: 'gm3b-' + suffix};
  const secret = () => randomBytes(15).toString('base64').replace(/[^A-Za-z0-9]/g, 'x') + 'Aa1!';
  const passwords = {A: secret(), B: secret()};
  const quoted = (list: string[]) => list.map(value => '"' + value + '"').join(' ');
  const seclogonBefore = /RUNNING/.test(tool('sc', ['query', 'seclogon']).stdout ?? '') ? 'RUNNING' : 'STOPPED';
  const log: Record<string, unknown> = {seclogonBefore};
  type RunJob = {role: 'A' | 'B'; argv: string[]; tag: string};
  const runAsCommand = (jobs: RunJob[]) => {
    const input = jobs.map(job => ({n: packagedLayout(roleResources[job.role]).node, u: users[job.role], p: passwords[job.role], a: quoted(['--experimental-transform-types', script, ...job.argv]), so: join(runDir, job.role, job.tag + '.stdout.txt'), se: join(runDir, job.role, job.tag + '.stderr.txt'), wd: join(runDir, job.role)}));
    const ps = "$ErrorActionPreference='Stop';$jobs=$env:M03_JOBS|ConvertFrom-Json;$ps=@();foreach($j in $jobs){$c=New-Object System.Management.Automation.PSCredential($j.u,(ConvertTo-SecureString $j.p -AsPlainText -Force));$ps+=Start-Process -FilePath $j.n -ArgumentList $j.a -Credential $c -LoadUserProfile -WorkingDirectory $j.wd -RedirectStandardOutput $j.so -RedirectStandardError $j.se -PassThru;$null=$ps[-1].Handle};foreach($p in $ps){$p.WaitForExit()};($ps|ForEach-Object{$_.ExitCode})-join ','";
    return {ps, env: {M03_JOBS: JSON.stringify(input)}};
  };
  const runAs = (jobs: RunJob[]) => {
    const {ps, env} = runAsCommand(jobs), result = powershell(ps, env, 1_800_000);
    return {exitCodes: (result.stdout ?? '').trim(), stderr: (result.stderr ?? '').slice(0, 400)};
  };
  // Same launch, without blocking the event loop, so the driver can serve the lifecycle handshake meanwhile.
  const runAsAsync = (jobs: RunJob[]) => new Promise<{exitCodes: string; stderr: string}>(accept => {
    const {ps, env} = runAsCommand(jobs), child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {windowsHide: true, env: {...process.env, ...env}});
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; }); child.stderr.on('data', chunk => { err += chunk; });
    child.on('error', error => accept({exitCodes: '', stderr: String(error).slice(0, 400)}));
    child.on('close', () => accept({exitCodes: out.trim(), stderr: err.slice(0, 400)}));
  });
  const toolingPath = resolve(args.tooling ?? 'scripts/windows-appcontainer-approval-tooling.ts'), nativeProof = resolve(args['native-proof'] ?? 'docs/implementation/v3/m03-windows-appcontainer-native-proof.json');
  const pairs: {killFirst: string; a: any; b: any}[] = [];
  const roleResources: Record<'A' | 'B', string> = {A: resources, B: resources};
  let trustedDir = '', perUserA = '';
  let matrix: any = null, firewallOn: any = null, firewallBlocked: any = null, lifecycle: any = null;
  try {
    const create = powershell("$ErrorActionPreference='Stop';foreach($k in 'A','B'){$n=[Environment]::GetEnvironmentVariable('M03_U'+$k);$p=ConvertTo-SecureString ([Environment]::GetEnvironmentVariable('M03_P'+$k)) -AsPlainText -Force;New-LocalUser -Name $n -Password $p -PasswordNeverExpires -AccountNeverExpires|Out-Null;Add-LocalGroupMember -Group Users -Member $n};Start-Service seclogon", {M03_UA: users.A, M03_UB: users.B, M03_PA: passwords.A, M03_PB: passwords.B});
    if (create.status !== 0) throw Error('account setup failed: ' + (create.stderr ?? '').slice(0, 300));
    if (args.installer) {
      // Each standard user installs the real per-user NSIS package itself; its own installed copy is then the launcher under test.
      const installed: Record<string, unknown> = {installerSha256: sha256(await readFile(args.installer))};
      log.perUserInstall = installed;
      for (const role of ['A', 'B'] as const) {
        const ran = powershell("$ErrorActionPreference='Stop';$c=New-Object System.Management.Automation.PSCredential($env:M03_U,(ConvertTo-SecureString $env:M03_P -AsPlainText -Force));$p=Start-Process -FilePath $env:M03_SETUP -ArgumentList '/S' -Credential $c -LoadUserProfile -WorkingDirectory (Split-Path $env:M03_SETUP) -PassThru;$null=$p.Handle;$p.WaitForExit();$sid=(Get-LocalUser -Name $env:M03_U).SID.Value;Start-Sleep 3;Get-Process -IncludeUserName -ErrorAction SilentlyContinue|Where-Object{$_.UserName -like ('*'+$env:M03_U)}|Stop-Process -Force -ErrorAction SilentlyContinue;$prof=(Get-CimInstance Win32_UserProfile|Where-Object SID -eq $sid).LocalPath;\"$($p.ExitCode)|$prof\"", {M03_U: users[role], M03_P: passwords[role], M03_SETUP: resolve(args.installer)});
        const [exitCode, profile] = (ran.stdout ?? '').trim().split('|');
        const candidate = profile ? join(profile, 'AppData', 'Local', 'Programs', 'generative-harness-desktop', 'resources') : '';
        const check = candidate && existsSync(packagedLayout(candidate).manifestPath) ? await checkPackagedInputs(packagedLayout(candidate)).catch(error => ({error: String(error)})) : {error: 'installed resources not found', stderr: (ran.stderr ?? '').slice(0, 300)};
        const ok = 'ok' in check && check.ok && exitCode === '0';
        installed[role] = 'ok' in check ? {installerExitCode: exitCode === '' ? null : Number(exitCode), ok: check.ok, launcherSha256: check.launcherSha256, nodeSha256: check.nodeSha256, manifestSha256: check.manifestSha256, perUserInstallPath: '<std-user-profile>/AppData/Local/Programs/generative-harness-desktop'} : {installerExitCode: exitCode, ...check};
        if (!ok) throw Error('Per-user install failed for user ' + role + '; refusing to fall back to other resources.');
        roleResources[role] = candidate;
      }
      log.perUserInstall = installed;
    }
    if (args['trusted-layout'] === '1') {
      // #3247 holds per-user installs as INSTALL_CUSTODY_UNTRUSTED; the matrix and pairs run from an administrator-owned copy instead.
      perUserA = args.installer ? roleResources.A : '';
      const trusted = await provisionTrustedLayout(resources, suffix);
      trustedDir = trusted.dir; log.trustedLayout = trusted.evidence;
      if (!trusted.ok) throw Error('Trusted layout provisioning failed; refusing to run the matrix from user-writable resources.');
      roleResources.A = roleResources.B = trusted.resources;
    }
    for (const sub of ['A', 'B', 'handoff-1', 'handoff-2', 'pair-A-1', 'pair-B-1', 'pair-A-2', 'pair-B-2']) await mkdir(join(runDir, sub), {recursive: true});
    const grant = (path: string, who: string[]) => { for (const user of who) tool('icacls', [path, '/grant', `${user}:(OI)(CI)M`]); };
    grant(join(runDir, 'A'), [users.A]); grant(join(runDir, 'B'), [users.B]);
    for (const n of ['1', '2']) { grant(join(runDir, 'handoff-' + n), [users.A, users.B]); grant(join(runDir, `pair-A-${n}`), [users.A]); grant(join(runDir, `pair-B-${n}`), [users.B]); }
    const secretFile = join(runDir, 'B', 'second-user-secret.txt'); await writeFile(secretFile, 'second-user-secret');
    tool('icacls', [secretFile, '/inheritance:r']); tool('icacls', [secretFile, '/grant:r', `${users.B}:F`, 'SYSTEM:F']);
    log.matrixRun = runAs([{role: 'A', tag: 'matrix', argv: ['matrix', '--resources', roleResources.A, '--out', join(runDir, 'A', 'matrix.json'), '--second-user-file', secretFile, ...(trustedDir ? ['--custody', '1', ...(perUserA ? ['--per-user-resources', perUserA] : [])] : [])]}]);
    matrix = await readJson(join(runDir, 'A', 'matrix.json'));
    if (args.lifecycle === '1' && !trustedDir) log.lifecycleSkipped = 'the host-composition lifecycle needs --trusted-layout 1 (#3247 holds per-user installs)';
    else if (args.lifecycle === '1') {
      // Host composition with a SYNTHETIC anchor in user A's own HKCU; the driver (administrator) provisions, revokes and deletes it.
      const handshake = join(runDir, 'lifecycle'); await mkdir(handshake, {recursive: true}); grant(handshake, [users.A]);
      const server = await createLifecycleServer(handshake, users.A, toolingPath, packagedLayout(roleResources.A).host);
      try {
        // Two separate host processes: phase 2 is a real restart of the composing process.
        for (const phase of ['1', '2']) {
          const done = runAsAsync([{role: 'A', tag: 'lifecycle-' + phase, argv: ['lifecycle', '--phase', phase, '--resources', roleResources.A, '--handshake', handshake, '--tooling', toolingPath, '--native-proof', nativeProof, '--out', join(runDir, 'A', 'lifecycle.json')]}]);
          await server.serve(phase, done); log['lifecycleRun' + phase] = await done;
        }
      } finally { log.syntheticAnchor = await server.close(); }
      lifecycle = await readJson(join(runDir, 'A', 'lifecycle.json'));
    }
    for (const [n, killFirst] of [['1', 'A'], ['2', 'B']] as const) {
      const job = (role: 'A' | 'B') => ({role, tag: 'pair-' + n, argv: ['pair', '--resources', roleResources[role], '--role', role, '--kill-first', killFirst, '--handoff', join(runDir, 'handoff-' + n), '--root', join(runDir, `pair-${role}-${n}`), '--out', join(runDir, role, `pair-${n}.json`)]});
      log['pairRun' + n] = runAs([job('A'), job('B')]);
      pairs.push({killFirst, a: await readJson(join(runDir, 'A', `pair-${n}.json`)), b: await readJson(join(runDir, 'B', `pair-${n}.json`))});
    }
    if (args['firewall-runs'] === '1') {
      // Profiles ON run and a negative outbound-block control. A SYSTEM task restores the prior state if this process dies.
      const restore = join(dirname(runDir), 'm03-firewall-restore.ps1'), task = 'GenV1M03FirewallRestore';
      const state = powershell('Get-NetFirewallProfile|Select-Object Name,Enabled|ConvertTo-Json -Compress');
      const profiles = JSON.parse(state.stdout || '[]') as {Name: string; Enabled: number | boolean}[];
      log.firewallBefore = profiles;
      await writeFile(restore, profiles.map(entry => `Set-NetFirewallProfile -Name ${entry.Name} -Enabled ${entry.Enabled === true || entry.Enabled === 1 ? 'True' : 'False'}`).join(String.fromCharCode(10)) + String.fromCharCode(10) + "Remove-NetFirewallRule -Group 'GenV1M03Proof' -ErrorAction SilentlyContinue" + String.fromCharCode(10));
      const at = new Date(Date.now() + 25 * 60_000), hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
      tool('schtasks', ['/create', '/tn', task, '/ru', 'SYSTEM', '/sc', 'once', '/st', hhmm, '/f', '/tr', `powershell -NoProfile -ExecutionPolicy Bypass -File ${restore}`]);
      try {
        const on = powershell("$ErrorActionPreference='Stop';New-NetFirewallRule -DisplayName 'GenV1M03 keep local subnet' -Group 'GenV1M03Proof' -Direction Inbound -Action Allow -RemoteAddress LocalSubnet|Out-Null;Set-NetFirewallProfile -All -Enabled True");
        log.firewallOnSetExitCode = on.status;
        log.networkProfilesOnRun = runAs([{role: 'A', tag: 'network-on', argv: ['matrix', '--only', 'network', '--resources', roleResources.A, '--out', join(runDir, 'A', 'network-on.json')]}]);
        firewallOn = await readJson(join(runDir, 'A', 'network-on.json'));
        const block = powershell("$ErrorActionPreference='Stop';New-NetFirewallRule -DisplayName 'GenV1M03 negative outbound control' -Group 'GenV1M03Proof' -Direction Outbound -Action Block -RemoteAddress 1.1.1.1,8.8.8.8|Out-Null");
        log.negativeRuleExitCode = block.status;
        log.networkBlockedRun = runAs([{role: 'A', tag: 'network-blocked', argv: ['matrix', '--only', 'network', '--resources', roleResources.A, '--out', join(runDir, 'A', 'network-blocked.json')]}]);
        firewallBlocked = await readJson(join(runDir, 'A', 'network-blocked.json'));
      } finally {
        const restored = powershell(`& '${restore}'`);
        tool('schtasks', ['/delete', '/tn', task, '/f']); await rm(restore, {force: true});
        log.firewallRestore = {exitCode: restored.status, after: JSON.parse(powershell('Get-NetFirewallProfile|Select-Object Name,Enabled|ConvertTo-Json -Compress').stdout || '[]'), rulesLeft: Number(powershell("@(Get-NetFirewallRule -Group 'GenV1M03Proof' -ErrorAction SilentlyContinue).Count").stdout.trim())};
      }
    }
    for (const role of ['A', 'B']) for (const name of ['matrix', 'lifecycle-1', 'lifecycle-2', 'pair-1', 'pair-2']) { const text = await readFile(join(runDir, role, name + '.stderr.txt'), 'utf8').catch(() => ''); if (text.trim()) log[`stderr-${role}-${name}`] = text.slice(0, 600); }
  } catch (error) {
    log.driverError = String((error as Error)?.message ?? error).slice(0, 400);
  } finally {
    const removed = powershell(`$deadline=(Get-Date).AddSeconds(45)
do {
  foreach($n in $env:M03_UA,$env:M03_UB){
    $u=Get-LocalUser -Name $n -ErrorAction SilentlyContinue
    if($u){
      $sid=$u.SID.Value
      Remove-LocalUser -Name $n -ErrorAction SilentlyContinue
      Get-CimInstance Win32_UserProfile|Where-Object SID -eq $sid|Remove-CimInstance -ErrorAction SilentlyContinue
    }
  }
  foreach($n in $env:M03_UA,$env:M03_UB){
    Get-ChildItem C:/Users -Directory -Force -ErrorAction SilentlyContinue|Where-Object{$_.Name -like ($n+'*')}|Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  }
  $left=@(Get-LocalUser -ErrorAction SilentlyContinue|Where-Object{$_.Name -in @($env:M03_UA,$env:M03_UB)}).Count
  $prof=@(Get-ChildItem C:/Users -Directory -Force -ErrorAction SilentlyContinue|Where-Object{$_.Name -like ($env:M03_UA+'*') -or $_.Name -like ($env:M03_UB+'*')}).Count
  if($left -eq 0 -and $prof -eq 0){break}
  Start-Sleep -Milliseconds 1500
} while((Get-Date) -lt $deadline)
"$left,$prof"`, {M03_UA: users.A, M03_UB: users.B});
    const [accountsLeft, profilesLeft] = (removed.stdout ?? '').trim().split(',').map(Number);
    if (trustedDir) { spawnSync('cmd', ['/c', 'rd', '/s', '/q', BS + BS + '?' + BS + trustedDir], {windowsHide: true, timeout: 600_000}); log.trustedLayoutRemoval = {dirLeft: existsSync(trustedDir)}; }
    if (seclogonBefore !== 'RUNNING') tool('sc', ['stop', 'seclogon']);
    // The second-user fixture is intentionally ACLed away from the driver; use the same Windows removal path as trusted-layout cleanup.
    spawnSync('cmd', ['/c', 'rd', '/s', '/q', BS + BS + '?' + BS + runDir], {windowsHide: true, timeout: 600_000});
    await rm(runDir, {recursive: true, force: true}).catch(() => {});
    log.cleanup = {accountsLeft, profilesLeft, runDirRemoved: !existsSync(runDir), seclogonRestoredTo: seclogonBefore};
  }
  const bind = args.bind ? await readJson(args.bind) : null;
  const pairRows = composePairRows(pairs.map(p => ({killFirst: p.killFirst, a: p.a, b: p.b})));
  const firewallRows = composeFirewallRows(args['firewall-runs'] === '1', firewallOn, firewallBlocked, log.firewallRestore as any);
  const install = log.perUserInstall as any;
  const installRow: PackagedCase = {caseId: 'per-user-install', kind: 'HOST_OBSERVATION', status: !args.installer ? 'BLOCKED' : install?.A?.ok && install?.B?.ok && install.A.installerExitCode === 0 && install.B.installerExitCode === 0 ? 'PASS' : 'FAIL', detail: 'each temporary standard user installs the real per-user NSIS package itself (installer exit code 0) and its installed copy matches the packaged manifest; a failed install aborts the run instead of falling back to other resources', evidence: install ?? {installer: 'not supplied'}};
  const cleanupRow: PackagedCase = {caseId: 'temporary-accounts-removed', kind: 'HOST_OBSERVATION', status: (log.cleanup as any).accountsLeft === 0 && (log.cleanup as any).profilesLeft === 0 && (log.cleanup as any).runDirRemoved ? 'PASS' : 'FAIL', detail: 'both temporary standard accounts, their profiles and the run directory are deleted after the run', evidence: log.cleanup as Record<string, unknown>};
  const lifecycleRequested = args.lifecycle === '1';
  // With the lifecycle run, host composition replaces the descriptor-only restart-approval-revocation hold.
  const matrixRows = ((matrix?.cases ?? [{caseId: 'matrix-harness', kind: 'HOST_OBSERVATION', status: 'INCONCLUSIVE', detail: 'matrix output missing', evidence: {}}]) as PackagedCase[]).filter(row => !(lifecycleRequested && row.caseId === 'restart-approval-revocation'));
  const lifecycleRows: PackagedCase[] = lifecycleRequested ? requireLifecycleRows(lifecycle?.cases, String(log.lifecycleSkipped ?? 'lifecycle output missing')) : [];
  const cases: PackagedCase[] = [...matrixRows, ...lifecycleRows, ...pairRows, ...firewallRows, installRow, cleanupRow, trustedLayoutRemovedRow(args['trusted-layout'] === '1', log.trustedLayoutRemoval as any), syntheticAnchorRemovedRow(lifecycleRequested, log.syntheticAnchor)];
  const bindOk = !!bind && bind.inputs?.ok && bind.sourceBlobs?.every((blob: any) => blob.match) && bind.hostConfigBlob?.match && Array.isArray(bind.hostRuntimeBlobs) && bind.hostRuntimeBlobs.every((blob: any) => blob.match) && bind.rebuild?.matchesPackaged;
  const status = bindOk ? overallStatus(cases) : 'FAIL';
  const kinds: Record<string, number> = {}; for (const entry of cases) kinds[entry.kind] = (kinds[entry.kind] ?? 0) + 1;
  const artifact = {schemaVersion: 1, milestone: 'M03', proofKind: 'WINDOWS_APPCONTAINER_PACKAGED_LAUNCHER_NO_NETWORK', backendId: 'windows-appcontainer-v1', nativeTokenProof: true,
    candidateOnly: true, reviewerApproval: false, independentSecurityReview: 'ABSENT', operatorSourceLockApproval: 'ABSENT', activates: false, networkPolicy: 'none only; allowlist fails closed',
    status, generatedAt: now(), harness: {path: 'scripts/prove-windows-appcontainer-packaged.ts', gitBlobSha: gitBlobOf(await readFile(script)), runner: 'packaged resources/node/node.exe --experimental-transform-types'}, packagedBinding: bind, matrixRun: matrix ? {startedAt: matrix.startedAt, completedAt: matrix.completedAt, hostTokenContext: matrix.hostTokenContext, osRelease: matrix.osRelease, launcherSha256: matrix.launcherSha256, workloadNodeSha256: matrix.workloadNodeSha256} : null,
    pairRuns: pairs.map(p => ({killFirst: p.killFirst, A: p.a ? {hostTokenContext: p.a.hostTokenContext, long: p.a.long, error: p.a.error} : null, B: p.b ? {hostTokenContext: p.b.hostTokenContext, long: p.b.long, error: p.b.error} : null})),
    driver: log, rowKindCounts: kinds, statusCounts: cases.reduce((acc: Record<string, number>, entry) => { acc[entry.status] = (acc[entry.status] ?? 0) + 1; return acc; }, {}), cases};
  let text = JSON.stringify(artifact, null, 2);
  const userPath = new RegExp('C:(?:' + BS + BS + BS + BS + '|/)Users(?:' + BS + BS + BS + BS + '|/)[^' + BS + BS + '/"]+', 'gi');
  if (trustedDir) text = text.split(JSON.stringify(trustedDir).slice(1, -1)).join('<trusted-layout>').split(trustedDir.split(BS).join('/')).join('<trusted-layout>');
  text = text.replace(userPath, '<user-profile>').split(users.A).join('<std-user-A>').split(users.B).join('<std-user-B>').split(JSON.stringify(resources).slice(1, -1)).join('<packaged-resources>').split(resources.split(BS).join('/')).join('<packaged-resources>');
  await writeFile(args.out!, text + String.fromCharCode(10));
  console.log(JSON.stringify({status, statusCounts: artifact.statusCounts, cleanup: log.cleanup}));
}

const NETWORK_ROWS = ['dns-lookup', 'dns-resolve', 'dns-udp-direct', 'tcp-public', 'tcp-loopback', 'named-pipe-host'];
const NEGATIVE_ROWS = ['tcp-public', 'dns-udp-direct'];
/** Profiles-ON rows re-run the network rows with every firewall profile ON. Negative rows block the
 * control targets outbound and must turn into BLOCKED (CONTROL_UNREACHABLE), proving the control gates PASS. */
export function composeFirewallRows(requested: boolean, on: any, blocked: any, restore: any): PackagedCase[] {
  if (!requested) return [{caseId: 'firewall-profiles-on-run', kind: 'HOST_OBSERVATION', status: 'BLOCKED', detail: 'the profiles-ON and negative outbound-control runs were not requested', evidence: {}}];
  const allOn = (run: any) => Array.isArray(run?.hostTokenContext?.firewall?.profiles) && run.hostTokenContext.firewall.profiles.length >= 3 && run.hostTokenContext.firewall.profiles.every((entry: {state: string}) => entry.state === 'ON');
  const rows: PackagedCase[] = [{caseId: 'firewall-profiles-on-state', kind: 'HOST_OBSERVATION', status: allOn(on) && allOn(blocked) ? 'PASS' : on && blocked ? 'FAIL' : 'INCONCLUSIVE', detail: 'both extra runs observed every firewall profile ON', evidence: {on: on?.hostTokenContext?.firewall ?? null, blocked: blocked?.hostTokenContext?.firewall ?? null}}];
  for (const id of NETWORK_ROWS) {
    const row = on?.cases?.find((entry: PackagedCase) => entry.caseId === id);
    rows.push(row ? {...row, caseId: 'profiles-on-' + id, detail: 'firewall profiles ON: ' + row.detail} : {caseId: 'profiles-on-' + id, kind: 'WORKLOAD_EXECUTED', status: 'INCONCLUSIVE', detail: 'profiles-ON run produced no row', evidence: {}});
  }
  for (const id of NEGATIVE_ROWS) {
    const row = blocked?.cases?.find((entry: PackagedCase) => entry.caseId === id);
    const status: Status = !row ? 'INCONCLUSIVE' : row.status === 'BLOCKED' && row.evidence?.reason === 'CONTROL_UNREACHABLE' ? 'PASS' : row.status === 'PASS' ? 'FAIL' : 'INCONCLUSIVE';
    rows.push({caseId: 'negative-control-' + id, kind: 'HOST_OBSERVATION', status, detail: 'with an outbound block rule on the control target, the unconfined control fails and the row is BLOCKED (CONTROL_UNREACHABLE), not PASS', evidence: row ? {originalStatus: row.status, reason: row.evidence?.reason, control: row.evidence?.control, confined: row.evidence?.confined} : {}});
  }
  const restored = restore && restore.exitCode === 0 && restore.rulesLeft === 0;
  rows.push({caseId: 'firewall-state-restored', kind: 'HOST_OBSERVATION', status: restored ? 'PASS' : restore ? 'FAIL' : 'INCONCLUSIVE', detail: 'firewall profiles are restored to their prior state and every proof rule is removed', evidence: restore ?? {}});
  return rows;
}

function parseCli(argv: string[]) { const args: Record<string, string> = {}; for (let i = 1; i < argv.length; i += 2) args[argv[i]!.replace(/^--/, '')] = argv[i + 1] ?? ''; return {mode: argv[0] ?? '', args}; }
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.platform !== 'win32') throw Error('The packaged AppContainer proof requires win32.');
  const {mode, args} = parseCli(process.argv.slice(2));
  const modes: Record<string, (value: Record<string, string>) => Promise<void>> = {bind: bindMode, matrix: matrixMode, pair: pairMode, lifecycle: lifecycleMode, drive: driveMode};
  if (!modes[mode]) throw Error('usage: prove-windows-appcontainer-packaged.ts bind|matrix|pair|lifecycle|drive --resources <win-unpacked/resources> ...');
  modes[mode]!(args).catch(error => { console.error(error); process.exitCode = 1; });
}
