import { useCallback, useEffect, useRef, useState } from 'react';
import { withTimeout } from './with-timeout';
import { LoadingState } from './LoadingState';
import { SettingsSkeleton } from './ViewSkeletons';
import { ErrorState } from '../../../packages/ui-shell/Feedback';

export const SETTINGS_LOAD_ERROR = "Settings didn't load. Check your connection and try again.";

/** Lazy settings-surface module loader. The resolved component is cached at
 *  module scope so the chunk loads once per app run; each mount races the import
 *  against an 8-second timeout, surfaces a retryable error state and aborts the
 *  race on unmount. The import thunk and cache are read through a latest ref so
 *  the load callback keeps the original stable identity. */
export function useSettingsModule<T>(importer: () => Promise<T>, cache: { current: T | undefined }) {
  const [Module, setModule] = useState(() => cache.current), [error, setError] = useState(''), [reloading, setReloading] = useState(false);
  const read = useRef<AbortController | null>(null);
  const latest = useRef({ importer, cache });
  latest.current = { importer, cache };
  const load = useCallback(() => {
    const controller = new AbortController();
    read.current = controller;
    setReloading(true);
    void withTimeout(latest.current.importer(), 8_000, controller.signal).then(module => { latest.current.cache.current = module; if (!controller.signal.aborted) setModule(() => module); }).catch(cause => { if (!controller.signal.aborted) { setError(SETTINGS_LOAD_ERROR); setReloading(false); if (cause instanceof Error && cause.message === 'settings-load-timeout') controller.abort(); } }).finally(() => { if (!controller.signal.aborted) setReloading(false); });
  }, []);
  useEffect(() => {
    if (Module) return;
    load();
    return () => { read.current?.abort(); };
  }, [Module, load]);
  const retry = () => { setError(''); load(); };
  return { Module, error, reloading, retry };
}

/** Shared fallback for lazy settings surfaces: a retryable load error with
 *  recovery guidance, or the opening skeleton while the chunk is in flight. */
export function SettingsModuleFallback({ error, reloading, retry }: { error: string; reloading: boolean; retry: () => void }) {
  return error
    ? <ErrorState message={error} retryLabel="Reload settings" busy={reloading} onRetry={retry}><p style={{fontSize: '12px', color: 'var(--muted)'}}>If this keeps happening, reload the app.</p></ErrorState>
    : <LoadingState pending hasContent={false} label="Opening settings…" skeleton={<SettingsSkeleton/>} className="view-loading-state"/>;
}
