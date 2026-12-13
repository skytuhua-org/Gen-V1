import { afterEach, expect, it, vi } from 'vitest';
import { workspaceEvents } from '../apps/desktop/workspace-events';
import {
  DESKTOP_WORKSPACE_EVENT_BYTE_LIMIT,
  parseDesktopWorkspaceChange,
  type DesktopWorkspaceChange,
} from '../packages/desktop-contract/index.ts';
import type { WorkspaceEvent } from '../packages/contracts/index.ts';
import { subscribe } from '../apps/web/src/api.ts';

function makeEvent(seq: number, type = 'message.created', threadId: string | null = 't1'): WorkspaceEvent {
  return { seq, id: `evt-${seq}`, type, threadId, payload: { text: `msg-${seq}` }, occurredAt: '2026-12-13T00:00:00.000Z' };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('relays only the highest complete sequence per decoded chunk', async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { headers: { 'Set-Cookie': 'harness_session=abcd; HttpOnly' } }))
    .mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
  vi.stubGlobal('fetch', fetch);
  const notify = vi.fn(), relay = workspaceEvents('http://127.0.0.1:4317', notify);
  const encoder = new TextEncoder();
  try {
    await expect.poll(() => relay.state().connected).toBe(true);
    stream.enqueue(encoder.encode('id: 1\nevent: workspace\ndata: {}\n\nid: 2\nevent: workspace\ndata: {}\n\nid: 3'));
    await expect.poll(() => relay.state().sequence).toBe(2);
    expect(notify.mock.calls.map(([value]) => value)).toEqual([
      { connected: true, sequence: 0 },
      { connected: true, sequence: 2 },
    ]);
    stream.enqueue(encoder.encode('\nevent: workspace\ndata: {}\n\nid: 2\n\n'));
    await expect.poll(() => relay.state().sequence).toBe(3);
    expect(notify.mock.calls.at(-1)?.[0]).toEqual({ connected: true, sequence: 3 });
  } finally { await relay.close(); }
  expect(notify.mock.calls.at(-1)?.[0]).toEqual({ connected: false, sequence: 3 });
});

it('keeps consuming workspace events when one notification throws', async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { headers: { 'Set-Cookie': 'harness_session=abcd; HttpOnly' } }))
    .mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
  vi.stubGlobal('fetch', fetch);
  const notify = vi.fn().mockImplementationOnce(() => { throw new Error('Renderer closed'); });
  const relay = workspaceEvents('http://127.0.0.1:4317', notify);
  try {
    await expect.poll(() => notify.mock.calls.length).toBeGreaterThan(0);
    expect(relay.state().connected).toBe(true);
    stream.enqueue(new TextEncoder().encode('id: 7\nevent: workspace\ndata: {}\n\n'));
    await expect.poll(() => relay.state().sequence).toBe(7);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally { await relay.close(); }
});


it('backs off after an event-stream connection repeatedly closes without data', async () => {
  vi.useFakeTimers();
  let bootstraps = 0;
  const mockFetch = vi.fn(async (url: string) => {
    if (url.endsWith('/api/bootstrap')) {
      bootstraps++;
      return new Response(null, { headers: { 'Set-Cookie': 'harness_session=abcd; HttpOnly' } });
    }
    return new Response(new ReadableStream({ start(controller) { controller.close(); } }), {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  vi.stubGlobal('fetch', mockFetch);
  const relay = workspaceEvents('http://127.0.0.1:4317', () => {});
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(bootstraps).toBe(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(bootstraps).toBe(2);
    await vi.advanceTimersByTimeAsync(250);
    expect(bootstraps).toBe(2);
    await vi.advanceTimersByTimeAsync(250);
    expect(bootstraps).toBe(3);
    await vi.advanceTimersByTimeAsync(999);
    expect(bootstraps).toBe(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(bootstraps).toBe(4);
  } finally { await relay.close(); }
});

it('forwards validated incremental WorkspaceEvent payloads across split chunks and ignores duplicates', async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { headers: { 'Set-Cookie': 'harness_session=abcd; HttpOnly' } }))
    .mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
  vi.stubGlobal('fetch', fetch);
  const notify = vi.fn<(change: DesktopWorkspaceChange) => void>();
  const relay = workspaceEvents('http://127.0.0.1:4317', notify);
  const encoder = new TextEncoder();
  const ev1 = makeEvent(1), ev2 = makeEvent(2);
  try {
    await expect.poll(() => relay.state().connected).toBe(true);
    const frame2 = `id: 2\nevent: workspace\ndata: ${JSON.stringify(ev2)}\n\n`;
    const splitAt = Math.floor(frame2.length / 2);
    stream.enqueue(encoder.encode(`id: 1\nevent: workspace\ndata: ${JSON.stringify(ev1)}\n\n${frame2.slice(0, splitAt)}`));
    await expect.poll(() => relay.state().sequence).toBe(1);
    stream.enqueue(encoder.encode(`${frame2.slice(splitAt)}id: 1\nevent: workspace\ndata: ${JSON.stringify(ev1)}\n\n`));
    await expect.poll(() => relay.state().sequence).toBe(2);
    expect(notify.mock.calls.map(([value]) => value)).toEqual([
      { connected: true, sequence: 0 },
      { connected: true, sequence: 1, event: ev1 },
      { connected: true, sequence: 2, event: ev2 },
    ]);
  } finally { await relay.close(); }
});

it('downgrades oversized or malformed SSE payloads to sequence-only gap signals without leaking payload', async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { headers: { 'Set-Cookie': 'harness_session=abcd; HttpOnly' } }))
    .mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
  vi.stubGlobal('fetch', fetch);
  const notify = vi.fn<(change: DesktopWorkspaceChange) => void>();
  const relay = workspaceEvents('http://127.0.0.1:4317', notify);
  const encoder = new TextEncoder();
  const oversized = { ...makeEvent(1), payload: { blob: 'x'.repeat(DESKTOP_WORKSPACE_EVENT_BYTE_LIMIT + 1024) } };
  try {
    await expect.poll(() => relay.state().connected).toBe(true);
    stream.enqueue(encoder.encode(`id: 1\nevent: workspace\ndata: ${JSON.stringify(oversized)}\n\n`));
    await expect.poll(() => relay.state().sequence).toBe(1);
    stream.enqueue(encoder.encode('id: 2\nevent: workspace\ndata: {not-json\n\n'));
    await expect.poll(() => relay.state().sequence).toBe(2);
    expect(notify.mock.calls.map(([value]) => value)).toEqual([
      { connected: true, sequence: 0 },
      { connected: true, sequence: 1 },
      { connected: true, sequence: 2 },
    ]);
  } finally { await relay.close(); }
});

it('rejects untrusted DesktopWorkspaceChange shapes at the preload contract boundary', () => {
  const valid = makeEvent(5);
  expect(parseDesktopWorkspaceChange({ connected: true, sequence: 5, event: valid })).toEqual({ connected: true, sequence: 5, event: valid });
  expect(parseDesktopWorkspaceChange({ connected: true, sequence: 5, gap: true })).toEqual({ connected: true, sequence: 5, gap: true });
  expect(parseDesktopWorkspaceChange({ connected: true, sequence: 5, event: valid, gap: true })).toBeNull();
  expect(parseDesktopWorkspaceChange({ connected: true, sequence: 6, event: valid })).toBeNull();
  expect(parseDesktopWorkspaceChange({ connected: true, sequence: 5, extra: true })).toBeNull();
  expect(parseDesktopWorkspaceChange({ connected: true, sequence: 5, event: { ...valid, extra: 1 } })).toBeNull();
  expect(parseDesktopWorkspaceChange({ connected: true, sequence: 5, event: { ...valid, payload: 'x'.repeat(DESKTOP_WORKSPACE_EVENT_BYTE_LIMIT + 100) } })).toBeNull();
});

it('delivers contiguous deltas to two windows with zero per-event refresh and coalesces gap/reconnect resyncs', async () => {
  const listeners = new Set<(change: DesktopWorkspaceChange) => void>();
  const fanOut = (change: DesktopWorkspaceChange) => {
    const validated = parseDesktopWorkspaceChange(change);
    if (!validated) return;
    for (const listener of listeners) listener(validated);
  };
  vi.stubGlobal('window', {
    harnessDesktop: {
      onWorkspaceChanged: (listener: (change: DesktopWorkspaceChange) => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    },
  });

  const acceptA = vi.fn(), onlineA = vi.fn(), refreshA = vi.fn(async () => {});
  const acceptB = vi.fn(), onlineB = vi.fn(), refreshB = vi.fn(async () => {});
  const unsubA = subscribe(0, acceptA, onlineA, refreshA);
  const unsubB = subscribe(0, acceptB, onlineB, refreshB);
  try {
    // Wait for initial mount resync to settle, then clear counts to measure steady-state event delivery.
    await expect.poll(() => refreshA.mock.calls.length).toBe(1);
    await expect.poll(() => refreshB.mock.calls.length).toBe(1);
    refreshA.mockClear();
    refreshB.mockClear();

    // Contiguous deltas: accept count equals event count, refresh count is zero.
    fanOut({ connected: true, sequence: 1, event: makeEvent(1) });
    fanOut({ connected: true, sequence: 2, event: makeEvent(2) });
    fanOut({ connected: true, sequence: 2, event: makeEvent(2) }); // duplicate ignored
    expect(acceptA).toHaveBeenCalledTimes(2);
    expect(acceptB).toHaveBeenCalledTimes(2);
    expect(refreshA).not.toHaveBeenCalled();
    expect(refreshB).not.toHaveBeenCalled();

    // Gap (seq 5 skips 3,4): triggers one coalesced refresh per window.
    let resolveGapA!: () => void;
    refreshA.mockImplementationOnce(() => new Promise<void>(resolve => { resolveGapA = resolve; }));
    fanOut({ connected: true, sequence: 5, event: makeEvent(5) });
    expect(refreshA).toHaveBeenCalledTimes(1);
    expect(refreshB).toHaveBeenCalledTimes(1);
    resolveGapA();
    await Promise.resolve();

    // Disconnect then reconnect triggers resync.
    refreshA.mockClear();
    fanOut({ connected: false, sequence: 5 });
    expect(onlineA).toHaveBeenLastCalledWith(false);
    expect(refreshA).not.toHaveBeenCalled();
    fanOut({ connected: true, sequence: 5 });
    expect(refreshA).toHaveBeenCalledTimes(1);
  } finally {
    unsubA();
    unsubB();
  }
});
