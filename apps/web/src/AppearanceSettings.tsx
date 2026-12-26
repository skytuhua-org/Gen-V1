import { type CSSProperties, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { PROJECT_PALETTE, type ProjectAccent, type UiPreferences } from '../../../packages/contracts/preferences';
import { Select } from '../../../packages/ui-shell/Select';
import { PickerGroup } from './PickerGroup';
import { applyAppearance, applyTheme, type Theme } from './useAppearance';
import './appearance-settings.css';

function AppearanceRow({ id, label, description, children }: { id: string; label: string; description?: string; children: ReactNode }) {
  return (
    <section className="settings-row" data-setting-id={id}>
      <div className="settings-row-copy">
        <h2>{label}</h2>
        {description && <p>{description}</p>}
      </div>
      <div className="settings-row-control">{children}</div>
    </section>
  );
}

export function AppearanceSettings({
  preferences,
  theme,
  busy,
  save,
  advancedOpen = false,
  onAdvancedOpenChange,
}: {
  preferences: UiPreferences;
  theme: Theme;
  busy: boolean;
  save: (patch: Partial<UiPreferences>, theme?: Theme) => Promise<boolean>;
  advancedOpen?: boolean;
  onAdvancedOpenChange?: (open: boolean) => void;
}) {
  const update = (patch: Partial<UiPreferences>) => {
    applyAppearance({ ...preferences, ...patch });
    void save(patch);
  };
  const changeTheme = (next: Theme) => {
    applyTheme(next);
    void save({}, next);
  };
  return (
    <div className="appearance-settings">
      <AppearanceRow id="appearance-theme" label="Theme">
        <Select
          aria-label="Theme"
          disabled={busy}
          value={theme}
          options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'System' }]}
          onValueChange={value => changeTheme(value as Theme)}
        />
      </AppearanceRow>
      <AppearanceRow id="appearance-appearanceAccent" label="Accent">
        <PickerGroup
          className="color-swatches"
          label="Accent"
          value={preferences.appearanceAccent}
          pending={busy}
          options={Object.entries(PROJECT_PALETTE).map(([name, color]) => ({
            id: name,
            label: `${name} accent`,
            className: 'color-swatch',
            style: { '--swatch': color } as CSSProperties,
            content: preferences.appearanceAccent === name && <Check size={12} aria-hidden="true"/>,
          }))}
          onChange={name => update({ appearanceAccent: name as ProjectAccent })}
        />
      </AppearanceRow>
      <AppearanceRow id="appearance-density" label="Density">
        <Select
          aria-label="Density"
          disabled={busy}
          value={preferences.density}
          options={[
            { value: 'compact', label: 'Compact' },
            { value: 'comfortable', label: 'Comfortable' },
            { value: 'touch', label: 'Touch' },
          ]}
          onValueChange={value => update({ density: value as UiPreferences['density'] })}
        />
      </AppearanceRow>
      <AppearanceRow id="chat-width" label="Chat width">
        <Select
          aria-label="Chat width"
          disabled={busy}
          value={preferences.chatWidth}
          options={[
            { value: 'comfortable', label: 'Narrow (680 px)' },
            { value: 'wide', label: 'Wide (760 px)' },
            { value: 'full', label: 'Full width' },
          ]}
          onValueChange={value => update({ chatWidth: value as UiPreferences['chatWidth'] })}
        />
      </AppearanceRow>
      <details
        className="settings-advanced"
        data-settings-advanced="appearance"
        open={advancedOpen}
        onToggle={event => onAdvancedOpenChange?.(event.currentTarget.open)}
      >
        <summary>Advanced</summary>
        <div className="settings-advanced-body">
          <AppearanceRow id="appearance-motion" label="Motion">
            <Select
              aria-label="Motion"
              disabled={busy}
              value={preferences.motion}
              options={[
                { value: 'system', label: 'System' },
                { value: 'reduced', label: 'Reduced' },
                { value: 'off', label: 'Off' },
              ]}
              onValueChange={value => update({ motion: value as UiPreferences['motion'] })}
            />
          </AppearanceRow>
          <AppearanceRow id="appearance-contrast" label="High contrast">
            <button
              type="button"
              role="switch"
              className="settings-switch"
              aria-label="High contrast"
              aria-checked={preferences.contrast === 'high'}
              disabled={busy}
              onClick={() => update({ contrast: preferences.contrast === 'high' ? 'normal' : 'high' })}
            >
              <span/>
            </button>
          </AppearanceRow>
          <AppearanceRow id="diff-color-scheme" label="Diff colours">
            <Select
              aria-label="Diff colours"
              disabled={busy}
              value={preferences.diffColors}
              options={[
                { value: 'red-green', label: 'Red and green' },
                { value: 'blue-orange', label: 'Blue and orange' },
              ]}
              onValueChange={value => update({ diffColors: value as UiPreferences['diffColors'] })}
            />
          </AppearanceRow>
          <AppearanceRow id="word-wrap" label="Code line wrap">
            <button
              type="button"
              role="switch"
              className="settings-switch"
              aria-label="Code line wrap"
              aria-checked={preferences.wordWrap}
              disabled={busy}
              onClick={() => update({ wordWrap: !preferences.wordWrap })}
            >
              <span/>
            </button>
          </AppearanceRow>
        </div>
      </details>
    </div>
  );
}
