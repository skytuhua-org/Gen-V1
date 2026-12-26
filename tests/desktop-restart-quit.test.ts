import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SpawnOptions } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { DESKTOP_CHANNELS as channels } from '../packages/desktop-contract/index.ts';
import { LOGIN_ITEM_ARG } from '../apps/desktop/login-item.ts';
import { deferred } from './fixtures/deferred.ts';

const desktop = vi.hoisted(() => ({
  shortcut: vi.fn(), appOn: vi.fn(), appExit: vi.fn(), handle: vi.fn(), loaded: vi.fn(),
  blockers: new Set<number>(), powerStarts: 0,
  spawn: vi.fn(), events: vi.fn(), proxy: vi.fn(), attentionStop: vi.fn(), signInLaunch: vi.fn(), signInTeardown: vi.fn(),
}));
vi.mock('node:child_process', async original => ({
  ...await original<typeof import('node:child_process')>(), spawn: desktop.spawn,
}));
vi.mock('../apps/desktop/workspace-events.ts', () => ({ workspaceEvents: desktop.events }));
vi.mock('../apps/desktop/browser-proxy.ts', () => ({ createBrowserProxy: desktop.proxy }));
vi.mock('../apps/desktop/attention-popups.ts', () => ({
  createAttentionPopups: () => ({ start() {}, stop: desktop.attentionStop }),
}));
vi.mock('../apps/desktop/auth-launcher.ts', async original => ({
  ...await original<typeof import('../apps/desktop/auth-launcher.ts')>(),
  launchDesktopSignIn: desktop.signInLaunch,
  teardownOrphanedSignIn: desktop.signInTeardown,
}));

class FixtureWindow extends EventEmitter {
  private static nextId = 0;
  private destroyed = false;
  private visible = false;
  readonly initialBounds: { x: number; y: number; width: number; height: number };
  private bounds: FixtureWindow['initialBounds'];
  constructor(options: { x: number; y: number; width: number; height: number }) {
    super();
    this.initialBounds = { x: options.x, y: options.y, width: options.width, height: options.height };
    this.bounds = { ...this.initialBounds };
  }
  readonly contentView = { addChildView() {}, removeChildView() {} };
  readonly closeRequest = deferred<string>();
  readonly messages: Array<{ channel: string; value: unknown }> = [];
  readonly webContents = Object.assign(new EventEmitter(), {
    id: ++FixtureWindow.nextId, mainFrame: { url: '' }, getURL: () => this.webContents.mainFrame.url,
    send: (channel: string, value: unknown) => {
      this.messages.push({ channel, value });
      if (channel === channels.closeRequest && typeof value === 'string') this.closeRequest.resolve(value);
    },
    setWindowOpenHandler() {},
    getZoomFactor: () => 1, setZoomFactor() {},
    session: Object.assign(new EventEmitter(), { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} }),
  });
  async loadURL(url: string) {
    this.webContents.mainFrame.url = url;
    desktop.loaded(this);
  }
  isDestroyed() { return this.destroyed; }
  isMinimized() { return false; }
  restore() {}
  showInactive() { this.visible = true; }
  isMaximized() { return false; }
  isFullScreen() { return false; }
  isAlwaysOnTop() { return false; }
  getNormalBounds() { return { ...this.bounds }; }
  getBounds() { return this.getNormalBounds(); }
  moveTo(bounds: FixtureWindow['initialBounds']) {
    if (process.platform === 'win32' || process.platform === 'darwin') this.emit('will-move', {}, bounds);
    this.bounds = { ...bounds };
    this.emit('move');
  }
  getContentSize() { return [900, 700]; }
  setAlwaysOnTop() {}
  setBounds(bounds: FixtureWindow['initialBounds']) { this.bounds = bounds; }
  static getFocusedWindow() { return null; }
  focus() {}
  isVisible() { return this.visible; }
  show() { this.visible = true; }
  hide() { this.visible = false; }
  destroy() { this.destroyed = true; this.emit('closed'); }
}

class FixtureView {
  private destroyed = false;
  readonly webContents = Object.assign(new EventEmitter(), {
    setWebRTCIPHandlingPolicy() {}, setWindowOpenHandler() {}, async loadURL() {}, focus() {},
    isDestroyed: () => this.destroyed,
    close: () => { this.destroyed = true; },
  });
  setBounds() {}
}

vi.mock('electron', () => {
  const display = { id: 1, workArea: { x: 0, y: 0, width: 1024, height: 768 }, scaleFactor: 1 };
  const browserSession = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
    setSpellCheckerEnabled() {}, setSpellCheckerLanguages() {}, addWordToSpellCheckerDictionary() {},
    availableSpellCheckerLanguages: ['en-US'],
    webRequest: { onBeforeRequest() {} },
    async setProxy() {}, async closeAllConnections() {},
  });
  return {
    app: {
      setName() {}, getPath: () => process.env.HARNESS_DESKTOP_TEST_DATA_DIR, setPath() {},
      commandLine: { appendSwitch() {} }, requestSingleInstanceLock: () => true,
      on: desktop.appOn, whenReady: async () => {}, exit: desktop.appExit,
    },
    BrowserWindow: FixtureWindow, ipcMain: { handle: desktop.handle }, powerMonitor: { on() {} },
    powerSaveBlocker: {
      start: (type: string) => { expect(type).toBe('prevent-app-suspension'); const id = ++desktop.powerStarts; desktop.blockers.add(id); return id; },
      isStarted: (id: number) => desktop.blockers.has(id), stop: (id: number) => { desktop.blockers.delete(id); },
    },
    globalShortcut: { register: desktop.shortcut, unregister() {} },
    screen: { getDisplayNearestPoint: () => display, getCursorScreenPoint: () => ({x: 0, y: 0}), getAllDisplays: () => [display], getPrimaryDisplay: () => display, on() {} },
    Menu: { setApplicationMenu() {}, buildFromTemplate() {} },
    nativeImage: { createFromDataURL: () => ({ addRepresentation() {} }) },
    Tray: class { on() {} setToolTip() {} setContextMenu() {} destroy() {} },
    WebContentsView: FixtureView, session: { fromPartition: () => browserSession }, dialog: {}, shell: {},
  };
});

class Sidecar extends EventEmitter {
  connected = true;
  exitCode: number | null = null;
  signalCode = null;
  failNextLayoutSave = false;
  holdNextLayoutSave = false;
  releaseLayoutSave: (() => void) | undefined;
  readonly layoutSaves: unknown[] = [];
  readonly shutdown = deferred();
  constructor(readonly pid: number, readonly token: string) { super(); }
  send(message: { type: string; token: string; requestId?: string; layout?: unknown }) {
    if (message.type === 'harness.shutdown') { this.shutdown.resolve(); return; }
    if (message.type === 'harness.layout.save') {
      this.layoutSaves.push(message.layout);
      const fail = this.failNextLayoutSave;
      this.failNextLayoutSave = false;
      if (this.holdNextLayoutSave) {
        this.holdNextLayoutSave = false;
        this.releaseLayoutSave = () => queueMicrotask(() => this.emit('message', { ...message, type: 'harness.layout.saved', idle: true }));
        return;
      }
      queueMicrotask(() => this.emit('message', { ...message, type: 'harness.layout.saved', ...(fail ? { error: 'injected host layout save failure' } : { idle: true }) }));
      return;
    }
    queueMicrotask(() => this.emit('message', { ...message, type: message.type + '.result', idle: true, ...(message.type === 'harness.power.read' ? { tasks: 1, schedules: 0, keepAwakeTasks: true, keepAwakeSchedules: false } : {}) }));
  }
  finishShutdown() {
    this.emit('message', { type: 'harness.stopped', token: this.token });
    this.stop(0);
  }
  stop(code: number) { this.exitCode = code; this.connected = false; this.emit('exit', code, null); }
}

let directory: string | undefined;
afterEach(async () => {
  desktop.blockers.clear(); desktop.powerStarts = 0;
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.resetModules(); vi.resetAllMocks();
  if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  directory = undefined;
});

async function flushMicrotasks(turns = 10) {
  for (let index = 0; index < turns; index++) await Promise.resolve();
}

function closeRequests(window: FixtureWindow) {
  return window.messages.filter(message => message.channel === channels.closeRequest).map(message => String(message.value));
}

async function launch(nativeLayout?: unknown, reuseDirectory?: string) {
  directory = reuseDirectory ?? await mkdtemp(join(tmpdir(), 'gen-restart-quit-'));
  vi.stubEnv('HARNESS_DESKTOP_TEST_DATA_DIR', directory);
  vi.stubEnv('HARNESS_DESKTOP_NODE_PATH', process.execPath);
  vi.stubEnv('HARNESS_DESKTOP_PORT', '4357');
  vi.stubEnv('HARNESS_DESKTOP_WIDGET_PORT', '4358');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const loaded = deferred<FixtureWindow>();
  const exited = deferred<number>();
  const relayClosing = deferred();
  const relayClosed = deferred();
  const proxyClosing = deferred();
  const proxyClosed = deferred();
  const sidecars: Sidecar[] = [];
  const windows: FixtureWindow[] = [];
  desktop.loaded.mockImplementation((window: FixtureWindow) => {
    windows.push(window);
    loaded.resolve(window);
  });
  desktop.appExit.mockImplementation(exited.resolve);
  desktop.events.mockImplementation(() => ({ close: async () => {} }));
  desktop.events.mockImplementationOnce(() => ({ close: () => {
    relayClosing.resolve();
    return relayClosed.promise;
  } }));
  desktop.proxy.mockResolvedValue({ port: 4359, close: () => {
    proxyClosing.resolve();
    return proxyClosed.promise;
  } });
  desktop.spawn.mockImplementation((_file: string, _args: string[], options: SpawnOptions) => {
    const child = new Sidecar(100 + sidecars.length, options.env!.HARNESS_DESKTOP_LAUNCH_TOKEN!);
    sidecars.push(child);
    queueMicrotask(() => child.emit('message', { type: 'harness.ready', token: child.token, pid: child.pid, origin: 'http://127.0.0.1:4357', ...(nativeLayout === undefined ? {} : { nativeLayout }) }));
    return child;
  });
  await import('../apps/desktop/main.ts');
  const window = await loaded.promise;
  function invoke(channel: string, value?: unknown, target = window) {
    const handler = desktop.handle.mock.calls.find(([name]) => name === channel)?.[1];
    if (!handler) throw Error('Desktop IPC handler was not registered');
    const sender = target.webContents;
    return handler({ sender, senderFrame: sender.mainFrame }, value) as Promise<unknown>;
  }
  await invoke(channels.ready);
  function startQuit() {
    const handler = desktop.appOn.mock.calls.find(([event]) => event === 'before-quit')?.[1];
    if (!handler) throw Error('Desktop quit handler was not registered');
    handler({ preventDefault() {} });
  }
  async function beginQuit() {
    startQuit();
    const requestId = await window.closeRequest.promise;
    await invoke(channels.closeAnswer, { requestId, allow: true });
  }
  return {
    sidecars, window, windows, invoke, startQuit, beginQuit, flushMicrotasks, exited: exited.promise,
    relayClosing: relayClosing.promise, closeRelay: () => relayClosed.resolve(),
    openBrowser: () => invoke(channels.browser, { type: 'open' }),
    proxyClosing: proxyClosing.promise, closeProxy: () => proxyClosed.resolve(),
  };
}

async function eventually(assertion: () => void | Promise<void>) {
  await vi.waitFor(assertion, { timeout: 1500, interval: 10 });
}

function persistenceWindow() {
  return new Promise(resolve => setTimeout(resolve, 250));
}

it('resumes host layout persistence after a transient save failure', async () => {
  const fixture = await launch();
  vi.useRealTimers();
  const sidecar = fixture.sidecars[0]!;
  const lastState = () => fixture.window.messages.filter(({ channel }) => channel === channels.state).at(-1)?.value as { layoutError?: string };
  fixture.window.moveTo({ x: 10, y: 10, width: 800, height: 600 });
  await eventually(() => expect(sidecar.layoutSaves.length).toBeGreaterThan(0));
  const initialSaves = sidecar.layoutSaves.length;

  sidecar.failNextLayoutSave = true;
  fixture.window.moveTo({ x: 24, y: 24, width: 800, height: 600 });
  await eventually(() => {
    expect(sidecar.layoutSaves).toHaveLength(initialSaves + 1);
    expect(lastState().layoutError).toContain('Workspace layout could not be saved');
  });

  sidecar.failNextLayoutSave = true;
  fixture.window.moveTo({ x: 40, y: 32, width: 810, height: 610 });
  await eventually(() => {
    expect(sidecar.layoutSaves).toHaveLength(initialSaves + 2);
    expect(lastState().layoutError).toContain('Workspace layout could not be saved');
  });

  fixture.window.moveTo({ x: 64, y: 48, width: 820, height: 620 });
  await eventually(() => {
    expect(sidecar.layoutSaves).toHaveLength(initialSaves + 3);
    const lastLayout = sidecar.layoutSaves.at(-1) as { windows: { bounds: { x: number } }[] };
    expect(lastLayout.windows[0]?.bounds.x).toBe(64);
    expect(lastState().layoutError).toBeUndefined();
  });

  const reopenedLayout = sidecar.layoutSaves.at(-1);
  const reusedDirectory = directory!;
  vi.resetModules();
  vi.clearAllMocks();
  const reopened = await launch(reopenedLayout, reusedDirectory);
  expect(reopened.window.initialBounds.x).toBe(64);
});

it('preserves prior window visibility in the host layout after a hidden login launch', async () => {
  const hiddenDirectory = await mkdtemp(join(tmpdir(), 'gen-hidden-login-'));
  await writeFile(join(hiddenDirectory, 'desktop-windows.json'), JSON.stringify({
    version: 1,
    startHiddenAtLogin: true,
    windows: [{ surface: { kind: 'main' }, bounds: { x: 32, y: 32, width: 800, height: 600 }, open: true, visible: true }],
  }), 'utf8');
  const argv = process.argv;
  process.argv = [...argv, LOGIN_ITEM_ARG];
  try {
    const fixture = await launch(undefined, hiddenDirectory);
    vi.useRealTimers();
    const sidecar = fixture.sidecars[0]!;
    await eventually(() => expect(sidecar.layoutSaves.length).toBeGreaterThan(0));
    const layout = sidecar.layoutSaves.at(-1) as { windows: { visible?: boolean }[] };
    expect(layout.windows[0]?.visible).toBe(true);

    const list = await fixture.invoke(channels.list) as { id: string }[];
    const savesBeforeHide = sidecar.layoutSaves.length;
    await fixture.invoke(channels.control, { windowId: list[0]!.id, type: 'visibility', visible: true });
    await fixture.invoke(channels.control, { windowId: list[0]!.id, type: 'visibility', visible: false });
    await eventually(() => expect(sidecar.layoutSaves.length).toBeGreaterThan(savesBeforeHide));
    const hiddenLayout = sidecar.layoutSaves.at(-1) as { windows: { visible?: boolean }[] };
    expect(hiddenLayout.windows[0]?.visible).toBe(false);
  } finally {
    process.argv = argv;
  }
});

it('stops auxiliary attention popups when the last workspace window closes', async () => {
  const fixture = await launch();
  await fixture.flushMicrotasks();
  fixture.window.destroy();
  await fixture.flushMicrotasks();
  expect(desktop.attentionStop).toHaveBeenCalledTimes(1);
});

it('keeps newer geometry behind an older in-flight host save', async () => {
  const fixture = await launch();
  vi.useRealTimers();
  const sidecar = fixture.sidecars[0]!;
  fixture.window.moveTo({ x: 10, y: 10, width: 800, height: 600 });
  await eventually(() => expect(sidecar.layoutSaves.length).toBeGreaterThan(0));
  const initialSaves = sidecar.layoutSaves.length;

  sidecar.holdNextLayoutSave = true;
  fixture.window.moveTo({ x: 24, y: 24, width: 800, height: 600 });
  await eventually(() => expect(sidecar.layoutSaves).toHaveLength(initialSaves + 1));

  fixture.window.moveTo({ x: 64, y: 48, width: 820, height: 620 });
  await persistenceWindow();
  expect(sidecar.layoutSaves).toHaveLength(initialSaves + 1);

  sidecar.releaseLayoutSave!();
  await eventually(() => {
    expect(sidecar.layoutSaves).toHaveLength(initialSaves + 2);
    const lastLayout = sidecar.layoutSaves.at(-1) as { windows: { bounds: { x: number } }[] };
    expect(lastLayout.windows[0]?.bounds.x).toBe(64);
  });
});

it('does not overwrite invalid saved host layout silently', async () => {
  const fixture = await launch({ version: 1, windows: 'invalid' });
  vi.useRealTimers();
  const sidecar = fixture.sidecars[0]!;

  fixture.window.moveTo({ x: 96, y: 72, width: 820, height: 620 });
  await eventually(async () => {
    const backup = JSON.parse(await readFile(join(directory!, 'desktop-windows.json'), 'utf8')) as { windows: { bounds: { x: number } }[] };
    expect(backup.windows[0]?.bounds.x).toBe(96);
  });

  await persistenceWindow();
  expect(sidecar.layoutSaves).toHaveLength(0);
  const errored = fixture.window.messages.map(({ channel, value }) => channel === channels.state ? value : undefined).find(value => value && typeof value === 'object' && 'layoutError' in value) as { layoutError?: string };
  expect(errored.layoutError).toContain('saved host workspace layout is invalid');
});

it('does not leave a scheduled replacement running after desktop quit', async () => {
  const fixture = await launch();
  await fixture.openBrowser();
  await vi.advanceTimersByTimeAsync(500);
  expect(desktop.blockers.size).toBe(1);
  fixture.closeRelay();
  fixture.sidecars[0]!.stop(1);
  expect(desktop.blockers.size).toBe(0);
  await fixture.beginQuit();
  // Proxy cleanup runs after sidecar shutdown has selected and settled its child.
  await fixture.proxyClosing;

  await vi.advanceTimersByTimeAsync(700);
  fixture.closeProxy();
  await expect(fixture.exited).resolves.toBe(0);
  expect(fixture.sidecars.filter(child => child.connected)).toHaveLength(0);
  expect(fixture.sidecars).toHaveLength(1);
});

it('stops an in-flight replacement without activating its relay during quit', async () => {
  const fixture = await launch();
  await vi.advanceTimersByTimeAsync(500);
  expect(desktop.blockers.size).toBe(1);
  fixture.sidecars[0]!.emit('disconnect');
  expect(desktop.blockers.size).toBe(0);
  fixture.sidecars[0]!.stop(1);
  await vi.advanceTimersByTimeAsync(700);
  await fixture.relayClosing;
  const replacement = fixture.sidecars[1]!;

  await fixture.beginQuit();
  await replacement.shutdown.promise;
  fixture.closeRelay();
  await vi.advanceTimersByTimeAsync(0);
  replacement.finishShutdown();
  await expect(fixture.exited).resolves.toBe(0);
  expect(replacement.exitCode).toBe(0);
  expect(desktop.events).toHaveBeenCalledOnce();
});

it('activates a replacement outside shutdown and later stops it on quit', async () => {
  const fixture = await launch();
  fixture.sidecars[0]!.stop(1);
  await vi.advanceTimersByTimeAsync(700);
  await fixture.relayClosing;
  fixture.closeRelay();
  await vi.advanceTimersByTimeAsync(0);
  const replacement = fixture.sidecars[1]!;
  expect(desktop.events).toHaveBeenCalledTimes(2);

  await fixture.beginQuit();
  await replacement.shutdown.promise;
  replacement.finishShutdown();
  await expect(fixture.exited).resolves.toBe(0);
  expect(replacement.exitCode).toBe(0);
});

async function answerClose(fixture: Awaited<ReturnType<typeof launch>>, window: FixtureWindow, allow: boolean, requestId = closeRequests(window).at(-1)) {
  if (!requestId) throw Error('The test window has no close request');
  await fixture.invoke(channels.closeAnswer, { requestId, allow }, window);
}

async function finishQuit(fixture: Awaited<ReturnType<typeof launch>>) {
  await fixture.flushMicrotasks();
  await fixture.sidecars[0]!.shutdown.promise;
  fixture.sidecars[0]!.finishShutdown();
  await expect(fixture.exited).resolves.toBe(0);
}

function closeCancelled(window: FixtureWindow) {
  return window.messages.some(message => message.channel === channels.state && typeof message.value === 'object' && message.value !== null && (message.value as { closeCancelled?: boolean }).closeCancelled === true);
}

it('opens only the main window on upgrade while ignoring and retaining saved detached window records', async () => {
  const upgradeDirectory = await mkdtemp(join(tmpdir(), 'gen-upgrade-windows-'));
  const legacyEntries = [
    { surface: { kind: 'thread', threadId: 'thread-kept-1' }, bounds: { x: 40, y: 40, width: 900, height: 700 }, open: true, visible: true, alwaysOnTop: false },
    { surface: { kind: 'artifact', threadId: 'thread-kept-1', artifactId: 'artifact-1' }, bounds: { x: 60, y: 60, width: 640, height: 480 }, open: true, visible: true, alwaysOnTop: false },
    { surface: { kind: 'plan', threadId: 'thread-kept-1' }, bounds: { x: 80, y: 80, width: 430, height: 720 }, open: true, visible: true, alwaysOnTop: false },
    { surface: { kind: 'usage', threadId: 'thread-kept-1' }, bounds: { x: 90, y: 90, width: 430, height: 720 }, open: true, visible: true, alwaysOnTop: false },
    { surface: { kind: 'agent', threadId: 'thread-kept-1', agentId: 'agent-1' }, bounds: { x: 100, y: 100, width: 430, height: 720 }, open: true, visible: true, alwaysOnTop: false },
    { surface: { kind: 'navigation' }, bounds: { x: 110, y: 110, width: 430, height: 720 }, open: true, visible: true, alwaysOnTop: false },
    { surface: { kind: 'workspace', threadId: 'thread-kept-1', tab: 'files' }, bounds: { x: 120, y: 120, width: 800, height: 600 }, open: true, visible: true, alwaysOnTop: false },
    { surface: { kind: 'plugin', pluginId: 'example-plugin', scopeId: 'scope-1', surfaceId: 'view-1' }, bounds: { x: 130, y: 130, width: 430, height: 720 }, open: true, visible: true, alwaysOnTop: false },
    { surface: { kind: 'browser', browserId: 'legacy-standalone-browser' }, bounds: { x: 140, y: 140, width: 900, height: 700 }, open: true, visible: true, alwaysOnTop: false },
    { surface: { kind: 'quick-ask' }, bounds: { x: 150, y: 150, width: 640, height: 72 }, open: true, visible: false, alwaysOnTop: true },
  ];
  await writeFile(join(upgradeDirectory, 'desktop-windows.json'), JSON.stringify({
    version: 1,
    startHiddenAtLogin: false,
    windows: [
      { surface: { kind: 'main' }, bounds: { x: 52, y: 44, width: 960, height: 700 }, open: true, visible: true, alwaysOnTop: false, dockedBrowserId: 'docked-main-browser' },
      ...legacyEntries,
    ],
  }), 'utf8');
  const legacyHostEntries = [
    { surface: { kind: 'thread', threadId: 'thread-kept-1' }, bounds: { x: 40, y: 40, width: 900, height: 700 }, visible: true, alwaysOnTop: false },
    { surface: { kind: 'plan', threadId: 'thread-kept-1' }, bounds: { x: 80, y: 80, width: 430, height: 720 }, visible: true, alwaysOnTop: false },
    { surface: { kind: 'plugin', pluginId: 'example-plugin', scopeId: 'scope-1', surfaceId: 'view-1' }, bounds: { x: 130, y: 130, width: 430, height: 720 }, visible: true, alwaysOnTop: false },
  ];
  const hostLayout = {
    version: 1,
    windows: [
      { surface: { kind: 'main' }, bounds: { x: 52, y: 44, width: 960, height: 700 }, visible: true, alwaysOnTop: false, dockedBrowserId: 'docked-main-browser' },
      ...legacyHostEntries,
    ],
  };

  const fixture = await launch(hostLayout, upgradeDirectory);
  vi.useRealTimers();
  const sidecar = fixture.sidecars[0]!;
  expect(fixture.windows).toHaveLength(1);
  expect(fixture.window.initialBounds).toMatchObject({ x: 52, y: 44 });
  const listed = await fixture.invoke(channels.list) as Array<{ surface: { kind: string } }>;
  expect(listed.map(item => item.surface)).toEqual([{ kind: 'main' }]);
  await eventually(async () => {
    const context = await fixture.invoke(channels.context) as { layoutError?: string; dockedBrowser?: { browserId: string } };
    expect(context.layoutError).toBeUndefined();
    expect(context.dockedBrowser?.browserId).toBe('docked-main-browser');
  });

  fixture.window.moveTo({ x: 70, y: 60, width: 960, height: 700 });
  await eventually(async () => {
    const persisted = JSON.parse(await readFile(join(upgradeDirectory, 'desktop-windows.json'), 'utf8')) as { windows: unknown[] };
    expect(persisted.windows).toHaveLength(legacyEntries.length + 1);
    for (const entry of legacyEntries) expect(persisted.windows).toContainEqual(entry);
    expect(sidecar.layoutSaves.length).toBeGreaterThan(0);
    const savedHost = sidecar.layoutSaves.at(-1) as { windows: Array<{ surface: { kind: string }; bounds: { x: number } }> };
    expect(savedHost.windows).toHaveLength(legacyHostEntries.length + 1);
    expect(savedHost.windows[0]).toMatchObject({ surface: { kind: 'main' }, bounds: { x: 70 } });
    for (const entry of legacyHostEntries) expect(savedHost.windows).toContainEqual(entry);
  });
});

it('waits for the main window draft flush before finishing quit', async () => {
  const fixture = await launch();
  fixture.closeRelay();
  const started = Date.now();
  fixture.startQuit();
  await fixture.flushMicrotasks();
  await vi.advanceTimersByTimeAsync(0);
  await fixture.flushMicrotasks();
  expect(closeRequests(fixture.window)).toHaveLength(1);

  await vi.advanceTimersByTimeAsync(5_000);
  expect(desktop.appExit).not.toHaveBeenCalled();
  await answerClose(fixture, fixture.window, true);
  await finishQuit(fixture);
  expect(Date.now() - started).toBe(5_000);
  expect(fixture.window.isDestroyed()).toBe(true);
});

it('bounds an unresponsive main window close attempt without forcing it closed', async () => {
  const fixture = await launch();
  fixture.closeRelay();
  fixture.startQuit();
  await fixture.flushMicrotasks();
  expect(closeRequests(fixture.window)).toHaveLength(1);

  await vi.advanceTimersByTimeAsync(14_999);
  expect(desktop.appExit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await fixture.flushMicrotasks();
  expect(desktop.appExit).not.toHaveBeenCalled();
  expect(fixture.window.isDestroyed()).toBe(false);
  expect(closeCancelled(fixture.window)).toBe(true);
});

it('keeps the main window open after a veto and rejects stale approvals on a later retry', async () => {
  const fixture = await launch();
  fixture.closeRelay();
  fixture.startQuit();
  await fixture.flushMicrotasks();
  const stale = closeRequests(fixture.window)[0]!;
  await answerClose(fixture, fixture.window, false, stale);
  await fixture.flushMicrotasks();

  expect(desktop.appExit).not.toHaveBeenCalled();
  expect(fixture.window.isDestroyed()).toBe(false);
  expect(closeCancelled(fixture.window)).toBe(true);

  fixture.startQuit();
  await fixture.flushMicrotasks();
  const requests = closeRequests(fixture.window);
  expect(requests).toHaveLength(2);
  expect(requests[1]).not.toBe(stale);
  await expect(fixture.invoke(channels.closeAnswer, { requestId: stale, allow: true }, fixture.window)).rejects.toThrow('Stale close acknowledgment');
  await answerClose(fixture, fixture.window, true, requests[1]);
  await finishQuit(fixture);
});


it('restores the main window from the tray', async () => {
  const templates = vi.spyOn((await import('electron')).Menu, 'buildFromTemplate');
  const fixture = await launch();
  const main = fixture.window;
  const items = templates.mock.calls.flatMap(([items]) => items);
  const restoreWorkspace = items.find(item => item.label === 'Restore Workspace')!.click as () => void;

  let minimized = true;
  vi.spyOn(main, 'isMinimized').mockImplementation(() => minimized);
  vi.spyOn(main, 'restore').mockImplementation(() => { minimized = false; });
  const focus = vi.spyOn(main, 'focus');
  main.hide();
  restoreWorkspace();
  await flushMicrotasks();
  expect(main.isVisible()).toBe(true);
  expect(minimized).toBe(false);
  expect(focus).toHaveBeenCalledOnce();

  main.destroy();
  restoreWorkspace();
  await flushMicrotasks();
  const recreated = fixture.windows.at(-1)!;
  expect(recreated).not.toBe(main);
  await fixture.invoke(channels.ready, undefined, recreated);
  await flushMicrotasks();
  expect(recreated.isVisible()).toBe(true);
});

async function pollUntilIdle(assertion: () => Promise<void>, turns = 200) {
  let last: unknown;
  for (let turn = 0; turn < turns; turn++) {
    try { await assertion(); return; } catch (error) { last = error; }
    await flushMicrotasks();
  }
  throw last instanceof Error ? last : Error('The desktop state did not settle');
}

it('quits in one bounded pass when sign-in teardown stays unconfirmed and preserves a durable hold', async () => {
  const fixture = await launch();
  const completion = deferred();
  desktop.signInLaunch.mockResolvedValue({
    completion: completion.promise,
    cancel: async () => { throw Object.assign(Error('Native shutdown could not be confirmed.'), { code: 'RUNTIME_TEARDOWN_FAILED' }); },
  });
  const flow = await fixture.invoke(channels.signIn, 'openai') as { id: string; state: string };
  await pollUntilIdle(async () => {
    expect(((await fixture.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('waiting');
  });
  await expect(fixture.invoke(channels.cancelSignIn, flow.id)).rejects.toThrow();
  const blocked = await fixture.invoke(channels.activeSignIn) as { state: string };
  expect(blocked.state).toBe('blocked');

  await fixture.beginQuit();
  fixture.closeRelay();
  await finishQuit(fixture);

  const hold = JSON.parse(await readFile(join(directory!, 'signin-hold.json'), 'utf8')) as Record<string, unknown>;
  expect(hold).toMatchObject({ version: 1, flowId: flow.id, providerId: 'openai', state: 'blocked' });
  expect(typeof hold.recordedAt).toBe('string');
});

it('re-publishes a preserved sign-in hold after relaunch and recovers through explicit cancellation', async () => {
  const reused = await mkdtemp(join(tmpdir(), 'gen-signin-hold-'));
  const completion = deferred();
  desktop.signInLaunch.mockResolvedValue({
    completion: completion.promise,
    cancel: async () => { throw Object.assign(Error('Native shutdown could not be confirmed.'), { code: 'RUNTIME_TEARDOWN_FAILED' }); },
  });
  const first = await launch(undefined, reused);
  const flow = await first.invoke(channels.signIn, 'openai') as { id: string };
  await pollUntilIdle(async () => {
    expect(((await first.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('waiting');
  });
  await expect(first.invoke(channels.cancelSignIn, flow.id)).rejects.toThrow();
  await first.beginQuit();
  first.closeRelay();
  await finishQuit(first);

  vi.resetModules();
  vi.clearAllMocks();
  desktop.signInLaunch.mockResolvedValue({ completion: new Promise(() => {}), cancel: async () => {} });
  const recovered = await launch(undefined, reused);
  const held = await recovered.invoke(channels.activeSignIn) as { id: string; state: string } | null;
  expect(held).toMatchObject({ id: flow.id, state: 'blocked' });

  // The explicit user cancellation is the sanctioned recovery route after the
  // user verifies connection status; it confirms teardown and clears the guard.
  const cancelled = await recovered.invoke(channels.cancelSignIn, flow.id) as { state: string };
  expect(cancelled.state).toBe('cancelled');
  expect(await recovered.invoke(channels.activeSignIn)).toBeNull();
  await expect(readFile(join(reused, 'signin-hold.json'), 'utf8')).rejects.toThrow();

  const retry = await recovered.invoke(channels.signIn, 'openai') as { id: string; state: string };
  expect(retry.id).not.toBe(flow.id);
  await recovered.beginQuit();
  recovered.closeRelay();
  await finishQuit(recovered);
});

it('retains the durable hold when recovery teardown cannot be confirmed', async () => {
  const reused = await mkdtemp(join(tmpdir(), 'gen-signin-hold-unconfirmed-'));
  desktop.signInLaunch.mockResolvedValue({
    completion: new Promise(() => {}),
    cancel: async () => { throw Object.assign(Error('unconfirmed'), { code: 'RUNTIME_TEARDOWN_FAILED' }); },
  });
  const first = await launch(undefined, reused);
  const flow = await first.invoke(channels.signIn, 'openai') as { id: string };
  await pollUntilIdle(async () => {
    expect(((await first.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('waiting');
  });
  await expect(first.invoke(channels.cancelSignIn, flow.id)).rejects.toThrow();
  await pollUntilIdle(async () => {
    expect(((await first.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('blocked');
  });
  await first.beginQuit();
  first.closeRelay();
  await finishQuit(first);

  // Recovery teardown fails: custody must stay blocked and the durable hold
  // must survive rather than clearing before confirmed safe teardown.
  vi.resetModules();
  vi.clearAllMocks();
  desktop.signInTeardown.mockRejectedValue(Object.assign(Error('unconfirmed'), { code: 'RUNTIME_TEARDOWN_FAILED' }));
  desktop.signInLaunch.mockResolvedValue({ completion: new Promise(() => {}), cancel: async () => {} });
  const recovered = await launch(undefined, reused);
  const held = await recovered.invoke(channels.activeSignIn) as { id: string; state: string } | null;
  expect(held).toMatchObject({ id: flow.id, state: 'blocked' });
  await expect(recovered.invoke(channels.cancelSignIn, flow.id)).rejects.toThrow();
  await pollUntilIdle(async () => {
    expect(((await recovered.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('blocked');
  });
  await recovered.beginQuit();
  recovered.closeRelay();
  await finishQuit(recovered);
  const hold = JSON.parse(await readFile(join(reused, 'signin-hold.json'), 'utf8')) as Record<string, unknown>;
  expect(hold).toMatchObject({ flowId: flow.id, state: 'blocked' });
});

it('preserves the durable hold as blocked when quitting during a pending recovery teardown', async () => {
  const reused = await mkdtemp(join(tmpdir(), 'gen-signin-hold-pending-'));
  await writeFile(join(reused, 'signin-hold.json'), JSON.stringify({
    version: 1, flowId: 'e'.repeat(32), providerId: 'openai', accountId: null, state: 'blocked', recordedAt: new Date().toISOString(),
  }), 'utf8');
  // The recovery teardown never settles within the quit: the durable hold must
  // survive as blocked rather than being cleared mid-confirmation.
  desktop.signInTeardown.mockImplementation(() => new Promise(() => {}));
  desktop.signInLaunch.mockResolvedValue({ completion: new Promise(() => {}), cancel: async () => {} });
  const fixture = await launch(undefined, reused);
  const held = await fixture.invoke(channels.activeSignIn) as { id: string; state: string } | null;
  expect(held?.state).toBe('blocked');
  const cancelling = fixture.invoke(channels.cancelSignIn, held!.id) as Promise<unknown>;
  void cancelling.catch(() => {});
  await pollUntilIdle(async () => {
    expect(((await fixture.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('cancelling');
  });
  await fixture.beginQuit();
  fixture.closeRelay();
  await finishQuit(fixture);
  const hold = JSON.parse(await readFile(join(reused, 'signin-hold.json'), 'utf8')) as Record<string, unknown>;
  expect(hold).toMatchObject({ flowId: 'e'.repeat(32), state: 'blocked' });
});

it('restores an account-scoped hold against the same account target', async () => {
  const accountId = 'a1b2c3d4-e5f6-4a7b-8c9d-e0f1a2b3c4d5';
  const reused = await mkdtemp(join(tmpdir(), 'gen-signin-hold-account-'));
  const completion = deferred();
  desktop.signInLaunch.mockResolvedValue({
    completion: completion.promise,
    cancel: async () => { throw Object.assign(Error('Native shutdown could not be confirmed.'), { code: 'RUNTIME_TEARDOWN_FAILED' }); },
  });
  const first = await launch(undefined, reused);
  const flow = await first.invoke(channels.signIn, { provider: 'openai', accountId }) as { id: string };
  await pollUntilIdle(async () => {
    expect(((await first.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('waiting');
  });
  await expect(first.invoke(channels.cancelSignIn, flow.id)).rejects.toThrow();
  await first.beginQuit();
  first.closeRelay();
  await finishQuit(first);

  const hold = JSON.parse(await readFile(join(reused, 'signin-hold.json'), 'utf8')) as Record<string, unknown>;
  expect(hold).toMatchObject({ version: 1, flowId: flow.id, providerId: 'openai', accountId, state: 'blocked' });

  vi.resetModules();
  vi.clearAllMocks();
  desktop.signInLaunch.mockResolvedValue({ completion: new Promise(() => {}), cancel: async () => {} });
  const recovered = await launch(undefined, reused);
  // The recovered guard keeps the original account target: cancelling it
  // confirms teardown for the account whose native shutdown is unconfirmed,
  // never the legacy/null target.
  const held = await recovered.invoke(channels.activeSignIn) as { id: string; state: string; accountId: string | null } | null;
  expect(held).toMatchObject({ id: flow.id, state: 'blocked', accountId });
  const cancelled = await recovered.invoke(channels.cancelSignIn, flow.id) as { state: string };
  expect(cancelled.state).toBe('cancelled');
  await recovered.beginQuit();
  recovered.closeRelay();
  await finishQuit(recovered);
});

it('ignores a hold record whose account target is malformed', async () => {
  const reused = await mkdtemp(join(tmpdir(), 'gen-signin-hold-badtarget-'));
  await writeFile(join(reused, 'signin-hold.json'), JSON.stringify({
    version: 1, flowId: 'f'.repeat(32), providerId: 'openai', accountId: 42, state: 'blocked', recordedAt: new Date().toISOString(),
  }), 'utf8');
  const fixture = await launch(undefined, reused);
  expect(await fixture.invoke(channels.activeSignIn)).toBeNull();
  await fixture.beginQuit();
  fixture.closeRelay();
  await finishQuit(fixture);
});

it('ignores a hold record whose accountId key is absent instead of retargeting custody to legacy', async () => {
  const reused = await mkdtemp(join(tmpdir(), 'gen-signin-hold-nokey-'));
  // Version-1 writes always include the key, even as explicit null; absence is
  // malformed evidence and must fail closed rather than retarget an
  // account-scoped guard onto the legacy/null flow.
  await writeFile(join(reused, 'signin-hold.json'), JSON.stringify({
    version: 1, flowId: 'f'.repeat(32), providerId: 'openai', state: 'blocked', recordedAt: new Date().toISOString(),
  }), 'utf8');
  const fixture = await launch(undefined, reused);
  expect(await fixture.invoke(channels.activeSignIn)).toBeNull();
  await fixture.beginQuit();
  fixture.closeRelay();
  await finishQuit(fixture);
});

it('restores a hold with an explicit null accountId against the legacy target', async () => {
  const reused = await mkdtemp(join(tmpdir(), 'gen-signin-hold-legacy-'));
  await writeFile(join(reused, 'signin-hold.json'), JSON.stringify({
    version: 1, flowId: 'f'.repeat(32), providerId: 'openai', accountId: null, state: 'blocked', recordedAt: new Date().toISOString(),
  }), 'utf8');
  const fixture = await launch(undefined, reused);
  const held = await fixture.invoke(channels.activeSignIn) as { state: string; accountId: string | null } | null;
  expect(held?.state).toBe('blocked');
  expect(held?.accountId).toBeNull();
  await fixture.beginQuit();
  fixture.closeRelay();
  await finishQuit(fixture);
});

it('keeps an unattended recovered hold durable across repeated shutdowns', async () => {
  const reused = await mkdtemp(join(tmpdir(), 'gen-signin-hold-kept-'));
  await writeFile(join(reused, 'signin-hold.json'), JSON.stringify({
    version: 1, flowId: 'f'.repeat(32), providerId: 'openai', accountId: null, state: 'blocked', recordedAt: new Date().toISOString(),
  }), 'utf8');
  const fixture = await launch(undefined, reused);
  const held = await fixture.invoke(channels.activeSignIn) as { state: string } | null;
  expect(held?.state).toBe('blocked');
  // Application close must not silently retire the guard: the hold survives
  // because native teardown was never confirmed.
  await fixture.beginQuit();
  fixture.closeRelay();
  await finishQuit(fixture);
  const hold = JSON.parse(await readFile(join(reused, 'signin-hold.json'), 'utf8')) as Record<string, unknown>;
  expect(hold).toMatchObject({ flowId: 'f'.repeat(32), state: 'blocked' });
});

it('writes no hold after a normal sign-in completes before quit', async () => {
  const fixture = await launch();
  const completion = deferred();
  desktop.signInLaunch.mockResolvedValue({ completion: completion.promise, cancel: async () => {} });
  await fixture.invoke(channels.signIn, 'openai');
  await pollUntilIdle(async () => {
    expect(((await fixture.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('waiting');
  });
  completion.resolve();
  await pollUntilIdle(async () => {
    expect(await fixture.invoke(channels.activeSignIn)).toBeNull();
  });
  await fixture.beginQuit();
  fixture.closeRelay();
  await finishQuit(fixture);
  await expect(readFile(join(directory!, 'signin-hold.json'), 'utf8')).rejects.toThrow();
});
