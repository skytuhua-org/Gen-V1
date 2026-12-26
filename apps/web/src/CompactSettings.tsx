import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type RefObject } from 'react';
import { getPreferences } from '../../../packages/contracts/preferences';
import { ErrorState } from '../../../packages/ui-shell/Feedback';
import { errorMessage } from '../../../packages/ui-shell/format-utils';
import { loadCompactSettings } from './compact-settings-data';
import { EnvironmentSettings } from './EnvironmentSettings';
import { LoadingState } from './LoadingState';
import { SettingsView, type SettingsActions } from './Settings';
import type { SettingsData } from './settings-data';
import { applyTheme, useAppearance } from './useAppearance';
import { SettingsSkeleton } from './ViewSkeletons';
import { withTimeout } from './with-timeout';

const SETTINGS_LOAD_ERROR = "Settings didn't load. Check your connection and try again.";

export type CompactSettingsProps = Pick<SettingsActions, 'close' | 'addResource' | 'initialSection' | 'environmentSettings'> & {
  /** Host identity. Changing it disposes this Settings view and its metadata scope. */
  scopeKey: string;
  /** Dialog heading that receives focus when the bounded load enters its error state. */
  headingRef?: RefObject<HTMLHeadingElement | null>;
};

export function CompactSettings({ scopeKey, ...actions }: CompactSettingsProps) {
  return <ScopedSettings key={scopeKey} {...actions}/>;
}

function ScopedSettings({ headingRef, ...actions }: Omit<CompactSettingsProps, 'scopeKey'>) {
  const [data, setData] = useState<SettingsData>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const read = useRef<AbortController | null>(null);
  const lifetime = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    lifetime.current?.signal.throwIfAborted();
    const request = ++generation.current;
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    setLoading(true);
    setError('');
    try {
      const next = await withTimeout(loadCompactSettings(controller.signal), 8_000).catch(cause => {
        if (cause instanceof Error && cause.message === 'settings-load-timeout') {
          controller.abort();
          throw new Error(SETTINGS_LOAD_ERROR);
        }
        throw cause;
      });
      controller.signal.throwIfAborted();
      if (generation.current === request) setData(next);
    } catch (cause) {
      if (generation.current === request) setError(errorMessage(cause, 'Settings could not load.'));
      throw cause;
    } finally {
      if (generation.current === request) setLoading(false);
    }
  }, []);

  useLayoutEffect(() => {
    lifetime.current = new AbortController();
    void refresh().catch(() => {});
    return () => {
      generation.current++;
      read.current?.abort();
      lifetime.current?.abort();
    };
  }, [refresh]);

  useEffect(() => {
    if (error) headingRef?.current?.focus({ preventScroll: true });
  }, [error, headingRef]);

  return (
    <>
      {error && (
        <ErrorState
          className="notice error-text"
          message={error}
          retryLabel="Reload settings"
          busy={loading}
          onRetry={() => void refresh().catch(() => {})}
        >
          <p style={{ fontSize: '12px', color: 'var(--muted)' }}>If this keeps happening, reload the app.</p>
        </ErrorState>
      )}
      <LoadingState pending={loading} hasContent={Boolean(data)} label="Opening settings…" skeleton={<SettingsSkeleton/>} className="view-loading-state">
        {data && (
          <AcceptedSettings
            {...actions}
            data={data}
            modelError=""
            refresh={refresh}
            loadModels={async () => {}}
            environmentSettings={actions.environmentSettings ?? <EnvironmentSettings/>}
          />
        )}
      </LoadingState>
    </>
  );
}

function AcceptedSettings(props: ComponentProps<typeof SettingsView>) {
  useAppearance(getPreferences(props.data.settings));
  const theme = props.data.settings.theme;
  useLayoutEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => applyTheme(theme);
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);
  return <SettingsView {...props}/>;
}
