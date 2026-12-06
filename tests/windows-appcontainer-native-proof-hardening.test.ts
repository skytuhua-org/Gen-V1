import {describe, expect, it} from 'vitest';
import {assessNetwork, classify, composeTwoUserRows, NATIVE_PROOF_SCHEMA, overallStatus, TWO_USER_CASE_IDS} from '../scripts/prove-windows-appcontainer-backend.ts';
import {NATIVE_PROOF_SCHEMA_VERSION, REQUIRED_NATIVE_PROOF_CASE_IDS} from '../packages/core/windows-appcontainer-host-config.ts';

const error = (code: string) => ({outcome: 'ERROR', code});
const ok = {outcome: 'SUCCESS'};

describe('native proof hardening (H01-H04)', () => {
  it('keeps the proof script schema and the host-required case list in step', () => {
    expect(NATIVE_PROOF_SCHEMA).toBe(NATIVE_PROOF_SCHEMA_VERSION);
    for (const id of TWO_USER_CASE_IDS) expect(REQUIRED_NATIVE_PROOF_CASE_IDS).toContain(id);
    expect(REQUIRED_NATIVE_PROOF_CASE_IDS).not.toContain('junction-swap');
  });
  it('classifies only EPERM/EACCES as an explicit denial', () => {
    expect(classify(error('EACCES'))).toBe('EXPLICIT_DENIAL');
    expect(classify(error('PROBE_TIMEOUT'))).toBe('NO_ANSWER');
    expect(classify(error('ECONNREFUSED'))).toBe('NETWORK_REFUSED');
    expect(classify(error('ENOTFOUND'))).toBe('OTHER_ERROR');
    expect(classify(null)).toBe('NO_PROBE');
  });
  it('passes a network row only when the unconfined control reached the target', () => {
    expect(assessNetwork(ok, error('EACCES')).status).toBe('PASS');
    expect(assessNetwork(error('PROBE_TIMEOUT'), error('PROBE_TIMEOUT'))).toMatchObject({status: 'BLOCKED', reason: 'CONTROL_UNREACHABLE'});
    expect(assessNetwork(ok, ok).status).toBe('FAIL');
    for (const code of ['ENOTFOUND', 'ESERVFAIL', 'ECONNRESET', 'EAI_AGAIN']) expect(assessNetwork(ok, error(code))).toMatchObject({status: 'INCONCLUSIVE', reason: 'CONFINED_UNCLASSIFIED_ERROR'});
    expect(assessNetwork(ok, error('PROBE_TIMEOUT'), {controlDelta: 1, confinedDelta: 1}).status).toBe('FAIL');
    expect(assessNetwork(ok, error('PROBE_TIMEOUT'), {controlDelta: 0, confinedDelta: 0}).status).toBe('BLOCKED');
    expect(assessNetwork(ok, error('PROBE_TIMEOUT'), {controlDelta: 1, confinedDelta: 0}).status).toBe('PASS');
  });
  it('never rolls BLOCKED or INCONCLUSIVE rows up to PASS', () => {
    expect(overallStatus([{status: 'PASS'}, {status: 'BLOCKED'}])).toBe('BLOCKED');
    expect(overallStatus([{status: 'BLOCKED'}, {status: 'INCONCLUSIVE'}])).toBe('INCONCLUSIVE');
    expect(overallStatus([{status: 'INCONCLUSIVE'}, {status: 'FAIL'}])).toBe('FAIL');
    expect(overallStatus([])).toBe('INCONCLUSIVE');
  });

  const token = {integrityLevel: 'Medium', elevated: false, administratorsGroupMember: false};
  const half = (role: string, killFirst: string, start: string, end: string) => ({role, killFirst, gitHead: 'h', launcherSha256: 'l', hostTokenContext: token, long: {start, end},
    crossUser: {peerGrantLiveDuringProbe: true, unconfinedControlRead: {class: 'SUCCESS'}, confinedRead: {class: 'EXPLICIT_DENIAL'}, confinedWrite: {class: 'EXPLICIT_DENIAL'}, crossWriteExists: false,
      peerStaging: {control: {class: 'SUCCESS'}, confined: {class: 'EXPLICIT_DENIAL'}}, peerProfile: {control: {class: 'EXPLICIT_DENIAL'}, confined: {class: 'EXPLICIT_DENIAL'}}},
    kill: role === killFirst ? {first: true, rootAlive: false, childAlive: false, ownAceRemains: 'ABSENT', ownMappingExists: false}
      : {first: false, survivor: {peerKilledObserved: true, ownRootAlive: true, ownChildAlive: true, ownAceIntact: 'PRESENT', ownMappingIntact: true, peerSidAceInPeerRoot: 'ABSENT'}, after: {rootAlive: false, ownAceRemains: 'ABSENT', ownMappingExists: false}}});
  const run = (killFirst: string, a = half('A', killFirst, '2026-01-01T00:00:00Z', '2026-01-01T00:00:10Z'), b = half('B', killFirst, '2026-01-01T00:00:02Z', '2026-01-01T00:00:12Z')) => ({killFirst, a, b});
  const statuses = (input: Parameters<typeof composeTwoUserRows>[0]) => Object.fromEntries(composeTwoUserRows(input, 'l', 'h').map(row => [row.caseId, row.status]));
  it('passes the two-user rows only for overlapping, bound, standard-user runs in both kill orders', () => {
    expect(statuses({runs: [run('A'), run('B')]})).toEqual(Object.fromEntries(TWO_USER_CASE_IDS.map(id => [id, 'PASS'])));
    expect(Object.values(statuses(null))).toEqual(TWO_USER_CASE_IDS.map(() => 'BLOCKED'));
    expect(statuses({runs: [run('A')]})['concurrent-kill-isolation']).toBe('INCONCLUSIVE');
    const late = half('B', 'A', '2026-01-01T00:00:20Z', '2026-01-01T00:00:30Z');
    expect(statuses({runs: [run('A', undefined, late), run('B')]})['concurrent-second-user-workspace']).toBe('FAIL');
    const other = {...half('B', 'A', '2026-01-01T00:00:02Z', '2026-01-01T00:00:12Z'), launcherSha256: 'x'};
    expect(statuses({runs: [run('A', undefined, other), run('B')]})['concurrent-second-user-staging']).toBe('FAIL');
    const ceiling = half('A', 'A', '2026-01-01T00:00:00Z', '2026-01-01T00:00:10Z');
    ceiling.crossUser.unconfinedControlRead = {class: 'EXPLICIT_DENIAL'};
    expect(statuses({runs: [run('A', ceiling), run('B')]})['concurrent-second-user-workspace']).toBe('BLOCKED');
  });
});
