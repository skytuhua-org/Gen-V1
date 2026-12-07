import { expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { DESKTOP_CHANNELS } from '../packages/desktop-contract/index.ts';
import { clampQuickAskHeight, createQuickAskHost, quickAskConfigValid, quickAskContextValid, quickAskOpenTarget, toElectronAccelerator } from '../apps/desktop/quick-ask.ts';
import type { QuickAskContext, QuickAskConfig } from '../packages/desktop-contract/index.ts';

const emptyContext: QuickAskContext = { currentThreadId: null, currentThreadTitle: null, currentThreadSendable: false, currentProjectId: null, currentProjectName: null };
const sendableContext: QuickAskContext = { ...emptyContext, currentThreadId: 't1', currentThreadTitle: 'Work', currentThreadSendable: true };
const enabledConfig: QuickAskConfig = { enabled: true, shortcut: 'Alt+Space' };

const fakeWindow = () => {
  let visible = false, destroyed = false, bounds = { x: 0, y: 0, width: 640, height: 72 };
  const window = {
    isDestroyed: () => destroyed, isVisible: () => visible,
    show: () => { visible = true; }, hide: () => { visible = false; }, focus: () => {},
    setBounds: (next: typeof bounds) => { bounds = { ...next }; }, getBounds: () => ({ ...bounds }),
    destroy: () => { destroyed = true; visible = false; },
    webContents: {} as BrowserWindow['webContents'],
  } as unknown as BrowserWindow;
  return { window, bounds: () => bounds };
};

const makeHost = (over: Partial<Parameters<typeof createQuickAskHost>[0]> = {}) => {
  const created: ReturnType<typeof fakeWindow>[] = [], toWindow: unknown[][] = [], toMain: unknown[][] = [];
  const registered = new Map<string, () => void>(), writes: QuickAskConfig[] = [], selected: string[] = [];
  let focused = false;
  const host = createQuickAskHost({
    createWindow: async () => { const fake = fakeWindow(); created.push(fake); return { window: fake.window, webContents: fake.window.webContents }; },
    register: (accel, action) => { registered.set(accel, action); return true; },
    unregister: accel => { registered.delete(accel); },
    readCache: async () => null,
    writeCache: async config => { writes.push(config); },
    cursorArea: () => ({ x: 100, y: 50, width: 1920, height: 1040 }),
    sendToWindow: (channel, value) => { toWindow.push([channel, value]); },
    sendToMain: (channel, value) => { toMain.push([channel, value]); },
    mainFocused: () => focused,
    focusMainAndSelect: async threadId => { selected.push(threadId); },
    ...over,
  });
  return { host, created, toWindow, toMain, registered, writes, selected, focus: (value: boolean) => { focused = value; }, fire: async (accel = 'Alt+Space') => { registered.get(accel)!(); await new Promise(resolve => setImmediate(resolve)); } };
};

it('validates quick-ask payloads at the trust boundary', () => {
  expect(quickAskConfigValid({ enabled: true, shortcut: 'Alt+Space' })).toBe(true);
  expect(quickAskConfigValid({ enabled: 'yes', shortcut: 'Alt+Space' })).toBe(false);
  expect(quickAskConfigValid({ enabled: true, shortcut: '' })).toBe(false);
  expect(quickAskConfigValid({ enabled: true, shortcut: 'x'.repeat(81) })).toBe(false);
  expect(quickAskContextValid(sendableContext)).toBe(true);
  expect(quickAskContextValid({ ...emptyContext, extra: true })).toBe(false);
  expect(quickAskContextValid({ ...emptyContext, currentThreadSendable: 'yes' })).toBe(false);
});

it('targets the current thread only when the main window is focused and sendable', () => {
  expect(quickAskOpenTarget(sendableContext, true)).toBe('current');
  expect(quickAskOpenTarget(sendableContext, false)).toBe('new');
  expect(quickAskOpenTarget({ ...sendableContext, currentThreadSendable: false }, true)).toBe('new');
  expect(quickAskOpenTarget(emptyContext, true)).toBe('new');
});

it('maps canonical chords to Electron accelerators and rejects forbidden ones', () => {
  const table: [string, string | null][] = [
    ['Alt+Space', 'Alt+Space'], ['Ctrl+Shift+K', 'CommandOrControl+Shift+K'], ['F9', 'F9'],
    ['Ctrl+Alt+Space', 'CommandOrControl+Alt+Space'], ['Meta+Q', 'Super+Q'], ['Ctrl+F1', 'CommandOrControl+F1'],
    ['Alt+Comma', 'Alt+,'], ['Ctrl+Slash', 'CommandOrControl+/'], ['Ctrl+ArrowUp', 'CommandOrControl+Up'],
    ['Shift+A', null], ['Escape', null], ['Ctrl+Enter', null], ['A', null], ['F25', null], ['Ctrl+Tab', null], ['', null],
  ];
  for (const [chord, accelerator] of table) expect(toElectronAccelerator(chord), chord).toBe(accelerator);
});

it('reports invalid when the chord cannot register globally', () => {
  const { host, toMain, registered } = makeHost();
  expect(host.applyConfig({ enabled: true, shortcut: 'Shift+A' })).toBe('invalid');
  expect(registered.size).toBe(0);
  expect(toMain.at(-1)).toEqual([DESKTOP_CHANNELS.quickAskRegistration, 'invalid']);
  expect(host.applyConfig(enabledConfig)).toBe('ready');
});

it('clamps quick-ask height to the declared range', () => {
  expect(clampQuickAskHeight(72)).toBe(72); expect(clampQuickAskHeight(280)).toBe(280); expect(clampQuickAskHeight(160)).toBe(160);
  for (const value of [71, 281, 1.5, Number.NaN, '90']) expect(() => clampQuickAskHeight(value)).toThrow();
});

it('registers the accelerator and toggles the window without changing registration state', async () => {
  const { host, created, toWindow, toMain, registered, focus, fire } = makeHost();
  expect(host.applyConfig(enabledConfig)).toBe('ready');
  expect(registered.has('Alt+Space')).toBe(true);
  expect(toMain.at(-1)).toEqual([DESKTOP_CHANNELS.quickAskRegistration, 'ready']);
  host.setContext(sendableContext); focus(true);
  await fire();
  expect(created.length).toBe(1);
  expect(created[0].window.isVisible()).toBe(true);
  expect(created[0].bounds()).toEqual({ x: 740, y: 279, width: 640, height: 72 });
  expect(toWindow.at(-1)).toEqual([DESKTOP_CHANNELS.quickAskOpen, { ...sendableContext, target: 'current' }]);
  expect(toMain.filter(([, state]) => state !== 'ready')).toEqual([]);
  await fire();
  expect(created[0].window.isVisible()).toBe(false);
  expect(toMain.filter(([, state]) => state !== 'ready')).toEqual([]);
});

it('re-registers on config change, reports in-use on failure and releases on off', () => {
  const { host, registered } = makeHost({ register: vi.fn((accel: string, action: () => void) => { if (accel === 'Alt+Q') return false; return (registered.set(accel, action), true); }) });
  expect(host.applyConfig({ enabled: true, shortcut: 'Alt+Q' })).toBe('in-use');
  expect(host.applyConfig(enabledConfig)).toBe('ready');
  expect(registered.has('Alt+Q')).toBe(false);
  host.applyConfig({ enabled: false, shortcut: 'Alt+Space' });
  expect(host.registration()).toBe('off'); expect(registered.has('Alt+Space')).toBe(false);
});

it('keeps off authoritative when disabling while the window is visible', async () => {
  const { host, created, registered, fire } = makeHost();
  host.applyConfig(enabledConfig);
  await fire();
  expect(created[0].window.isVisible()).toBe(true);
  host.applyConfig({ enabled: false, shortcut: 'Alt+Space' });
  expect(host.registration()).toBe('off');
  expect(created[0].window.isVisible()).toBe(false);
  expect(registered.has('Alt+Space')).toBe(false);
});

it('reports in-use when the OS registration call throws', () => {
  const { host, registered } = makeHost({ register: () => { throw Error('occupied'); } });
  expect(host.applyConfig(enabledConfig)).toBe('in-use');
  expect(registered.size).toBe(0);
});

it('starts from a valid cached config and ignores missing or malformed cache', async () => {
  const enabled = makeHost({ readCache: async () => enabledConfig });
  await enabled.host.start();
  expect(enabled.registered.has('Alt+Space')).toBe(true);
  expect(enabled.host.registration()).toBe('ready');
  for (const cached of [null, { enabled: 'yes', shortcut: 'Alt+Space' }]) {
    const missing = makeHost({ readCache: async () => cached as never });
    await missing.host.start();
    expect(missing.registered.size).toBe(0); expect(missing.host.registration()).toBe('off');
  }
});

it('writes the cache on every configure', async () => {
  const { host, writes } = makeHost();
  host.applyConfig(enabledConfig);
  host.applyConfig({ enabled: false, shortcut: 'Alt+Space' });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  expect(writes).toEqual([enabledConfig, { enabled: false, shortcut: 'Alt+Space' }]);
});

it('stop unregisters the accelerator and destroys the window', async () => {
  const { host, created, registered, fire } = makeHost();
  host.applyConfig(enabledConfig);
  await fire();
  host.stop();
  expect(registered.size).toBe(0);
  expect(created[0].window.isDestroyed()).toBe(true);
});

it('clamps the width on a narrow display', async () => {
  const { host, created, fire } = makeHost({ cursorArea: () => ({ x: 0, y: 0, width: 600, height: 800 }) });
  host.applyConfig(enabledConfig);
  await fire();
  expect(created[0].bounds()).toEqual({ x: 16, y: 176, width: 568, height: 72 });
});

it('sent hides and focuses the main window on the sent thread', async () => {
  const { host, created, toMain, selected, fire } = makeHost();
  host.applyConfig(enabledConfig);
  await fire();
  await host.sent({ threadId: 'thread-9', target: 'new' });
  expect(selected).toEqual(['thread-9']);
  expect(toMain).not.toContainEqual([DESKTOP_CHANNELS.quickAskSent, { threadId: 'thread-9', target: 'new' }]);
  expect(created[0].window.isVisible()).toBe(false);
});

it.each(['disable', 'stop'])('discards a late opening after %s and coalesces a fresh retry', async action => {
  const pending: {signal: AbortSignal; finish: (created: ReturnType<typeof fakeWindow>) => void}[] = [];
  const { host, toWindow } = makeHost({
    createWindow: signal => new Promise(resolve => pending.push({
      signal, finish: ({window}) => resolve({window, webContents: window.webContents}),
    })),
  });
  host.applyConfig(enabledConfig);
  const first = host.trigger();
  if (action === 'stop') host.stop(); else host.applyConfig({...enabledConfig, enabled: false});
  expect(pending[0]!.signal.aborted).toBe(true);
  host.applyConfig(enabledConfig);
  const retry = host.trigger();
  const concurrent = host.trigger();
  expect(pending).toHaveLength(2);
  const stale = fakeWindow(), fresh = fakeWindow();
  pending[0]!.finish(stale);
  await first;
  expect(stale.window.isDestroyed()).toBe(true);
  expect(toWindow).toEqual([]);
  pending[1]!.finish(fresh);
  await Promise.all([retry, concurrent]);
  expect(fresh.window.isVisible()).toBe(true);
  expect(toWindow).toHaveLength(1);
});
