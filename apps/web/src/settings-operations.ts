export interface SettingsFocusToken { key: string; settingId: string; active: HTMLElement }

const settingsControl = 'button, input, textarea, select, a[href], summary, [tabindex]';
const escapeSelector = (value: string) => typeof CSS === 'undefined' ? value.replace(/["\\]/g, '\\$&') : CSS.escape(value);
const settingsFocusKey = (element: HTMLElement) => [
  element.getAttribute('aria-label') ?? (element.textContent ?? '').replace(/\s+/g, ' ').trim(),
  element.getAttribute('role') ?? '', element.getAttribute('type') ?? '', element.id,
].join('\u001f');

const usableSettingsControl = (element: HTMLElement) => {
  if (element.tabIndex < 0 || element.matches(':disabled') || !element.getClientRects().length || element.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
  const visibility = element.ownerDocument.defaultView?.getComputedStyle(element).visibility;
  return visibility !== 'hidden' && visibility !== 'collapse';
};

const settingsElement = (value: unknown): value is HTMLElement => typeof value === 'object' && value !== null && (value as HTMLElement).nodeType === 1 && typeof (value as HTMLElement).focus === 'function';

export function captureSettingsFocus(root: HTMLElement): SettingsFocusToken | null {
  const active = root.ownerDocument.activeElement;
  if (!settingsElement(active) || !root.contains(active)) return null;
  return { active, settingId: active.closest<HTMLElement>('[data-setting-id]')?.dataset.settingId ?? '', key: settingsFocusKey(active) };
}

export function restoreSettingsFocus(root: HTMLElement, token: SettingsFocusToken | null, deferred = false): boolean {
  if (!token || !root.isConnected || !root.closest('dialog[open]')) return false;
  const current = root.ownerDocument.activeElement;
  if (settingsElement(current) && current.closest('.ui-popover')) return true;
  if (token.active.isConnected && root.contains(token.active)) {
    // A shortcut row takes the focus itself after Escape; going back into its field would trap Escape there.
    if (usableSettingsControl(token.active) || token.active.matches('[data-setting-id^="harness-keybinding-"]')) {
      token.active.focus({ preventScroll: true });
      return true;
    }
    if (!deferred) return false;
  }
  const row = token.settingId ? root.querySelector<HTMLElement>(`[data-setting-id="${escapeSelector(token.settingId)}"]`) : null;
  if (row) {
    const controls = [...row.querySelectorAll<HTMLElement>(settingsControl)].filter(usableSettingsControl);
    const target = controls.find(element => settingsFocusKey(element) === token.key) ?? controls[0];
    if (target) { target.focus({ preventScroll: true }); return true; }
    if (row.tabIndex >= 0) { row.focus({ preventScroll: true }); return true; }
  }
  const content = root.querySelector<HTMLElement>('.settings-content');
  if (content) {
    if (content.tabIndex < 0) content.tabIndex = -1;
    content.focus({ preventScroll: true });
    return true;
  }
  return false;
}

const trackSettingsFocusLoss = (root: HTMLElement, token: SettingsFocusToken | null) => {
  if (!token) return { automaticFocusLoss: () => false, stopTracking: () => {} };
  let automatic = false, deliberate = false, listening = true;
  const focusout = (event: FocusEvent) => {
    if (event.target === token.active && !event.relatedTarget) automatic = true;
    else if (automatic && event.relatedTarget) deliberate = true;
  };
  const stopTracking = () => {
    if (!listening) return;
    listening = false;
    root.ownerDocument.removeEventListener('focusout', focusout, true);
  };
  root.ownerDocument.addEventListener('focusout', focusout, true);
  return { automaticFocusLoss: () => automatic && !deliberate, stopTracking };
};

const activeSettingsFocus = () => {
  if (typeof document === 'undefined' || !settingsElement(document.activeElement)) return null;
  const root = document.activeElement.closest<HTMLElement>('.settings-layout');
  if (!root) return null;
  const token = captureSettingsFocus(root);
  return { root, token, ...trackSettingsFocusLoss(root, token) };
};

const restoreSettingsFocusWhenReady = (root: HTMLElement, token: SettingsFocusToken | null, frames = 12) => {
  const view = root.ownerDocument.defaultView;
  const attempt = (remaining: number) => {
    if (!token || !root.isConnected || !root.closest('dialog[open]')) return;
    const activeUnavailable = token.active.isConnected && root.contains(token.active) && !usableSettingsControl(token.active);
    if (activeUnavailable && remaining > 0) {
      view?.requestAnimationFrame(() => attempt(remaining - 1));
      return;
    }
    if (restoreSettingsFocus(root, token, true)) return;
    if (remaining > 0) view?.requestAnimationFrame(() => attempt(remaining - 1));
  };
  attempt(frames);
};

type ActiveSettingsFocus = NonNullable<ReturnType<typeof activeSettingsFocus>>;

const restoreWhenSettled = (promise: Promise<unknown>, focus: ActiveSettingsFocus | null) => {
  if (!focus) return;
  const restore = () => {
    const automaticLoss = focus.automaticFocusLoss();
    focus.stopTracking();
    const current = focus.root.ownerDocument.activeElement;
    // The user may move to another settings control while the refresh is in
    // flight. That newer focus is authoritative. A focusout without a target is
    // the browser/modal recovery from this control disabling, so that automatic
    // landing spot does not count as a deliberate move.
    if (!automaticLoss && settingsElement(current) && focus.root.contains(current) && usableSettingsControl(current)) return;
    if (restoreSettingsFocus(focus.root, focus.token)) return;
    restoreSettingsFocusWhenReady(focus.root, focus.token);
  };
  void promise.then(restore, restore);
};

/** Settings writes retain their owning view until the accepted metadata is read. */
const pending = new Set<Promise<unknown>>();

function withSettingsFocusRetention<T>(operation: () => Promise<T>): Promise<T> {
 const focus = activeSettingsFocus();
 const request = operation();
 restoreWhenSettled(request, focus);
 return request;
}

export function settingsOperation<T>(operation: () => Promise<T>, options?: { retainFocus?: boolean }): Promise<T> {
 const request = options?.retainFocus === false ? operation() : withSettingsFocusRetention(operation);
 pending.add(request);
 void request.then(() => pending.delete(request), () => pending.delete(request));
 return request;
}

export async function settleSettingsOperations(): Promise<void> {
 // Individual write failures surface through their own callers; the handoff
 // guard only needs every pending write to reach a settled state.
 while (pending.size) await Promise.allSettled([...pending]);
}

/** A settled write whose post-save view refresh failed — the value persisted. */
export class SettingsRefreshError extends Error {
 constructor(readonly cause: unknown) { super('The setting was saved, but the settings view could not refresh.'); this.name = 'SettingsRefreshError'; }
}

/** The write is the save acknowledgment: it alone holds the handoff guard and
 * alone decides failure. A pending or failed refresh neither reports a saved
 * value as failed nor keeps navigation/close waiting; one bounded retry covers
 * a transient read failure before the saved-but-stale status is exposed. */
export async function persistSettingsChange(write: () => Promise<unknown>, refresh: () => Promise<unknown>): Promise<void> {
 const focus = activeSettingsFocus();
 try {
  await settingsOperation(write, { retainFocus: false });
  try { await refresh(); }
  catch {
   try { await refresh(); }
   catch (cause) { throw new SettingsRefreshError(cause); }
  }
 } finally {
  focus?.stopTracking();
  if (focus && !restoreSettingsFocus(focus.root, focus.token)) restoreSettingsFocusWhenReady(focus.root, focus.token);
 }
}
