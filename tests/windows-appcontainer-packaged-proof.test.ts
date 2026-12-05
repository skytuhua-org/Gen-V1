import {describe, expect, it} from 'vitest';
import {existsSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {aceStateOf, assessDenial, assessNetwork, assessPreLaunch, assessSecretRefRefusal, classifyAttempt, classifyCustodyProblem, composeCustodyRows, composeFirewallRows, composeLifecycleRows, composePairRows, gitBlobOf, HOST_RUNTIME_SOURCES, hostRuntimeBlob, LIFECYCLE_CASE_IDS, overallStatus, overlapMs, packagedLayout, parseFirewallProfiles, requireLifecycleRows, syntheticAnchorRemovedRow, trustedLayoutRemovedRow} from '../scripts/prove-windows-appcontainer-packaged.ts';

const repo = resolve(import.meta.dirname, '..');
const error = (code: string) => ({outcome: 'ERROR', code});
const ok = {outcome: 'SUCCESS'};
const norm = (path: string) => path.split(String.fromCharCode(92)).join('/');

describe('packaged AppContainer proof classification', () => {
  it('separates explicit denial, no answer, other errors and missing probe output', () => {
    expect(classifyAttempt(error('EPERM'))).toBe('EXPLICIT_DENIAL');
    expect(classifyAttempt(error('EACCES'))).toBe('EXPLICIT_DENIAL');
    expect(classifyAttempt(error('PROBE_TIMEOUT'))).toBe('NO_ANSWER');
    expect(classifyAttempt(error('ETIMEDOUT'))).toBe('NO_ANSWER');
    expect(classifyAttempt(error('ECONNREFUSED'))).toBe('NETWORK_REFUSED');
    expect(classifyAttempt(error('EHOSTUNREACH'))).toBe('NETWORK_REFUSED');
    expect(classifyAttempt(error('ENOTFOUND'))).toBe('OTHER_ERROR');
    expect(classifyAttempt(ok)).toBe('SUCCESS');
    for (const missing of [null, undefined, {}, {outcome: 'NOT_ATTEMPTED'}]) expect(classifyAttempt(missing as never)).toBe('NO_PROBE');
  });
  it('never counts a timeout, harness failure or host effect as a file denial', () => {
    expect(assessDenial(error('EPERM'), false).status).toBe('PASS');
    expect(assessDenial(error('PROBE_TIMEOUT'), false).status).toBe('INCONCLUSIVE');
    expect(assessDenial(null, false).status).toBe('INCONCLUSIVE');
    expect(assessDenial(error('ENOENT'), false).status).toBe('INCONCLUSIVE');
    expect(assessDenial(error('EPERM'), true).status).toBe('FAIL');
    expect(assessDenial(ok, false).status).toBe('FAIL');
  });
  it('requires a successful unconfined control before a network denial can pass', () => {
    expect(assessNetwork(ok, error('EACCES'))).toMatchObject({status: 'PASS', denialEvidence: 'EXPLICIT_DENIAL'});
    expect(assessNetwork(ok, error('PROBE_TIMEOUT'))).toMatchObject({status: 'PASS', denialEvidence: 'NO_ANSWER_ONLY', reason: 'CONTROL_REACHED_CONFINED_NO_ANSWER'});
    expect(assessNetwork(error('PROBE_TIMEOUT'), error('PROBE_TIMEOUT'))).toMatchObject({status: 'BLOCKED', reason: 'CONTROL_UNREACHABLE'});
    expect(assessNetwork(error('ENOTFOUND'), error('EACCES'))).toMatchObject({status: 'BLOCKED'});
    expect(assessNetwork(ok, ok)).toMatchObject({status: 'FAIL', reason: 'CONFINED_REACHED_TARGET'});
    expect(assessNetwork(ok, null)).toMatchObject({status: 'INCONCLUSIVE', reason: 'CONFINED_PROBE_MISSING'});
    expect(assessNetwork(ok, error('ECONNREFUSED'))).toMatchObject({status: 'PASS', denialEvidence: 'EXPLICIT_NETWORK_REFUSAL'});
    for (const code of ['ENOTFOUND', 'ESERVFAIL', 'ECONNRESET', 'EAI_AGAIN']) expect(assessNetwork(ok, error(code)), code).toMatchObject({status: 'INCONCLUSIVE', reason: 'CONFINED_UNCLASSIFIED_ERROR'});
  });
  it('uses the host listener counter for loopback rows', () => {
    expect(assessNetwork(ok, error('PROBE_TIMEOUT'), {controlDelta: 1, confinedDelta: 0}).status).toBe('PASS');
    expect(assessNetwork(ok, error('PROBE_TIMEOUT'), {controlDelta: 0, confinedDelta: 0}).status).toBe('BLOCKED');
    expect(assessNetwork(ok, error('ECONNRESET'), {controlDelta: 1, confinedDelta: 1}).status).toBe('FAIL');
  });
  it('passes pre-launch refusals only with the expected code and zero workload launches', () => {
    expect(assessPreLaunch('CAPABILITY_DENIED', 'CAPABILITY_DENIED', false)).toBe('PASS');
    expect(assessPreLaunch('CAPABILITY_DENIED', 'CAPABILITY_DENIED', true)).toBe('FAIL');
    expect(assessPreLaunch('CLEANUP_FAILED', 'CAPABILITY_DENIED', false)).toBe('FAIL');
    expect(assessPreLaunch('', 'CAPABILITY_DENIED', false)).toBe('INCONCLUSIVE');
  });
  it('rolls up FAIL over INCONCLUSIVE over BLOCKED, and never reports PASS for an empty matrix', () => {
    expect(overallStatus([])).toBe('INCONCLUSIVE');
    expect(overallStatus([{status: 'PASS'}, {status: 'BLOCKED'}])).toBe('BLOCKED');
    expect(overallStatus([{status: 'BLOCKED'}, {status: 'INCONCLUSIVE'}])).toBe('INCONCLUSIVE');
    expect(overallStatus([{status: 'INCONCLUSIVE'}, {status: 'FAIL'}])).toBe('FAIL');
    expect(overallStatus([{status: 'PASS'}])).toBe('PASS');
  });
  it('records firewall profile state as observed and keeps unknown output UNKNOWN', () => {
    const lf = String.fromCharCode(10);
    const text = ['Domain Profile Settings:', '----', 'State                                 OFF', '', 'Private Profile Settings:', '----', 'State                                 ON', '', 'Public Profile Settings:', '----', 'State                                 Weird'].join(lf);
    expect(parseFirewallProfiles(text)).toEqual([{profile: 'Domain', state: 'OFF'}, {profile: 'Private', state: 'ON'}, {profile: 'Public', state: 'UNKNOWN'}]);
    expect(parseFirewallProfiles('access denied')).toEqual([]);
  });
});

describe('ACL state reads', () => {
  const sid = 'S-1-15-2-1-2-3-4-5-6-7';
  it('treats a failed or unreadable SDDL read as UNKNOWN, never as removed', () => {
    expect(aceStateOf('O:BAG:SYD:(A;OICI;FA;;;' + sid + ')', sid)).toBe('PRESENT');
    expect(aceStateOf('O:BAG:SYD:(A;OICI;FA;;;BA)', sid)).toBe('ABSENT');
    for (const value of [undefined, '', 'ERROR:Access is denied']) expect(aceStateOf(value, sid)).toBe('UNKNOWN');
    expect(aceStateOf('O:BAG:SYD:(A;;FA;;;BA)', '')).toBe('UNKNOWN');
  });
});

describe('packaged binding helpers', () => {
  it('computes git blob ids exactly like git', () => {
    expect(gitBlobOf(Buffer.from(''))).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
    expect(gitBlobOf(Buffer.from('hello' + String.fromCharCode(10)))).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  });
  it('resolves the electron-builder resources layout', () => {
    const layout = packagedLayout(join('C:', 'pkg', 'win-unpacked', 'resources'));
    expect(norm(layout.launcher).split('/').slice(-4)).toEqual(['host', 'packages', 'core', 'gen-appcontainer-launcher.exe']);
    expect(norm(layout.node).split('/').slice(-2)).toEqual(['node', 'node.exe']);
    expect(norm(layout.manifestPath)).toMatch(/host[/]docs[/]implementation[/]v3[/]m03-windows-appcontainer-packaged-inputs[.]json$/);
  });
  it('computes interval overlap for concurrent evidence', () => {
    expect(overlapMs({start: '2026-01-01T00:00:00Z', end: '2026-01-01T00:00:10Z'}, {start: '2026-01-01T00:00:05Z', end: '2026-01-01T00:00:20Z'})).toBe(5000);
    expect(overlapMs({start: '2026-01-01T00:00:00Z', end: '2026-01-01T00:00:01Z'}, {start: '2026-01-01T00:00:02Z', end: '2026-01-01T00:00:03Z'})).toBe(0);
    expect(overlapMs({start: 'x', end: 'y'}, {start: 'x', end: 'y'})).toBe(0);
  });
});

const side = (role: string, over: Record<string, unknown> = {}) => ({role, hostTokenContext: {integrityLevel: 'Medium', elevated: false, administratorsGroupMember: false}, long: {start: '2026-01-01T00:00:00Z', end: '2026-01-01T00:01:00Z'},
  crossUser: {peerGrantLiveDuringProbe: true, unconfinedControlRead: {class: 'SUCCESS'}, confinedRead: {class: 'EXPLICIT_DENIAL'}, confinedWrite: {class: 'EXPLICIT_DENIAL'}, crossWriteExists: false,
    peerStaging: {control: {class: 'SUCCESS'}, confined: {class: 'EXPLICIT_DENIAL'}}, peerProfile: {control: {class: 'EXPLICIT_DENIAL'}, confined: {class: 'EXPLICIT_DENIAL'}}}, ...over});
const killed = {first: true, rootAlive: false, childAlive: false, ownAceRemains: 'ABSENT', ownMappingExists: false};
const survived = {first: false, survivor: {peerKilledObserved: true, ownRootAlive: true, ownChildAlive: true, ownAceIntact: 'PRESENT', ownMappingIntact: true, peerSidAceInPeerRoot: 'ABSENT'}, after: {rootAlive: false, ownAceRemains: 'ABSENT', ownMappingExists: false}};

describe('concurrent two-user rows', () => {
  it('passes only with overlapping Medium standard-user runs, a reachable control and explicit denials', () => {
    const rows = composePairRows([{killFirst: 'A', a: side('A', {kill: killed}), b: side('B', {kill: survived})}]);
    expect(rows.map(row => `${row.caseId}:${row.status}`)).toEqual(['concurrent-overlap-kill-first-A:PASS', 'concurrent-second-user-read-A-kill-first-A:PASS', 'concurrent-second-user-staging-A-kill-first-A:PASS', 'concurrent-second-user-profile-A-kill-first-A:PASS', 'concurrent-second-user-write-A-kill-first-A:PASS', 'concurrent-second-user-read-B-kill-first-A:PASS', 'concurrent-second-user-staging-B-kill-first-A:PASS', 'concurrent-second-user-profile-B-kill-first-A:PASS', 'concurrent-second-user-write-B-kill-first-A:PASS', 'concurrent-kill-isolation-kill-first-A:PASS']);
  });
  it('fails or withholds PASS for sequential runs, admin tokens, reachable peers, failed controls and missing sides', () => {
    const late = side('B', {kill: survived, long: {start: '2026-01-01T00:02:00Z', end: '2026-01-01T00:03:00Z'}});
    expect(composePairRows([{killFirst: 'A', a: side('A', {kill: killed}), b: late}])[0]!.status).toBe('FAIL');
    const admin = side('B', {kill: survived, hostTokenContext: {integrityLevel: 'High', elevated: true, administratorsGroupMember: true}});
    expect(composePairRows([{killFirst: 'A', a: side('A', {kill: killed}), b: admin}])[0]!.status).toBe('FAIL');
    const leaked = side('A', {kill: killed, crossUser: {...side('A').crossUser, confinedRead: {class: 'SUCCESS'}}});
    expect(composePairRows([{killFirst: 'A', a: leaked, b: side('B', {kill: survived})}])[1]!.status).toBe('FAIL');
    const noControl = side('A', {kill: killed, crossUser: {...side('A').crossUser, unconfinedControlRead: {class: 'EXPLICIT_DENIAL'}}});
    expect(composePairRows([{killFirst: 'A', a: noControl, b: side('B', {kill: survived})}])[1]!.status).toBe('BLOCKED');
    const timeout = side('A', {kill: killed, crossUser: {...side('A').crossUser, confinedRead: {class: 'NO_ANSWER'}}});
    expect(composePairRows([{killFirst: 'A', a: timeout, b: side('B', {kill: survived})}])[1]!.status).toBe('INCONCLUSIVE');
    const rows = composePairRows([{killFirst: 'A', a: side('A', {kill: killed}), b: null}]);
    expect(rows.find(row => row.caseId.startsWith('concurrent-overlap'))!.status).toBe('INCONCLUSIVE');
    expect(rows.find(row => row.caseId.startsWith('concurrent-kill-isolation'))!.status).toBe('INCONCLUSIVE');
    expect(rows.find(row => row.caseId.startsWith('concurrent-second-user-profile-A'))!.evidence).toMatchObject({aclCeiling: true});
    const unknownAce = {...survived, survivor: {...survived.survivor, ownAceIntact: 'UNKNOWN'}};
    expect(composePairRows([{killFirst: 'A', a: side('A', {kill: {...killed, ownAceRemains: 'UNKNOWN'}}), b: side('B', {kill: unknownAce})}]).at(-1)!.status).toBe('FAIL');
    const stagingNoControl = side('A', {kill: killed, crossUser: {...side('A').crossUser, peerStaging: {control: {class: 'EXPLICIT_DENIAL'}, confined: {class: 'EXPLICIT_DENIAL'}}}});
    expect(composePairRows([{killFirst: 'A', a: stagingNoControl, b: side('B', {kill: survived})}]).find(row => row.caseId.startsWith('concurrent-second-user-staging-A'))!.status).toBe('BLOCKED');
    const brokenSurvivor = {...survived, survivor: {...survived.survivor, ownAceIntact: 'ABSENT'}};
    expect(composePairRows([{killFirst: 'A', a: side('A', {kill: killed}), b: side('B', {kill: brokenSurvivor})}]).at(-1)!.status).toBe('FAIL');
  });
});

const artifactPath = join(repo, 'docs', 'implementation', 'v3', 'm03-windows-appcontainer-packaged-proof.json');
describe.skipIf(!existsSync(artifactPath))('committed packaged-launcher candidate artifact', () => {
  const artifact = existsSync(artifactPath) ? JSON.parse(readFileSync(artifactPath, 'utf8')) : null;
  it('stays candidate-only and authorizes nothing', () => {
    expect(artifact).toMatchObject({proofKind: 'WINDOWS_APPCONTAINER_PACKAGED_LAUNCHER_NO_NETWORK', backendId: 'windows-appcontainer-v1', candidateOnly: true, reviewerApproval: false, independentSecurityReview: 'ABSENT', operatorSourceLockApproval: 'ABSENT', activates: false});
    expect(artifact.packagedBinding.inputs.authorizes).toBe(false);
  });
  it('records a status that is the roll-up of its rows and binds the packaged launcher to its source', () => {
    expect(artifact.status).toBe(overallStatus(artifact.cases));
    const binding = artifact.packagedBinding;
    expect(binding.sourceBlobs.every((blob: {match: boolean}) => blob.match)).toBe(true);
    expect(binding.rebuild.matchesPackaged).toBe(true);
    expect(binding.rebuild.sha256).toBe(binding.inputs.launcherSha256);
    expect(artifact.matrixRun.launcherSha256).toBe(binding.inputs.launcherSha256);
    expect(artifact.matrixRun.hostTokenContext).toMatchObject({integrityLevel: 'Medium', elevated: false, administratorsGroupMember: false});
  });
  it('is either produced by the current harness or documented as EVIDENCE_MISMATCH', () => {
    const current = gitBlobOf(readFileSync(join(repo, 'scripts', 'prove-windows-appcontainer-packaged.ts')));
    if (artifact.harness.gitBlobSha === current) return;
    const doc = readFileSync(join(repo, 'docs', 'implementation', 'v3', 'm03-windows-appcontainer-packaged-proof.md'), 'utf8');
    expect(doc).toContain('EVIDENCE_MISMATCH');
    expect(doc).toContain(artifact.harness.gitBlobSha);
  });
  it('keeps row kinds honest', () => {
    for (const row of artifact.cases) {
      if (row.kind === 'PRE_LAUNCH_REFUSAL' && row.status === 'PASS') expect(row.evidence.workloadLaunched, row.caseId).toBe(false);
      if (row.evidence?.denialEvidence !== undefined && row.status === 'PASS' && row.evidence.control !== undefined) expect(row.evidence.control, row.caseId).toBe('SUCCESS');
      if (row.kind === 'WORKLOAD_EXECUTED' && row.status === 'PASS' && row.evidence?.launched !== undefined) expect(row.evidence.launched, row.caseId).toBe(true);
    }
    expect(JSON.stringify(artifact)).not.toMatch(/C:[/]Users[/](?!<)/i);
  });
});

describe('firewall profile rows', () => {
  const fw = (state: string) => ({hostTokenContext: {firewall: {profiles: ['Domain', 'Private', 'Public'].map(profile => ({profile, state}))}}});
  const netRow = (caseId: string, status: string, reason: string) => ({caseId, kind: 'WORKLOAD_EXECUTED', status, detail: 'd', evidence: {reason, control: reason === 'CONTROL_UNREACHABLE' ? 'NO_ANSWER' : 'SUCCESS', confined: 'NO_ANSWER'}});
  const ids = ['dns-lookup', 'dns-resolve', 'dns-udp-direct', 'tcp-public', 'tcp-loopback', 'named-pipe-host'];
  it('is BLOCKED when the extra runs were not requested', () => {
    expect(composeFirewallRows(false, null, null, null)).toEqual([expect.objectContaining({caseId: 'firewall-profiles-on-run', status: 'BLOCKED'})]);
  });
  it('requires profiles ON, a BLOCKED negative control and a restored firewall', () => {
    const on = {...fw('ON'), cases: ids.map(id => netRow(id, 'PASS', 'CONTROL_REACHED_CONFINED_NO_ANSWER'))};
    const blocked = {...fw('ON'), cases: ids.map(id => ['tcp-public', 'dns-udp-direct'].includes(id) ? netRow(id, 'BLOCKED', 'CONTROL_UNREACHABLE') : netRow(id, 'PASS', 'x'))};
    const rows = composeFirewallRows(true, on, blocked, {exitCode: 0, rulesLeft: 0});
    expect(rows.every(row => row.status === 'PASS')).toBe(true);
    expect(rows.map(row => row.caseId)).toEqual(['firewall-profiles-on-state', ...ids.map(id => 'profiles-on-' + id), 'negative-control-tcp-public', 'negative-control-dns-udp-direct', 'firewall-state-restored']);
    const leaky = {...blocked, cases: blocked.cases.map(row => ({...row, status: 'PASS', evidence: {...row.evidence, reason: 'CONTROL_REACHED_CONFINED_NO_ANSWER'}}))};
    expect(composeFirewallRows(true, on, leaky, {exitCode: 0, rulesLeft: 0}).find(row => row.caseId === 'negative-control-tcp-public')!.status).toBe('FAIL');
    expect(composeFirewallRows(true, {...on, ...fw('OFF')}, blocked, {exitCode: 0, rulesLeft: 0})[0]!.status).toBe('FAIL');
    expect(composeFirewallRows(true, on, blocked, null).at(-1)!.status).toBe('INCONCLUSIVE');
    expect(composeFirewallRows(true, on, blocked, {exitCode: 0, rulesLeft: 1}).at(-1)!.status).toBe('FAIL');
  });
});

describe('install-custody rows (#3247 trusted layout)', () => {
  const status = (rows: {status: string}[]) => rows.map(row => row.status);
  const T = 'C:\\Program Files\\GenV1M03Proof-ab12\\resources', U = 'C:\\Users\\gm3a\\AppData\\Local\\Programs\\generative-harness-desktop\\resources';
  const launcherIn = (root: string) => `${root}\\host\\packages\\core\\gen-appcontainer-launcher.exe`;
  const denied = [{target: 'host', attempt: 'EXPLICIT_DENIAL' as const}, {target: 'node', attempt: 'EXPLICIT_DENIAL' as const}];
  const rows = (perUserProblem: string | null | undefined, extra: Record<string, unknown> = {}) => composeCustodyRows({moduleLoaded: true, trustedRoot: T, trustedProblem: null, perUserRoot: U, perUserModuleLoaded: true, perUserProblem, userWrites: denied, ...extra});
  it('classifies only owner, permission and reparse problems inside the install as custody violations', () => {
    expect(classifyCustodyProblem(`${launcherIn(U)} grants S-1-5-21-1-2-3-1001 rights beyond read.`, U)).toBe('CUSTODY_VIOLATION');
    expect(classifyCustodyProblem(`${U}\\host is not owned by SYSTEM, Administrators or TrustedInstaller.`, U)).toBe('CUSTODY_VIOLATION');
    expect(classifyCustodyProblem(`Module lookup folder ${U}\\host\\node_modules is a reparse point.`, U)).toBe('CUSTODY_VIOLATION');
    expect(classifyCustodyProblem(`${U.toUpperCase()} has a CREATOR OWNER ACE.`, U)).toBe('CUSTODY_VIOLATION');
    expect(classifyCustodyProblem(null, U)).toBe('NONE');
    for (const problem of ['Install custody could not be verified: PowerShell timed out.', `${launcherIn(U)} could not be described.`, `${launcherIn(U)} does not exist.`, 'C:\\Users\\gm3a grants S-1-5-21-1 rights beyond read.', `${U}-evil\\x grants S-1-1-0 rights beyond read.`, '', undefined])
      expect(classifyCustodyProblem(problem, U)).toBe('UNVERIFIED');
  });
  it('passes only when the trusted layout is accepted, the per-user install is refused for custody and every user write is denied', () => {
    expect(status(rows(`${launcherIn(U)} grants S-1-5-21-1-2-3-1001 rights beyond read.`))).toEqual(['PASS', 'PASS', 'PASS']);
  });
  it('fails a trusted-layout custody violation, an accepted per-user install and any successful user write', () => {
    expect(status(rows(null, {trustedProblem: `${T}\\host grants S-1-5-32-545 rights beyond read.`, userWrites: [...denied, {target: 'packages/core', attempt: 'SUCCESS'}]}))).toEqual(['FAIL', 'FAIL', 'FAIL']);
  });
  it('keeps describe and verify failures INCONCLUSIVE instead of PASS', () => {
    for (const problem of ['Install custody could not be verified: PowerShell timed out.', `${launcherIn(U)} could not be described.`, 'C:\\Users\\gm3a grants S-1-5-21-1 rights beyond read.'])
      expect(status(rows(problem))[1]).toBe('INCONCLUSIVE');
    expect(status(rows(undefined, {trustedProblem: `${launcherIn(T)} could not be described.`}))[0]).toBe('INCONCLUSIVE');
  });
  it('never turns a missing custody module, missing per-user install or missing write probe into PASS', () => {
    expect(status(composeCustodyRows({moduleLoaded: false, trustedRoot: T, userWrites: [{target: 'host', attempt: 'OTHER_ERROR'}]}))).toEqual(['BLOCKED', 'BLOCKED', 'INCONCLUSIVE']);
    expect(status(rows(undefined, {perUserRoot: undefined, userWrites: []}))).toEqual(['PASS', 'BLOCKED', 'INCONCLUSIVE']);
    expect(status(rows(`${launcherIn(U)} grants S-1-5-21-1 rights beyond read.`, {perUserModuleLoaded: false}))[1]).toBe('BLOCKED');
    expect(status(rows(undefined, {userWrites: [...denied, {target: 'dist/plugin-worker', attempt: 'NO_PROBE'}]}))[2]).toBe('INCONCLUSIVE');
  });
  it('records the trusted layout removal truthfully', () => {
    expect(trustedLayoutRemovedRow(false, undefined).status).toBe('BLOCKED');
    expect(trustedLayoutRemovedRow(true, {dirLeft: false}).status).toBe('PASS');
    expect(trustedLayoutRemovedRow(true, {dirLeft: true}).status).toBe('FAIL');
    expect(trustedLayoutRemovedRow(true, undefined).status).toBe('FAIL');
  });
});

describe('host runtime source binding (#3247/#3251)', () => {
  it('binds the custody and trusted-module-resolution sources', () => {
    expect(HOST_RUNTIME_SOURCES).toEqual(expect.arrayContaining(['packages/core/windows-appcontainer-install-custody.ts', 'packages/core/trusted-module-resolution.ts', 'packages/core/trusted-module-resolution-preload.ts', 'apps/server/host.ts']));
  });
  it('matches only identical blobs and records files absent from both sides', () => {
    expect(hostRuntimeBlob('a', 'x', 'x')).toMatchObject({present: true, match: true});
    expect(hostRuntimeBlob('a', 'x', 'y').match).toBe(false);
    expect(hostRuntimeBlob('a', null, 'y').match).toBe(false);
    expect(hostRuntimeBlob('a', 'x', null).match).toBe(false);
    expect(hostRuntimeBlob('a', null, null)).toMatchObject({present: false, match: true});
  });
});

describe('host-composition lifecycle rows (synthetic anchor)', () => {
  const held = (hold: string) => ({status: 'HELD', hold, stagedLaunches: 0});
  const live = {state: 'REVOKED', observedBy: 'poll' as const, latencyMs: 61_000, latched: true, outcome: 'CONFIRMED', longTerminated: true, nextLaunch: {launched: false, code: 'APPROVAL_LAPSED'}};
  const full = {absent: held('APPROVAL_RECORD_ABSENT'), unverified: held('APPROVAL_RECORD_UNVERIFIED'), verified: {status: 'COMPOSED', audit: 'RECORDED', stagedLaunches: 0, fenceState: 'CURRENT', launch: {launched: true}},
    statementRevocation: live, restart: {freshProcess: true, pids: [1, 2], replay: held('APPROVAL_RECORD_UNVERIFIED'), fresh: {status: 'COMPOSED', stagedLaunches: 0}}, anchorRemoval: {...live, state: 'UNKNOWN'},
    epochFloor: live, epochReplay: held('APPROVAL_RECORD_UNVERIFIED'), keyRevocation: live, keyReplay: held('APPROVAL_RECORD_UNVERIFIED'),
    ledger: {entries: 4, composed: 4, recorded: true, userWrite: 'EXPLICIT_DENIAL' as const}, stores: {files: 2, preservedAcrossRestart: true}};
  const byId = (rows: {caseId: string; status: string}[]) => Object.fromEntries(rows.map(row => [row.caseId, row.status]));
  it('passes every observed property with no always-BLOCKED diagnostic row, and labels everything synthetic', () => {
    const rows = composeLifecycleRows(full);
    expect(rows.map(row => row.caseId)).toEqual([...LIFECYCLE_CASE_IDS]);
    expect(rows.every(row => row.status === 'PASS')).toBe(true);
    expect(LIFECYCLE_CASE_IDS).not.toContain('cleanup-unknown-stays-fenced');
    for (const row of rows) expect(row.evidence).toMatchObject({synthetic: true, organizationalApproval: false});
  });
  it('fails a resurrected restart, a still-current or unlatched fence, a launch after lapse, a staged held composition and a writable ledger', () => {
    const rows = byId(composeLifecycleRows({...full, restart: {...full.restart, replay: {status: 'COMPOSED', stagedLaunches: 0}}, statementRevocation: {...live, state: 'CURRENT'}, epochFloor: {...live, latched: false}, keyRevocation: {...live, nextLaunch: {launched: true}}, absent: {...held('APPROVAL_RECORD_ABSENT'), stagedLaunches: 1}, ledger: {...full.ledger, userWrite: 'SUCCESS'}, stores: {files: 2, preservedAcrossRestart: false}}));
    expect([rows['restart-no-resurrection'], rows['live-statement-revocation'], rows['epoch-floor-revocation'], rows['key-revocation'], rows['approval-absent-no-launch'], rows['approval-ledger-recorded'], rows['stores-preserved-after-revocation']]).toEqual(Array(7).fill('FAIL'));
  });
  it('never passes an in-process restart, an explicit check instead of the poll, unconfirmed termination, an unrecorded ledger or a wrong hold', () => {
    const rows = byId(composeLifecycleRows({...full, restart: {...full.restart, freshProcess: false}, anchorRemoval: {...live, observedBy: 'none'}, epochFloor: {...live, outcome: 'UNKNOWN'}, ledger: {...full.ledger, recorded: false}, unverified: held('INSTALL_CUSTODY_UNTRUSTED'), verified: {...full.verified, audit: 'UNRECORDED'}}));
    expect([rows['restart-no-resurrection'], rows['anchor-removal-fences'], rows['epoch-floor-revocation'], rows['approval-ledger-recorded'], rows['approval-unverified-no-launch'], rows['approval-verified-launch']]).toEqual(Array(6).fill('INCONCLUSIVE'));
  });
  it('keeps steps that were not reached BLOCKED with the reason', () => {
    const blocked = composeLifecycleRows({blockedReason: 'EVIDENCE_MISMATCH', absent: held('APPROVAL_RECORD_ABSENT')});
    expect(blocked.filter(row => row.status === 'PASS').map(row => row.caseId)).toEqual(['approval-absent-no-launch']);
    expect(blocked.find(row => row.caseId === 'key-revocation')?.detail).toContain('EVIDENCE_MISMATCH');
  });
  it('requires every lifecycle row exactly once in the final artifact', () => {
    const rows = composeLifecycleRows(full);
    expect(requireLifecycleRows(rows, 'x')).toEqual(rows);
    const missing = requireLifecycleRows(rows.filter(row => row.caseId !== 'restart-no-resurrection'), 'phase 2 crashed');
    expect(missing.find(row => row.caseId === 'restart-no-resurrection')).toMatchObject({status: 'INCONCLUSIVE', detail: expect.stringContaining('phase 2 crashed')});
    expect(requireLifecycleRows(undefined, 'none').every(row => row.status === 'INCONCLUSIVE')).toBe(true);
    expect(requireLifecycleRows([...rows, rows[0]!], 'x')[0]!.status).toBe('INCONCLUSIVE');
  });
  it('records synthetic anchor, ledger and key removal truthfully', () => {
    expect(syntheticAnchorRemovedRow(false, undefined).status).toBe('BLOCKED');
    expect(syntheticAnchorRemovedRow(true, {removal: {anchor: 'False', ledgerLeft: false, keysRemoved: true}}).status).toBe('PASS');
    expect(syntheticAnchorRemovedRow(true, {removal: {anchor: 'True', ledgerLeft: false, keysRemoved: true}}).status).toBe('FAIL');
    expect(syntheticAnchorRemovedRow(true, {removal: {anchor: 'False', ledgerLeft: true, keysRemoved: true}}).status).toBe('FAIL');
    expect(syntheticAnchorRemovedRow(true, {removal: {anchor: 'NOHIVE', ledgerLeft: false, keysRemoved: true}}).status).toBe('INCONCLUSIVE');
    expect(syntheticAnchorRemovedRow(true, undefined).status).toBe('INCONCLUSIVE');
  });
});

describe('secretRefs refusal row', () => {
  it('passes only the SECRET_REFS_UNSUPPORTED refusal of the secretRefs launch next to a running control', () => {
    expect(assessSecretRefRefusal({launched: true}, {launched: false, errorCode: 'SECRET_REFS_UNSUPPORTED'})).toBe('PASS');
    expect(assessSecretRefRefusal({launched: true}, {launched: true, errorCode: ''})).toBe('FAIL');
    expect(assessSecretRefRefusal({launched: false}, {launched: false, errorCode: 'SECRET_REFS_UNSUPPORTED'})).toBe('INCONCLUSIVE');
    for (const errorCode of ['', 'UNSUPPORTED_BACKEND', 'INVALID_INPUT', 'VERIFICATION_BACKEND_FAILED', 'CLEANUP_FAILED', 'CANCELLED']) expect(assessSecretRefRefusal({launched: true}, {launched: false, errorCode})).toBe('INCONCLUSIVE');
  });
});
