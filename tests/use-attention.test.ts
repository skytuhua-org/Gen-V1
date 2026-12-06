import {afterEach, beforeEach, expect, it, vi} from 'vitest';

vi.mock('react', () => ({
  useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
}));

const timeoutMessage = 'The inbox is not responding. Try again.';
const bootstrap = () => Response.json({csrfToken: 'fixture'});
const snapshot = (sequence: number) => Response.json({items: [], unread: 0, sequence});

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('times out a stalled read-state write, aborts it, and allows a fresh retry', async () => {
  const signals: (AbortSignal | null | undefined)[] = [];
  vi.stubGlobal('fetch', vi.fn((path: string, init?: RequestInit) => {
    if (path === '/api/bootstrap') return Promise.resolve(bootstrap());
    if (path === '/api/attention') return Promise.resolve(snapshot(1));
    signals.push(init?.signal);
    return signals.length === 1 ? new Promise<Response>(() => {}) : Promise.resolve(Response.json({}));
  }));
  const {useAttention} = await import('../apps/web/src/useAttention');
  const attention = useAttention(false);
  let error: string | undefined;
  const attempt = attention.markRead('fixture-item').catch(cause => { error = cause.message; });
  await vi.advanceTimersByTimeAsync(14_999);
  expect(signals).toHaveLength(1);
  expect(error).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(error).toBe(timeoutMessage);
  expect(signals[0]?.aborted).toBe(true);
  await attempt;
  await expect(attention.markRead('fixture-item')).resolves.toBeUndefined();
  expect(signals).toHaveLength(2);
  expect(signals[1]?.aborted).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it('times out a stalled snapshot refresh, aborts it, and recovers on retry', async () => {
  const signals: (AbortSignal | null | undefined)[] = [];
  vi.stubGlobal('fetch', vi.fn((path: string, init?: RequestInit) => {
    if (path === '/api/bootstrap') return Promise.resolve(bootstrap());
    signals.push(init?.signal);
    return signals.length === 1 ? new Promise<Response>(() => {}) : Promise.resolve(snapshot(2));
  }));
  const {useAttention} = await import('../apps/web/src/useAttention');
  const attention = useAttention(false);
  const first = attention.refresh();
  await vi.advanceTimersByTimeAsync(14_999);
  expect(useAttention(false).error).toBe('');
  await vi.advanceTimersByTimeAsync(1);
  expect(useAttention(false).error).toBe(timeoutMessage);
  expect(signals[0]?.aborted).toBe(true);
  await expect(first).resolves.toBeUndefined();
  await expect(attention.refresh()).resolves.toBeUndefined();
  expect(useAttention(false)).toMatchObject({sequence: 2, error: ''});
  expect(vi.getTimerCount()).toBe(0);
});

it('rejects malformed inbox envelopes without replacing the last good state', async () => {
  let malformed = false;
  vi.stubGlobal('fetch', vi.fn((path: string) => {
    if (path === '/api/bootstrap') return Promise.resolve(bootstrap());
    return Promise.resolve(malformed ? Response.json({items: [], unread: 1, sequence: 3, foreign: true}) : snapshot(2));
  }));
  const {useAttention} = await import('../apps/web/src/useAttention');
  await expect(useAttention(false).refresh()).resolves.toBeUndefined();
  expect(useAttention(false)).toMatchObject({sequence: 2, error: ''});
  malformed = true;
  await expect(useAttention(false).refresh()).resolves.toBeUndefined();
  expect(useAttention(false)).toMatchObject({sequence: 2, unread: 0, error: 'The Inbox response is invalid.'});
  expect(vi.getTimerCount()).toBe(0);
});
