import {useEffect,useRef,useState} from 'react';
import {ExternalLink} from 'lucide-react';
import {useDesktop} from './desktop-context';
import {toast} from '../../../packages/ui-shell/Toast';
import type {DesktopLoginItemState} from '../../../packages/desktop-contract/index';

// "Start at sign-in" — Windows packaged desktop only. The switch mirrors the real
// OS login-item state, including Windows Startup-apps disablement; the persisted
// "start hidden" choice is applied by the main process at launch.
export function StartupSettings() {
  const desktop = useDesktop();
  const bridge = desktop?.bridge.loginItem && desktop.bridge.setLoginItem ? desktop.bridge : undefined;
  const [state, setState] = useState<DesktopLoginItemState | null>(null);
  const [busy, setBusy] = useState(false);
  const masterRef = useRef<HTMLButtonElement>(null);
  const subRowFocus = useRef(false);
  useEffect(() => {
    if (!bridge?.loginItem) return;
    let alive = true;
    void bridge.loginItem().then(value => { if (alive) setState(value); }).catch(() => {});
    return () => { alive = false; };
  }, [bridge]);
  const change = async (openAtLogin: boolean, startHidden: boolean) => {
    if (!bridge?.setLoginItem || busy) return;
    setBusy(true);
    try { setState(await bridge.setLoginItem({ openAtLogin, startHidden })); }
    catch {
      toast("Couldn't change the sign-in setting. Windows didn't accept the change.", { tone: 'error' });
      await bridge.loginItem?.().then(setState).catch(() => {});
    } finally { setBusy(false); }
  };
  const available = state?.available === true;
  const effective = available && state.openAtLogin && state.enabledByWindows;
  // When the sub-row unmounts while focus is inside it, focus collapses to the
  // document body; restore it to the surviving master switch instead.
  useEffect(() => {
    if (!effective && subRowFocus.current) {
      subRowFocus.current = false;
      masterRef.current?.focus();
    }
  }, [effective]);
  return <><section className="settings-row" data-setting-id="start-at-sign-in" aria-busy={busy || undefined}>
    <div className="settings-row-copy"><h3>Start at sign-in</h3>
      {!available && <p>Available in the installed app.</p>}
      {available && <p>Open Gen V1 when you sign in to Windows so tasks are ready.
        {state.openAtLogin && !state.enabledByWindows && <> Windows disabled startup for this app. Re-enable it or turn the switch on again. <button type="button" className="quiet" disabled={busy} onClick={() => void bridge!.openStartupApps?.().catch(() => {})}>Open Startup apps<ExternalLink size={12}/></button></>}
      </p>}
    </div>
    {available && <div className="settings-row-control">
      <button type="button" role="switch" className="settings-switch" aria-label="Start at sign-in" aria-checked={effective} disabled={busy} ref={masterRef} onClick={() => void change(!effective, state.startHidden)}><span/></button>
    </div>}
  </section>
  {effective && <section className="settings-row" onFocusCapture={() => { subRowFocus.current = true; }} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) subRowFocus.current = false; }}>
    <div className="settings-row-copy"><h3>Start hidden in tray</h3><p>No window opens at sign-in.</p></div>
    <div className="settings-row-control"><button type="button" role="switch" className="settings-switch" aria-label="Start hidden in tray" aria-checked={state.startHidden} disabled={busy} onClick={() => void change(true, !state.startHidden)}><span/></button></div>
  </section>}</>;
}
