import {createHash,randomUUID} from 'node:crypto';
import {closeSync,lstatSync,openSync,readSync} from 'node:fs';
import {createRequire} from 'node:module';
import {basename,isAbsolute} from 'node:path';
import {CONTROL_GRANT_TTL_MS,CREDENTIAL_PARAMETER,controlTypeParametersV1Schema} from '../../packages/contracts/interactive-control.ts';
import {fileSha256} from '../../packages/core/security.ts';

/** M16 C3/C4 first-party Windows control bridge — the desktop-main half of the
 * single approved driver. The backend attaches a sidecar proxy; every driver
 * operation lands here over the launch-token IPC channel as a
 * 'harness.control.call' message and is answered with
 * 'harness.control.result'.
 *
 * Browser slice (C3): only the existing in-app docked/owned BrowserRecords —
 * the exact WebContents already created by browserRecord(). No external
 * Chrome/Edge profile, no remote debugging port, no page scripting. Identity
 * binds the WebContents creation id, navigation generation, origin, geometry
 * and DPI; any change makes the granted identity unprovable and the driver
 * refuses (NEEDS_NEW_PERMISSION upstream).
 *
 * Window slice (C4): the injected native bridge enumerates live application
 * windows for the app-owned consent chooser and binds a GraphicsCaptureItem
 * to each row inside the enumeration pass (a prop token proves the bound
 * object is the enumerated one — HWND values recycle and cannot prove
 * creation identity). The bound item is held for the selection lifetime;
 * its Closed event, the window prop, and liveness revalidation give reliable
 * invalidation. Unproven → fail closed, never a fallback. The system
 * GraphicsCapturePicker stays refused (HOLD_PICKER_BINDING). Native input
 * dispatch stays UNSUPPORTED this milestone (no proven selected-target
 * delivery): only observation/capture register for 'native-window'. */

interface ControlBridgeError extends Error { code?: string }
function fail(code: string, message: string): never {
  const error: ControlBridgeError = new Error(message);
  error.code = code;
  throw error;
}

export interface BridgeWebContents {
  id: number;
  isDestroyed(): boolean;
  isFocused(): boolean;
  isLoadingMainFrame(): boolean;
  getURL(): string;
  capturePage(): Promise<{ toPNG(): Buffer; getSize(): { width: number; height: number } }>;
  sendInputEvent(event: Record<string, unknown>): void;
  loadURL(url: string): Promise<unknown>;
}

/** The seam the BrowserRecord map adapts onto — everything the adapter needs
 * to prove target identity without reaching into Electron types. */
export interface BridgeBrowser {
  id: string;
  generation: number;
  contents: BridgeWebContents;
  /** Current view bounds in DIP + scale factor, or null when unparented. */
  geometry(): { x: number; y: number; width: number; height: number; dpiScale: number } | null;
  /** Focus proof: the owning window and contents must both hold focus. */
  focused(): boolean;
  title(): string | null;
  /** Bumps the navigation generation after a driver-initiated navigate so a
   * pre-navigation grant identity can never satisfy a post-navigation state. */
  navigated?(): void;
}

/** Watch primary-frame navigation without invalidating grants for subframes. */
export function bindBrowserNavigationFence(contents: {
  on(event: 'did-start-navigation', listener: (event: { isMainFrame: boolean }) => void): unknown;
  on(event: 'did-navigate', listener: () => void): unknown;
  on(event: 'did-navigate-in-page', listener: (event: unknown, url: string, isMainFrame: boolean) => void): unknown;
}, advance: () => void): void {
  contents.on('did-start-navigation', event => { if (event.isMainFrame) advance(); });
  contents.on('did-navigate', advance);
  contents.on('did-navigate-in-page', (_event, _url, isMainFrame) => { if (isMainFrame) advance(); });
}

export interface BridgeWindowIdentity {
  /** Opaque id of the capture item bound for this exact window object at
   * enumeration time — the creation-bound identity (HWND/pid are metadata). */
  bindingId: string;
  handle: number;
  processId: number;
  title: string;
  bounds: { x: number; y: number; width: number; height: number };
  dpiScale: number;
}

/** Native seam — implemented by windows-control-bridge.node on Windows. */
export interface WindowsWindowBridge {
  /** Runs the system GraphicsCapturePicker — HELD: the picked item carries no
   * authoritative HWND (CONTROL_PICKER_BINDING_UNSUPPORTED). */
  pickWindow(ownerHandle: Buffer | null): Promise<BridgeWindowIdentity | null>;
  /** App-owned consent-chooser feed: live enumerable application windows, each
   * row carrying the bindingId of a capture item already bound to that exact
   * window object — the user's selection is a same-object binding. */
  listWindows(): Promise<BridgeWindowIdentity[]>;
  /** Live re-proof of a held binding; resolves null when the bound window was
   * destroyed/recycled or the binding otherwise cannot be proven. */
  windowIdentity(bindingId: string): Promise<BridgeWindowIdentity | null>;
  /** PNG bytes + dimensions via the held capture item — never re-derived from
   * an HWND, so recycling cannot redirect capture. */
  captureWindow(bindingId: string): Promise<{ data: Buffer; width: number; height: number }>;
  /** Release a held binding (Stop/cancel) — always resolves. */
  dropBinding(bindingId: string): Promise<null>;
}

export interface ControlBridgeDeps {
  browsers(): Iterable<BridgeBrowser>;
  native: WindowsWindowBridge | null;
  /** The owning main window's native handle for the picker's parent. */
  ownerWindowHandle(): Buffer | null;
  /** Sends one IPC frame to the backend (child.send equivalent). */
  send(value: Record<string, unknown>): void | Promise<unknown>;
  token: string;
  /** Absolute paths of the built artifacts claimed to the host (D02). */
  artifactPath: string;
  adapterModulePath: string | null;
  /** Digest already computed by Electron against the physical app.asar. */
  adapterModuleSha256?: string;
  apiVersion: string;
  /** Public-URL guard reused for NAVIGATE; same policy as the browser UI. */
  allowNavigateUrl(url: string): Promise<boolean>;
  now(): number;
}

type Identity = { kind: 'APPLICATION' | 'BROWSER_TAB'; creationIdentity: string; sessionIdentity: string; origin: string | null };

const SESSION_BIND = (parts: readonly (string | number)[]) => parts.join('|');

function browserIdentity(browser: BridgeBrowser): Identity {
  const contents = browser.contents;
  if (contents.isDestroyed()) fail('TARGET_MISMATCH', 'The consented browser target was destroyed.');
  if (contents.isLoadingMainFrame()) fail('TARGET_MISMATCH', 'The consented browser target is navigating.');
  const geometry = browser.geometry();
  if (!geometry) fail('TARGET_MISMATCH', 'The consented browser target is no longer placed on screen.');
  const origin = browserOrigin(contents.getURL());
  return {
    kind: 'BROWSER_TAB',
    // webContents.id is the per-creation identity: a recreated view cannot
    // reuse it, so a stale grant can never silently rebind (C01).
    creationIdentity: `tab:${browser.id}@${contents.id}`,
    sessionIdentity: SESSION_BIND(['nav', browser.generation, 'geo', geometry.x, geometry.y, geometry.width, geometry.height, 'dpi', geometry.dpiScale]),
    origin,
  };
}

function browserOrigin(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl || 'about:blank');
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Chooser-row → target identity: the creation-bound token is the native
 * bindingId — it names the GraphicsCaptureItem bound to that exact window
 * object at enumeration time (HWND/pid recycle and are only metadata). The
 * chooser session binds geometry + DPI at selection time so a move/resize/DPI
 * change mismatches on revalidation (S06/D04). */
function windowIdentity(nativeId: BridgeWindowIdentity, chooserSession: string): Identity {
  const { bounds } = nativeId;
  return {
    kind: 'APPLICATION',
    creationIdentity: `wgc:${nativeId.bindingId}`,
    sessionIdentity: SESSION_BIND(['wgc', chooserSession, 'geo', bounds.x, bounds.y, bounds.width, bounds.height, 'dpi', nativeId.dpiScale]),
    origin: null,
  };
}

export interface ControlBridge {
  close(): Promise<void>;
  /** Routes a driver call or registration reply from this backend. */
  handleCall(value: Record<string, unknown>): Promise<boolean>;
  /** Pushes the built-artifact manifest to the backend and resolves when the
   * host accepted the registration. Rejects without registering otherwise. */
  register(): Promise<{ registered: boolean }>;
}

export function createControlBridge(deps: ControlBridgeDeps): ControlBridge {
  type Binding = { expiry: ReturnType<typeof setTimeout>; release?: Promise<void> };
  const bindings = new Map<string, Binding>();
  const registrations = new Map<string, {
    resolve(value: Record<string, unknown>): void;
    reject(error: Error): void;
  }>();
  let closed = false;

  function scheduleBindingRelease(bindingId: string, delay: number) {
    return setTimeout(() => { void releaseBinding(bindingId).catch(() => {}); }, delay).unref();
  }

  async function releaseBinding(bindingId: string): Promise<void> {
    const binding = bindings.get(bindingId);
    const native = deps.native;
    if (!binding || !native) return;
    if (binding.release) return binding.release;
    clearTimeout(binding.expiry);
    const release = Promise.resolve().then(() => native.dropBinding(bindingId)).then(() => {
      bindings.delete(bindingId);
    }, error => {
      // A rejected drop still belongs to this bridge, including after IPC
      // disconnect. Retry it without keeping Electron alive.
      binding.release = undefined;
      binding.expiry = scheduleBindingRelease(bindingId, 5_000);
      throw error;
    });
    binding.release = release;
    return release;
  }

  function requireConnection(): void {
    if (closed) fail('DRIVER_UNAVAILABLE', 'The control bridge was disconnected.');
  }

  const findBrowser = (identity: Identity): BridgeBrowser => {
    const wanted = String(identity.creationIdentity);
    for (const browser of deps.browsers()) {
      // Dead or unplaced siblings must not mask the consented record.
      let live: Identity;
      try { live = browserIdentity(browser); } catch { continue; }
      if (live.creationIdentity === wanted) return browser;
    }
    fail('TARGET_MISMATCH', 'The consented browser target no longer exists.');
  };

  const requireLiveBrowser = (identity: Identity) => {
    requireConnection();
    const browser = findBrowser(identity);
    const live = browserIdentity(browser);
    if (live.sessionIdentity !== identity.sessionIdentity || live.origin !== identity.origin) {
      fail('TARGET_MISMATCH', 'The consented browser target changed since consent was granted.');
    }
    return { browser, live };
  };

  const windowBinding = (identity: Identity): string => {
    const match = /^wgc:([A-Za-z0-9_-]+)$/.exec(String(identity.creationIdentity));
    if (!match) fail('TARGET_MISMATCH', 'The consented window target has an unproven identity.');
    return match[1]!;
  };

  const requireLiveWindow = async (identity: Identity): Promise<string> => {
    requireConnection();
    if (!deps.native) fail('DRIVER_UNAVAILABLE', 'No approved window driver is present.');
    const bindingId = windowBinding(identity);
    // The binding is the creation-bound identity — the native side resolves
    // the held item by bindingId and re-proves the same window object (prop
    // marker + Closed event). A recycled HWND can never mint a new binding
    // under an old id.
    const native = await deps.native.windowIdentity(bindingId);
    requireConnection();
    if (!native || native.bindingId !== bindingId) {
      fail('TARGET_MISMATCH', 'The consented window no longer exists or its binding cannot be proven.');
    }
    // Recompute the session binding over the live bounds/DPI while keeping the
    // granted chooser session — any move/resize/DPI change mismatches (S06/D04).
    const segments = identity.sessionIdentity.split('|');
    const chooserSession = segments[0] === 'wgc' && segments[1]?.startsWith('wgc-') ? segments[1] : null;
    if (!chooserSession || windowIdentity(native, chooserSession).sessionIdentity !== identity.sessionIdentity) {
      fail('TARGET_MISMATCH', 'The consented window moved, resized or changed DPI since consent was granted.');
    }
    return bindingId;
  };

  const observation = (target: Identity) => ({ observationId: `obs-${randomUUID()}`, target, geometry: geometryOf(target), observedAtMs: deps.now() });

  const geometryOf = (target: Identity) => {
    const geo = /geo\|(-?\d+)\|(-?\d+)\|(\d+)\|(\d+)\|dpi\|([\d.]+)$/.exec(String(target.sessionIdentity));
    if (geo) return { x: Number(geo[1]), y: Number(geo[2]), width: Number(geo[3]), height: Number(geo[4]), dpiScale: Number(geo[5]) };
    fail('TARGET_MISMATCH', 'The consented target has an unproven geometry binding.');
  };

  const ops: Record<string, (payload: Record<string, unknown>) => Promise<Record<string, unknown>>> = {
    async candidates(payload) {
      const mode = String(payload.mode);
      if (mode === 'CONSENTED_EXISTING_TAB') {
        const candidates = [...deps.browsers()].map(browser => {
          try { return { target: browserIdentity(browser), title: browser.title() }; }
          catch { return null; }
        }).filter(Boolean);
        return { candidates };
      }
      if (mode !== 'SELECTED_DESKTOP_APPLICATION') return { candidates: [] };
      // App-owned consent chooser: every row names a capture item already
      // bound to that exact window object — the user's selection is a
      // same-object binding (D02/D04), never a title/size match and never an
      // HWND that gets re-derived later. One chooser session per enumeration
      // binds geometry + DPI at selection time.
      if (!deps.native) fail('DRIVER_UNAVAILABLE', 'No approved window driver is present.');
      const chooserSession = `wgc-${randomUUID()}`;
      const windows = await deps.native.listWindows();
      for (const { bindingId } of windows) {
        // The host can hold an offer for one TTL and the selected grant for
        // one more. Also retire bindings whose IPC response was lost.
        if (!bindings.has(bindingId)) bindings.set(bindingId, { expiry: scheduleBindingRelease(bindingId, 2 * CONTROL_GRANT_TTL_MS) });
      }
      if (closed) {
        await Promise.allSettled(windows.map(({ bindingId }) => releaseBinding(bindingId)));
        fail('DRIVER_UNAVAILABLE', 'The control bridge was disconnected.');
      }
      const candidates = windows.map(nativeId => ({
        target: windowIdentity(nativeId, chooserSession),
        title: nativeId.title || null,
      }));
      return { candidates };
    },
    async pickTarget(payload) {
      if (String(payload.mode) !== 'SELECTED_DESKTOP_APPLICATION') return { candidate: null };
      // HOLD_PICKER_BINDING stands for the system picker itself: it cannot
      // return an authoritative window identity. The approved chooser path is
      // `candidates` above; this op stays refused.
      fail('DRIVER_UNAVAILABLE', 'The system capture picker cannot return an authoritative window identity; use the consent-chooser candidates.');
    },
    async observe(payload) {
      const target = payload.target as Identity;
      if (target.kind === 'BROWSER_TAB') {
        const { live } = requireLiveBrowser(target);
        return { observation: observation(live) };
      }
      await requireLiveWindow(target);
      return { observation: observation(target) };
    },
    async capture(payload) {
      const target = payload.target as Identity;
      if (target.kind === 'BROWSER_TAB') {
        const { browser } = requireLiveBrowser(target);
        const image = await browser.contents.capturePage();
        requireLiveBrowser(target);
        const size = image.getSize();
        const png = image.toPNG();
        if (!size.width || !size.height || !png.byteLength) fail('DRIVER_ERROR', 'The browser target produced an empty capture.');
        return { pngBase64: png.toString('base64'), width: size.width, height: size.height };
      }
      const bindingId = await requireLiveWindow(target);
      const frame = await deps.native!.captureWindow(bindingId);
      await requireLiveWindow(target);
      return { pngBase64: frame.data.toString('base64'), width: frame.width, height: frame.height };
    },
    async dispatch(payload) {
      const action = payload.action as { actionId: string; action: string; target: Identity; redactedParameters?: Record<string, unknown> } | undefined;
      if (!action || typeof action !== 'object') fail('INVALID_INPUT', 'The control action is malformed.');
      const target = action.target as Identity;
      const supplied = payload.executionParameters;
      const params = supplied && typeof supplied === 'object' && !Array.isArray(supplied) ? supplied as Record<string, unknown> : action.redactedParameters ?? {};
      if (target.kind === 'APPLICATION') {
        // No proven selected-target native input exists this milestone —
        // refuse rather than reach for global injection (mandate).
        fail('CONTROL_OP_UNSUPPORTED', 'Native window input is not supported by this driver.');
      }
      const { browser } = requireLiveBrowser(target);
      if (!browser.focused()) fail('TARGET_MISMATCH', 'The consented browser target no longer holds proven focus.');
      const contents = browser.contents;
      const kind = String(action.action);
      if (kind === 'CLICK') {
        if (typeof params.x !== 'number' || !Number.isFinite(params.x) || typeof params.y !== 'number' || !Number.isFinite(params.y)) fail('INVALID_INPUT', 'A click needs numeric coordinates.');
        const x = params.x, y = params.y;
        contents.sendInputEvent({ type: 'mouseMove', x, y });
        contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
        contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      } else if (kind === 'TYPE') {
        if (Object.keys(params).some(key => CREDENTIAL_PARAMETER.test(key))) fail('CAPABILITY_DENIED', 'Credentials must use the secure human handoff.');
        const parsed = controlTypeParametersV1Schema.safeParse(params);
        if (!parsed.success) fail('INVALID_INPUT', 'Typed text must be 1-2000 characters.');
        if (CREDENTIAL_PARAMETER.test(parsed.data.text)) fail('CAPABILITY_DENIED', 'Credentials must use the secure human handoff.');
        for (const char of parsed.data.text) contents.sendInputEvent({ type: 'char', keyCode: char });
      } else if (kind === 'KEYPRESS') {
        if (typeof params.key !== 'string' || !/^[A-Za-z0-9]{1,32}$/.test(params.key)) fail('INVALID_INPUT', 'A keypress needs a single named key.');
        const keyCode = params.key;
        const modifiers = Array.isArray(params.modifiers) ? (params.modifiers as unknown[]).filter((m): m is string => typeof m === 'string' && ['shift', 'control', 'alt', 'meta'].includes(m)) : [];
        contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
        contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      } else if (kind === 'NAVIGATE') {
        if (typeof params.url !== 'string' || !params.url.length || params.url.length > 4096) fail('INVALID_INPUT', 'Navigation requires a valid URL string.');
        const url = params.url;
        if (!(await deps.allowNavigateUrl(url))) fail('CAPABILITY_DENIED', 'Only public HTTP and HTTPS pages are allowed.');
        const { browser: liveBrowser } = requireLiveBrowser(target);
        if (!liveBrowser.focused()) fail('TARGET_MISMATCH', 'The consented browser target no longer holds proven focus.');
        await liveBrowser.contents.loadURL(url);
        liveBrowser.navigated?.();
      } else {
        // UPLOAD/DOWNLOAD are session-blocked surfaces; unknown kinds are
        // classified before the driver — either way refuse here too.
        fail('CONTROL_OP_UNSUPPORTED', `The driver does not support ${kind}.`);
      }
      return { receipt: `gen-v1-browser:${action.actionId}` };
    },
    async cancel(payload) {
      const target = payload.target as Identity;
      if (target.kind === 'APPLICATION') {
        await releaseBinding(windowBinding(target));
      }
      return {};
    },
  };

  return {
    async close() {
      closed = true;
      for (const waiter of registrations.values()) waiter.reject(new Error('The control bridge was disconnected.'));
      await Promise.allSettled([...bindings.keys()].map(releaseBinding));
    },
    async handleCall(value) {
      if (closed || value.token !== deps.token) return false;
      if (value.type === 'harness.control.register.result' && typeof value.requestId === 'string') {
        const waiter = registrations.get(value.requestId);
        if (!waiter) return false;
        waiter.resolve(value);
        return true;
      }
      if (value.type !== 'harness.control.call') return false;
      const requestId = String(value.requestId ?? '');
      const op = String(value.op ?? '');
      const payload = (value.payload ?? {}) as Record<string, unknown>;
      const reply = async (body: Record<string, unknown>) => deps.send({ type: 'harness.control.result', token: deps.token, requestId, ...body });
      const handler = ops[op];
      if (!handler) { await reply({ error: { code: 'INVALID_INPUT', message: `Unknown control driver operation: ${op}` } }); return true; }
      try { await reply({ result: await handler(payload) }); }
      catch (error) {
        const known = error as ControlBridgeError;
        await reply({ error: { code: typeof known.code === 'string' ? known.code : 'DRIVER_ERROR', message: String(error instanceof Error ? error.message : error).slice(0, 500) } });
      }
      return true;
    },
    async register() {
      const artifactSha256 = await fileSha256(deps.artifactPath);
      const adapterModuleSha256 = deps.adapterModulePath
        ? deps.adapterModuleSha256 ?? await fileSha256(deps.adapterModulePath)
        : null;
      const manifest = {
        driverId: 'gen-v1-windows-control-bridge',
        artifact: deps.artifactPath,
        artifactSha256,
        adapterModule: deps.adapterModulePath,
        adapterModuleSha256,
        // The app-owned chooser binds window objects authoritatively (held
        // capture items), so 'native-window' registers whenever the approved
        // addon is loaded (fixture-qualified; HOLD_PICKER_BINDING still covers
        // the system picker's pickTarget).
        apiProtocols: deps.native ? ['browser-tab', 'native-window'] : ['browser-tab'],
        backendProofRef: `electron/${deps.apiVersion}`,
        targetIdentityFormat: 'gen-v1.control-target.v1',
        captureBounds: { maxWidth: 8192, maxHeight: 8192, maxBytes: 33554432 },
        stopRoute: 'HOST_CANCEL',
      };
      requireConnection();
      const requestId = `control-register-${randomUUID()}`;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await new Promise<Record<string, unknown>>((resolve, reject) => {
          registrations.set(requestId, { resolve, reject });
          timer = setTimeout(() => reject(new Error('The backend did not acknowledge the control driver registration.')), 15000);
          void Promise.resolve(deps.send({ type: 'harness.control.register', token: deps.token, requestId, manifest }))
            .catch(error => reject(error instanceof Error ? error : new Error(String(error))));
        });
        const failure = result.error as { message?: unknown } | undefined;
        if (failure) throw new Error(String(failure.message ?? 'The control driver registration failed.').slice(0, 500));
        return { registered: result.registered === true };
      } finally {
        clearTimeout(timer);
        registrations.delete(requestId);
      }
    },
  };
}

function fileSha256Sync(path: string): string {
  const fd = openSync(path, 'r'), digest = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      digest.update(buffer.subarray(0, bytesRead));
    }
    return digest.digest('hex');
  } finally { closeSync(fd); }
}

/** Loads only the native addon at the package path, after checking its build digest. */
export function loadWindowsWindowBridge(artifactPath: string, expectedSha256: string): WindowsWindowBridge | null {
  try {
    if (!isAbsolute(artifactPath) || basename(artifactPath) !== 'windows-control-bridge.node' || !lstatSync(artifactPath).isFile()) return null;
    if (fileSha256Sync(artifactPath) !== expectedSha256) return null;
    const require = createRequire(import.meta.url);
    const addon = require(artifactPath) as Partial<WindowsWindowBridge>;
    if (typeof addon.pickWindow !== 'function' || typeof addon.listWindows !== 'function' || typeof addon.windowIdentity !== 'function' || typeof addon.captureWindow !== 'function' || typeof addon.dropBinding !== 'function') return null;
    return addon as WindowsWindowBridge;
  } catch {
    return null;
  }
}
