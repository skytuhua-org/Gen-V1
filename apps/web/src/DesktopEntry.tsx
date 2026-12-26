import { useEffect, useState } from 'react';
import type { DesktopContext } from '../../../packages/desktop-contract';
import { parseDesktopSurface } from '../../../packages/desktop-contract';
import { errorMessage } from '../../../packages/ui-shell/format-utils';
import { App } from './App';
import { DesktopProvider } from './desktop-context';
import { ZoomIndicator } from './ZoomIndicator';
import { SurfaceBoundary } from './SurfaceBoundary';
import './desktop.css';

export function DesktopEntry() {
  const bridge = window.harnessDesktop;
  const [context, setContext] = useState<DesktopContext | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    void bridge.getContext().then(value => {
      const surface = parseDesktopSurface(value.surface);
      if (alive) setContext({ ...value, surface });
    }).catch(cause => {
      if (alive) setError(errorMessage(cause, 'The desktop window could not open.'));
    });
    return () => { alive = false; };
  }, [bridge]);
  const linked = new URLSearchParams(location.search).get('thread');
  if (!bridge) return <SurfaceBoundary resetKey="browser-app" label="workspace"><App chat={linked ? { threadId: linked } : undefined} /></SurfaceBoundary>;
  if (!context) return <main className="desktop-surface"><p role={error ? 'alert' : 'status'}>{error || 'Opening desktop window…'}</p></main>;
  return (
    <DesktopProvider bridge={bridge} context={context}>
      <ZoomIndicator />
      <SurfaceBoundary resetKey="main" label="workspace">
        <App chat={context.surface.kind === 'thread' ? { threadId: context.surface.threadId } : undefined} />
      </SurfaceBoundary>
    </DesktopProvider>
  );
}
