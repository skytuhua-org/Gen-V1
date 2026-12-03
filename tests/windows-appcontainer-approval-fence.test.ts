import {describe, expect, it} from 'vitest';
import {createApprovalFence} from '../packages/core/windows-appcontainer-approval-fence.ts';
import type {ApprovalTrustAnchor} from '../packages/core/windows-appcontainer-approval-verifier.ts';

const NOT_AFTER = '2026-12-10T00:00:00.000Z';
const key = {keyId: 'security-review-v1', role: 'securityReview' as const, publicKeyHex: 'a'.repeat(64)};
const current = {statementId: '00000000-0000-4000-8000-000000000001', supersessionEpoch: 2, notAfter: NOT_AFTER, keys: [key]};
const available = (over: Partial<Extract<ApprovalTrustAnchor, {status: 'AVAILABLE'}>> = {}): ApprovalTrustAnchor => ({status: 'AVAILABLE', keys: [key], revokedStatementIds: [], revokedKeyIds: [], minimumEpoch: 1, ...over});
function manualTimers() {
  const timers: {fn: () => void; ms: number; cancelled: boolean}[] = [];
  return {timers, setTimer: (fn: () => void, ms: number) => { const t = {fn, ms, cancelled: false}; timers.push(t); return {cancel: () => { t.cancelled = true; }}; }};
}

describe('windows-appcontainer-v1 live approval fence', () => {
  it('uses the inclusive notAfter boundary and latches expiry', () => {
    let now = Date.parse(NOT_AFTER);
    const fence = createApprovalFence(current, async () => available(), {now: () => new Date(now), setTimer: manualTimers().setTimer});
    expect(() => fence.assertCurrent()).not.toThrow();
    now += 1;
    expect(() => fence.assertCurrent()).toThrow(expect.objectContaining({code: 'APPROVAL_LAPSED'}));
    now -= 10_000;
    expect(() => fence.assertCurrent()).toThrow(expect.objectContaining({code: 'APPROVAL_LAPSED'}));
    expect(fence.state).toEqual({state: 'REVOKED', reason: 'The statement expired.'});
  });

  it('latches statement revocation once, notifies every handler, and never revives', async () => {
    let anchor = available();
    const fence = createApprovalFence(current, async () => anchor, {now: () => new Date('2026-12-05T00:00:00Z'), setTimer: manualTimers().setTimer});
    const seen: string[] = [];
    fence.onLapse(lapse => seen.push(`a:${lapse.state}`));
    fence.onLapse(() => { throw new Error('handler failure is contained'); });
    expect(await fence.check()).toEqual({state: 'CURRENT'});
    anchor = available({revokedStatementIds: [current.statementId]});
    expect((await fence.check()).state).toBe('REVOKED');
    anchor = available();
    expect((await fence.check()).state).toBe('REVOKED');
    expect(() => fence.assertCurrent()).toThrow(expect.objectContaining({code: 'APPROVAL_LAPSED'}));
    fence.onLapse(lapse => seen.push(`late:${lapse.state}`));
    expect(seen).toEqual(['a:REVOKED', 'late:REVOKED']);
  });

  it.each([
    ['key revoked', available({revokedKeyIds: [key.keyId]}), 'REVOKED'],
    ['key removed', available({keys: []}), 'REVOKED'],
    ['epoch floor raised', available({minimumEpoch: 3}), 'REVOKED'],
    ['anchor unavailable', {status: 'UNAVAILABLE', reason: 'missing'} as ApprovalTrustAnchor, 'UNKNOWN'],
  ])('fails closed when the %s', async (_name, anchor, state) => {
    const fence = createApprovalFence(current, async () => anchor, {now: () => new Date('2026-12-05T00:00:00Z'), setTimer: manualTimers().setTimer});
    expect((await fence.check()).state).toBe(state);
    expect(() => fence.assertCurrent()).toThrow(expect.objectContaining({code: 'APPROVAL_LAPSED'}));
  });

  it('treats reader failure and a read timeout as UNKNOWN', async () => {
    const failing = createApprovalFence(current, async () => { throw new Error('boom'); }, {now: () => new Date('2026-12-05T00:00:00Z'), setTimer: manualTimers().setTimer});
    expect((await failing.check()).state).toBe('UNKNOWN');
    const t = manualTimers();
    const hanging = createApprovalFence(current, () => new Promise<never>(() => {}), {now: () => new Date('2026-12-05T00:00:00Z'), setTimer: t.setTimer, readTimeoutMs: 5});
    const pending = hanging.check();
    t.timers.find(timer => timer.ms === 5)!.fn();
    expect((await pending).state).toBe('UNKNOWN');
  });

  it('never overlaps anchor reads', async () => {
    let reads = 0, release!: (anchor: ApprovalTrustAnchor) => void;
    const fence = createApprovalFence(current, () => { reads++; return new Promise(resolve => { release = resolve; }); }, {now: () => new Date('2026-12-05T00:00:00Z'), setTimer: manualTimers().setTimer});
    const a = fence.check(), b = fence.check();
    expect(reads).toBe(1);
    release(available());
    expect(await a).toEqual({state: 'CURRENT'});
    expect(await b).toEqual({state: 'CURRENT'});
    const c = fence.check();
    expect(reads).toBe(2);
    release(available());
    expect(await c).toEqual({state: 'CURRENT'});
  });

  it('arms the expiry timer in bounded chunks and stops on stop()', () => {
    const t = manualTimers();
    let now = Date.parse('2026-12-01T00:00:00Z');
    const fence = createApprovalFence(current, async () => available(), {now: () => new Date(now), setTimer: t.setTimer, maxTimerMs: 3_600_000, intervalMs: 60_000});
    fence.start();
    const expiry = () => t.timers.filter(timer => timer.ms !== 60_000 && !timer.cancelled);
    expect(expiry()[0]!.ms).toBe(3_600_000);
    now = Date.parse(NOT_AFTER) + 1;
    expiry()[0]!.fn();
    expect(fence.state.state).toBe('REVOKED');
    expect(t.timers.every(timer => timer.cancelled || timer.ms === 3_600_000)).toBe(true);
    fence.stop();
  });
});
