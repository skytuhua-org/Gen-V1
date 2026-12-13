import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bindBrowserNavigationFence, createControlBridge, type BridgeBrowser, type BridgeWebContents, type WindowsWindowBridge } from '../apps/desktop/control-bridge.ts';
import { createControlSidecarChannel, createSidecarControlDriver } from '../packages/core/control-sidecar-driver.ts';
import type { ControlTargetIdentityV1 } from '../packages/contracts/interactive-control.ts';

afterEach(() => vi.restoreAllMocks());

const TOKEN = 'a'.repeat(64);

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(settle => { resolve = settle; });
  return { promise, resolve };
}

/** Wires the real backend-side channel straight into the real desktop-side
 * bridge — every driver op traverses the production IPC protocol shapes. */
function harness(options: { native?: WindowsWindowBridge | null; browsers?: BridgeBrowser[]; allowNavigateUrl?: (url: string) => Promise<boolean> } = {}) {
  const sent: Record<string, unknown>[] = [];
  const bridge = createControlBridge({
    browsers: () => options.browsers ?? [],
    native: options.native ?? null,
    ownerWindowHandle: () => null,
    send: value => { sent.push(value); },
    token: TOKEN,
    artifactPath: join(tmpdir(), 'nonexistent-artifact.node'),
    adapterModulePath: null,
    apiVersion: 'test',
    allowNavigateUrl: options.allowNavigateUrl ?? (async url => /^https:\/\/public\.example\//.test(url)),
    now: () => 1_000_000,
  });
  const channel = createControlSidecarChannel({
    send: value => {
      sent.push(value);
      void bridge.handleCall(value).catch(() => {});
    },
    token: TOKEN,
  });
  // Complete the round trip: bridge replies flow back into the channel.
  const replies = () => sent.splice(0).filter(v => v.type === 'harness.control.result');
  const call = async <T>(request: Promise<T>): Promise<T> => {
    const pending = request.catch(error => error);
    // The bridge answers on a later tick; keep feeding its replies into the
    // channel until the driver's request settles.
    for (;;) {
      for (const reply of replies()) channel.handleReply(reply);
      if (await Promise.race([pending.then(() => true), new Promise(resolve => setImmediate(() => resolve(false)))])) break;
    }
    const result = await pending;
    if (result instanceof Error) throw result;
    return result as T;
  };
  const driver = createSidecarControlDriver(channel);
  return { bridge, channel, driver, sent, call };
}

function fakeContents(over: Partial<BridgeWebContents> = {}): BridgeWebContents & { inputs: Record<string, unknown>[] } {
  const inputs: Record<string, unknown>[] = [];
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  return {
    inputs,
    id: 42,
    isDestroyed: () => false,
    isFocused: () => true,
    isLoadingMainFrame: () => false,
    getURL: () => 'https://public.example/page',
    capturePage: async () => ({ toPNG: () => png, getSize: () => ({ width: 400, height: 300 }) }),
    sendInputEvent: event => { inputs.push(event); },
    loadURL: async () => ({}),
    ...over,
  };
}

function fakeBrowser(over: { generation?: () => number; focused?: boolean; geometry?: ReturnType<BridgeBrowser['geometry']>; contents?: BridgeWebContents } = {}): BridgeBrowser {
  const contents = over.contents ?? fakeContents();
  return {
    id: 'browser-1',
    get generation() { return over.generation ? over.generation() : 0; },
    contents,
    geometry: () => (over.geometry === undefined ? { x: 10, y: 20, width: 400, height: 300, dpiScale: 1 } : over.geometry),
    focused: () => over.focused ?? true,
    title: () => 'Example tab',
  };
}

const targetOf = (candidate: { target: ControlTargetIdentityV1 }): ControlTargetIdentityV1 => candidate.target;

describe('M16 C3 browser adapter via sidecar driver', () => {
  it('lists existing in-app browsers as bound candidates', async () => {
    const { driver, call } = harness({ browsers: [fakeBrowser()] });
    const candidates = await call(driver.candidates('CONSENTED_EXISTING_TAB'));
    expect(candidates).toHaveLength(1);
    const target = targetOf(candidates[0]!);
    expect(target.kind).toBe('BROWSER_TAB');
    expect(target.creationIdentity).toBe('tab:browser-1@42');
    expect(target.sessionIdentity).toContain('nav|0|geo|10|20|400|300|dpi|1');
    expect(target.origin).toBe('https://public.example');
  });

  it('observes with the bound identity and geometry', async () => {
    const { driver, call } = harness({ browsers: [fakeBrowser()] });
    const target = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);
    const observation = await call(driver.observe(target));
    expect(observation.target).toEqual(target);
    expect(observation.geometry).toEqual({ x: 10, y: 20, width: 400, height: 300, dpiScale: 1 });
  });

  it('captures a PNG frame through capturePage', async () => {
    const { driver, call } = harness({ browsers: [fakeBrowser()] });
    const target = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);
    const frame = await call(driver.capture(target));
    expect(frame.mimeType).toBe('image/png');
    expect(frame.width).toBe(400);
    expect(frame.data.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });

  it('refuses a stale navigation generation (TARGET_MISMATCH, no input)', async () => {
    const state = { generation: 0 };
    const { driver, call } = harness({ browsers: [fakeBrowser({ generation: () => state.generation })] });
    const target = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);
    state.generation = 7; // simulate navigation after consent
    await expect(call(driver.observe(target))).rejects.toMatchObject({ code: 'TARGET_MISMATCH' });
  });

  it('advances the grant identity for primary-frame navigation only', async () => {
    const contents = new EventEmitter();
    let generation = 0;
    bindBrowserNavigationFence(contents, () => { generation++; });
    const { driver, call } = harness({ browsers: [fakeBrowser({ generation: () => generation })] });
    const target = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);

    contents.emit('did-start-navigation', { isMainFrame: false });
    contents.emit('did-navigate-in-page', {}, 'https://public.example/frame', false);
    await expect(call(driver.observe(target))).resolves.toMatchObject({ target });

    contents.emit('did-navigate-in-page', {}, 'https://public.example/route', true);
    const current = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);
    expect(current).toMatchObject({ creationIdentity: target.creationIdentity, origin: target.origin });
    expect(current.sessionIdentity).not.toBe(target.sessionIdentity);
    await expect(call(driver.observe(target))).rejects.toMatchObject({ code: 'TARGET_MISMATCH' });
  });

  it('discards an in-memory browser frame when the target changes during capture', async () => {
    const navigation = new EventEmitter();
    let generation = 0;
    bindBrowserNavigationFence(navigation, () => { generation++; });
    const entered = deferred<void>();
    const frame = deferred<Awaited<ReturnType<BridgeWebContents['capturePage']>>>();
    const toPNG = vi.fn(() => Buffer.from([1, 2, 3]));
    const contents = fakeContents({ capturePage: async () => { entered.resolve(); return frame.promise; } });
    const { driver, call } = harness({ browsers: [fakeBrowser({ contents, generation: () => generation })] });
    const target = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);
    const pending = expect(call(driver.capture(target))).rejects.toMatchObject({ code: 'TARGET_MISMATCH' });
    await entered.promise;
    navigation.emit('did-start-navigation', { isMainFrame: true });
    frame.resolve({ toPNG, getSize: () => ({ width: 400, height: 300 }) });
    await pending;
    expect(toPNG).not.toHaveBeenCalled();
  });

  it('refuses a moved or DPI-changed target', async () => {
    const geo = { x: 10, y: 20, width: 400, height: 300, dpiScale: 1 };
    const browser = fakeBrowser();
    const { driver, call } = harness({ browsers: [browser] });
    const target = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);
    const moved = { ...browser, geometry: () => ({ ...geo, x: 99 }) };
    const { driver: driver2, call: call2 } = harness({ browsers: [moved] });
    await expect(call2(driver2.observe(target))).rejects.toMatchObject({ code: 'TARGET_MISMATCH' });
  });

  it('refuses a destroyed target', async () => {
    const contents = fakeContents();
    const browser = fakeBrowser({ contents });
    const { driver, call } = harness({ browsers: [browser] });
    const target = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);
    contents.isDestroyed = () => true;
    await expect(call(driver.observe(target))).rejects.toMatchObject({ code: 'TARGET_MISMATCH' });
  });

  it('dispatches a click as a target-bound sendInputEvent sequence', async () => {
    const contents = fakeContents();
    const { driver, call } = harness({ browsers: [fakeBrowser({ contents })] });
    const target = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);
    const action = { actionId: 'a1', grantId: 'g1', target, action: 'CLICK' as const, redactedParameters: { x: 1, y: 1 }, preObservationRef: null, postObservationRef: null, effectReceipt: null };
    const result = await call(driver.dispatch(action, { x: 50, y: 60 }));
    expect(result.receipt).toContain('gen-v1-browser:a1');
    expect(contents.inputs.map(i => i.type)).toEqual(['mouseMove', 'mouseDown', 'mouseUp']);
    expect(contents.inputs[0]).toMatchObject({ x: 50, y: 60 });
  });

  it('refuses to dispatch input when focus is not provable', async () => {
    const { driver, call } = harness({ browsers: [fakeBrowser({ focused: false })] });
    const target = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);
    const action = { actionId: 'a2', grantId: 'g1', target, action: 'CLICK' as const, redactedParameters: { x: 1, y: 1 }, preObservationRef: null, postObservationRef: null, effectReceipt: null };
    await expect(call(driver.dispatch(action))).rejects.toMatchObject({ code: 'TARGET_MISMATCH' });
  });

  it('refuses UPLOAD/DOWNLOAD at the driver even if classified upstream', async () => {
    const { driver, call } = harness({ browsers: [fakeBrowser()] });
    const target = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);
    const action = { actionId: 'a3', grantId: 'g1', target, action: 'UPLOAD' as const, redactedParameters: { path: '/tmp/x' }, preObservationRef: null, postObservationRef: null, effectReceipt: null };
    await expect(call(driver.dispatch(action))).rejects.toMatchObject({ code: 'CONTROL_OP_UNSUPPORTED' });
  });

  it('does not start a navigation after its backend disconnects during the URL check', async () => {
    const entered = deferred<void>();
    const allowed = deferred<boolean>();
    const loadURL = vi.fn<BridgeWebContents['loadURL']>();
    const contents = fakeContents({ loadURL });
    const { bridge, driver, call } = harness({
      browsers: [fakeBrowser({ contents })],
      allowNavigateUrl: async () => { entered.resolve(); return allowed.promise; },
    });
    const target = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);
    const action = { actionId: 'deferred-nav', grantId: 'g1', target, action: 'NAVIGATE' as const, redactedParameters: { url: 'https://public.example/next' }, preObservationRef: null, postObservationRef: null, effectReceipt: null };
    const pending = expect(call(driver.dispatch(action))).rejects.toMatchObject({ code: 'DRIVER_UNAVAILABLE' });
    await entered.promise;
    await bridge.close();
    allowed.resolve(true);
    await pending;
    expect(loadURL).not.toHaveBeenCalled();
  });

  it('navigates only through the same public-URL guard as the browser UI', async () => {
    const contents = fakeContents();
    const urls: string[] = [];
    contents.loadURL = async url => { urls.push(url); };
    const { driver, call } = harness({ browsers: [fakeBrowser({ contents })] });
    const target = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);
    const go = (url: string) => ({ actionId: 'a4', grantId: 'g1', target, action: 'NAVIGATE' as const, redactedParameters: { url }, preObservationRef: null, postObservationRef: null, effectReceipt: null });
    await expect(call(driver.dispatch(go('http://169.254.169.254/meta')))).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    await call(driver.dispatch(go('https://public.example/next')));
    expect(urls).toEqual(['https://public.example/next']);
  });

  it('rejects non-string TYPE/KEYPRESS/NAVIGATE/CLICK parameters and credential text at the driver boundary', async () => {
    const contents = fakeContents();
    const { driver, call } = harness({ browsers: [fakeBrowser({ contents })] });
    const target = targetOf((await call(driver.candidates('CONSENTED_EXISTING_TAB')))[0]!);
    const make = (action: 'TYPE' | 'KEYPRESS' | 'NAVIGATE' | 'CLICK', params: Record<string, unknown>) => ({
      actionId: 'a-strict', grantId: 'g1', target, action, redactedParameters: params,
      preObservationRef: null, postObservationRef: null, effectReceipt: null,
    });

    // Exact #3782 T03 regression: array-wrapped credential text must never be coerced via String(params.text).
    await expect(call(driver.dispatch(make('TYPE', { text: ['password: hunter2'] }), { text: ['password: hunter2'] }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(call(driver.dispatch(make('TYPE', { text: 12345 }), { text: 12345 }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(call(driver.dispatch(make('TYPE', { text: { nested: 'x' } }), { text: { nested: 'x' } }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(call(driver.dispatch(make('TYPE', { text: null }), { text: null }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(call(driver.dispatch(make('TYPE', { text: 'a'.repeat(2001) }), { text: 'a'.repeat(2001) }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(call(driver.dispatch(make('TYPE', { password: 'x', text: 'ok' }), { password: 'x', text: 'ok' }))).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    await expect(call(driver.dispatch(make('TYPE', { text: 'password: hunter2' }), { text: 'password: hunter2' }))).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    await expect(call(driver.dispatch(make('KEYPRESS', { key: ['Enter'] }), { key: ['Enter'] }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(call(driver.dispatch(make('NAVIGATE', { url: ['https://public.example'] }), { url: ['https://public.example'] }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(call(driver.dispatch(make('CLICK', { x: '50', y: '60' }), { x: '50', y: '60' }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(contents.inputs).toEqual([]);

    // Positive: valid plain-string TYPE and KEYPRESS still dispatch cleanly.
    await call(driver.dispatch(make('TYPE', { text: 'hi' }), { text: 'hi' }));
    await call(driver.dispatch(make('KEYPRESS', { key: 'Enter' }), { key: 'Enter' }));
    expect(contents.inputs.map(i => i.type)).toEqual(['char', 'char', 'keyDown', 'keyUp']);
  });
});

describe('M16 C4 window adapter via sidecar driver (app-owned chooser, bound-item identity)', () => {
  const windowId = { bindingId: 'wgc-0000000100000001', handle: 0x1f00, processId: 4321, title: 'Notepad', bounds: { x: 5, y: 6, width: 640, height: 480 }, dpiScale: 1 };
  const native = (over: Partial<WindowsWindowBridge> = {}): WindowsWindowBridge => ({
    pickWindow: async () => { throw Object.assign(new Error('CONTROL_PICKER_BINDING_UNSUPPORTED'), { code: 'DRIVER_UNAVAILABLE' }); },
    listWindows: async () => [windowId],
    windowIdentity: async bindingId => (bindingId === windowId.bindingId ? windowId : null),
    captureWindow: async bindingId => {
      if (bindingId !== windowId.bindingId) throw Object.assign(new Error('unknown binding'), { code: 'TARGET_MISMATCH' });
      return { data: Buffer.from([1, 2, 3]), width: 640, height: 480 };
    },
    dropBinding: async () => null,
    ...over,
  });
  const pick = async (call: ReturnType<typeof harness>['call'], driver: ReturnType<typeof harness>['driver']) =>
    targetOf((await call(driver.candidates('SELECTED_DESKTOP_APPLICATION')))[0]!);

  it('chooser rows carry the bound-item identity — never an HWND-derived token', async () => {
    const { driver, call } = harness({ native: native() });
    const candidates = await call(driver.candidates('SELECTED_DESKTOP_APPLICATION'));
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.target.kind).toBe('APPLICATION');
    expect(candidates[0]!.target.creationIdentity).toBe(`wgc:${windowId.bindingId}`);
    expect(candidates[0]!.target.sessionIdentity).toMatch(/^wgc\|wgc-/);
    expect(candidates[0]!.title).toBe('Notepad');
  });

  it('captures through the held binding, addressed by bindingId', async () => {
    const captured: string[] = [];
    const bridge = native({
      captureWindow: async bindingId => { captured.push(bindingId); return { data: Buffer.from([1, 2, 3]), width: 640, height: 480 }; },
    });
    const { driver, call } = harness({ native: bridge });
    const target = await pick(call, driver);
    const frame = await call(driver.capture(target));
    expect(frame.width).toBe(640);
    expect(frame.data).toEqual(Buffer.from([1, 2, 3]));
    expect(captured).toEqual([windowId.bindingId]);
  });

  it('rechecks a native window binding before returning a captured frame', async () => {
    const nativeBridge = native();
    const { driver, call } = harness({ native: nativeBridge });
    const target = await pick(call, driver);
    nativeBridge.captureWindow = async () => {
      nativeBridge.windowIdentity = async () => null;
      return { data: Buffer.from([1, 2, 3]), width: 640, height: 480 };
    };
    await expect(call(driver.capture(target))).rejects.toMatchObject({ code: 'TARGET_MISMATCH' });
  });

  it('refuses when the binding is dead (window destroyed/Closed)', async () => {
    const nativeBridge = native();
    const { driver, call } = harness({ native: nativeBridge });
    const target = await pick(call, driver);
    nativeBridge.windowIdentity = async () => null;
    await expect(call(driver.capture(target))).rejects.toMatchObject({ code: 'TARGET_MISMATCH' });
    await expect(call(driver.observe(target))).rejects.toMatchObject({ code: 'TARGET_MISMATCH' });
  });

  it('refuses an owned same-process replacement with identical geometry', async () => {
    // Owned-fixture scenario: the consented window is destroyed and the app
    // recreates it at the same position/size/title — possibly even recycling
    // the HWND value. The dead binding still refuses because identity is the
    // held item, not any window attribute.
    const replacement = { ...windowId, bindingId: 'wgc-0000000100000002' };
    const nativeBridge = native({
      windowIdentity: async bindingId => (bindingId === replacement.bindingId ? replacement : null),
      captureWindow: async () => { throw Object.assign(new Error('binding closed'), { code: 'TARGET_MISMATCH' }); },
    });
    const { driver, call } = harness({ native: nativeBridge });
    const target = await pick(call, driver);
    // The old bindingId resolves to nothing — the live replacement has a
    // different binding, and the adapter never asks for it by window shape.
    await expect(call(driver.observe(target))).rejects.toMatchObject({ code: 'TARGET_MISMATCH' });
    await expect(call(driver.capture(target))).rejects.toMatchObject({ code: 'TARGET_MISMATCH' });
    await expect(call(driver.cancelInput(target))).resolves.toBeUndefined();
  });

  it('refuses when the window moved or changed DPI', async () => {
    const nativeBridge = native();
    const { driver, call } = harness({ native: nativeBridge });
    const target = await pick(call, driver);
    nativeBridge.windowIdentity = async () => ({ ...windowId, bounds: { ...windowId.bounds, x: 999 } });
    await expect(call(driver.capture(target))).rejects.toMatchObject({ code: 'TARGET_MISMATCH' });
    nativeBridge.windowIdentity = async () => ({ ...windowId, dpiScale: 2 });
    await expect(call(driver.capture(target))).rejects.toMatchObject({ code: 'TARGET_MISMATCH' });
  });

  it('system picker op stays refused (HOLD_PICKER_BINDING)', async () => {
    const { driver, call } = harness({ native: native() });
    await expect(call(driver.pickTarget('SELECTED_DESKTOP_APPLICATION'))).rejects.toMatchObject({ code: 'DRIVER_UNAVAILABLE' });
  });

  it('native input dispatch stays unsupported (no proven delivery path)', async () => {
    const { driver, call } = harness({ native: native() });
    const target = await pick(call, driver);
    const action = { actionId: 'a5', grantId: 'g1', target, action: 'CLICK' as const, redactedParameters: { x: 1, y: 1 }, preObservationRef: null, postObservationRef: null, effectReceipt: null };
    await expect(call(driver.dispatch(action))).rejects.toMatchObject({ code: 'CONTROL_OP_UNSUPPORTED' });
  });

  it('cancel releases the held binding and tolerates a gone target', async () => {
    const dropped: string[] = [];
    const nativeBridge = native({ dropBinding: async bindingId => { dropped.push(bindingId); return null; } });
    const { driver, call } = harness({ native: nativeBridge });
    const target = await pick(call, driver);
    await call(driver.cancelInput(target));
    expect(dropped).toEqual([windowId.bindingId]);
    nativeBridge.windowIdentity = async () => null;
    await expect(call(driver.cancelInput(target))).resolves.toBeUndefined();
    expect(dropped).toEqual([windowId.bindingId]);
  });

  it('releases bindings from an enumeration that settles after disconnection', async () => {
    const entered = deferred<void>();
    const list = deferred<Awaited<ReturnType<WindowsWindowBridge['listWindows']>>>();
    const dropBinding = vi.fn<WindowsWindowBridge['dropBinding']>().mockResolvedValue(null);
    const { bridge, driver, call } = harness({ native: native({
      listWindows: async () => { entered.resolve(); return list.promise; },
      dropBinding,
    }) });
    const pending = expect(call(driver.candidates('SELECTED_DESKTOP_APPLICATION'))).rejects.toMatchObject({ code: 'DRIVER_UNAVAILABLE' });
    await entered.promise;
    await bridge.close();
    list.resolve([windowId]);
    await pending;
    expect(dropBinding).toHaveBeenCalledExactlyOnceWith(windowId.bindingId);
  });

  it('retries native binding cleanup when the initial drop fails on disconnection', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const dropBinding = vi.fn<WindowsWindowBridge['dropBinding']>()
        .mockRejectedValueOnce(new Error('Native queue is temporarily unavailable.'))
        .mockResolvedValue(null);
      const { bridge, driver, call } = harness({ native: native({ dropBinding }) });
      await pick(call, driver);
      await bridge.close();
      expect(dropBinding).toHaveBeenCalledExactlyOnceWith(windowId.bindingId);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(dropBinding.mock.calls).toEqual([[windowId.bindingId], [windowId.bindingId]]);
    } finally { vi.useRealTimers(); }
  });

  it('no native bridge => DRIVER_UNAVAILABLE, never a fallback', async () => {
    const { driver, call } = harness({ native: null });
    await expect(call(driver.candidates('SELECTED_DESKTOP_APPLICATION'))).rejects.toMatchObject({ code: 'DRIVER_UNAVAILABLE' });
  });
});

describe('M16 D02 manifest → registration', () => {
  function registrationBridge(send: (frame: Record<string, unknown>) => void | Promise<unknown>) {
    return createControlBridge({
      browsers: () => [], native: null, ownerWindowHandle: () => null, send,
      token: TOKEN, artifactPath: import.meta.filename, adapterModulePath: null, apiVersion: 'test',
      allowNavigateUrl: async () => false, now: () => 0,
    });
  }

  it('forgets timed-out requests and accepts only the current registration reply', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let sent = deferred<Record<string, unknown>>();
      const bridge = registrationBridge(frame => sent.resolve(frame));
      const expired: unknown[] = [];
      for (let i = 0; i < 2; i++) {
        const rejected = expect(bridge.register()).rejects.toThrow('did not acknowledge');
        expired.push((await sent.promise).requestId);
        await vi.advanceTimersByTimeAsync(15_000);
        await rejected;
        sent = deferred<Record<string, unknown>>();
      }

      const pending = bridge.register();
      const { requestId } = await sent.promise;
      const reply = { type: 'harness.control.register.result', token: TOKEN, requestId, registered: true };
      for (const stale of expired) expect(await bridge.handleCall({ ...reply, requestId: stale })).toBe(false);
      expect(await bridge.handleCall(reply)).toBe(true);
      expect(await pending).toEqual({ registered: true });
      expect(await bridge.handleCall(reply)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it.each(['throw', 'reject', 'refuse'])('cleans up a failed registration (%s)', async mode => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sent = deferred<Record<string, unknown>>();
      const bridge = registrationBridge(frame => {
        sent.resolve(frame);
        if (mode === 'throw') throw new Error('send failed');
        if (mode === 'reject') return Promise.reject(new Error('send failed'));
      });
      const rejected = expect(bridge.register()).rejects.toThrow(mode === 'refuse' ? 'refused' : 'send failed');
      const { requestId } = await sent.promise;
      const reply = { type: 'harness.control.register.result', token: TOKEN, requestId, error: { message: 'refused' } };
      if (mode === 'refuse') expect(await bridge.handleCall(reply)).toBe(true);
      await rejected;
      expect(await bridge.handleCall(reply)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('rejects pending registration on disconnect and removes its timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sent = deferred<Record<string, unknown>>();
      const bridge = registrationBridge(sent.resolve);
      const rejected = expect(bridge.register()).rejects.toThrow('was disconnected');
      const { requestId } = await sent.promise;
      await bridge.close();
      await rejected;
      expect(vi.getTimerCount()).toBe(0);
      expect(await bridge.handleCall({ type: 'harness.control.register.result', token: TOKEN, requestId, registered: true })).toBe(false);
      await expect(bridge.register()).rejects.toThrow('was disconnected');
    } finally { vi.useRealTimers(); }
  });

  it('register() ships the artifact digest computed from the real file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'm16-bridge-'));
    try {
      const artifact = join(dir, 'bridge.node');
      writeFileSync(artifact, 'binary-bytes');
      const sent: Record<string, unknown>[] = [];
      const bridge = createControlBridge({
        browsers: () => [], native: null, ownerWindowHandle: () => null,
        send: value => {
          sent.push(value);
          if (value.type === 'harness.control.register') {
            void Promise.resolve().then(() => {
              void bridge.handleCall({ type: 'harness.control.register.result', token: TOKEN, requestId: String(value.requestId), registered: true });
            });
          }
        },
        token: TOKEN, artifactPath: artifact, adapterModulePath: null, apiVersion: 'test',
        allowNavigateUrl: async () => false, now: () => 0,
      });
      const result = await bridge.register();
      expect(result.registered).toBe(true);
      const manifest = (sent.find(v => v.type === 'harness.control.register') as { manifest: { artifactSha256: string; apiProtocols: string[] } }).manifest;
      expect(manifest.artifactSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(manifest.apiProtocols).toEqual(['browser-tab']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
