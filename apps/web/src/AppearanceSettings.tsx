import type { CSSProperties } from 'react';
import { Check } from 'lucide-react';
import { PROJECT_PALETTE, type ProjectAccent, type UiPreferences } from '../../../packages/contracts/preferences';
import type { Theme } from '../../../packages/contracts/settings-transfer';
import { Select } from '../../../packages/ui-shell/Select';
import { PickerGroup } from './PickerGroup';
import { SettingsRow, SettingsSection, SettingsSwitch } from './settings-controls';
import './appearance-settings.css';

/** Every change saves at once; the accepted settings then restyle the app through useAppearance. */
export function AppearanceSettings({
  preferences,
  theme,
  busy,
  save,
}: {
  preferences: UiPreferences;
  theme: Theme;
  busy: boolean;
  save: (patch: Partial<UiPreferences>, theme?: Theme) => Promise<boolean>;
}) {
  const choices = (
    id: string,
    key: keyof UiPreferences,
    label: string,
    description: string,
    options: readonly (readonly [string, string])[],
  ) => (
    <SettingsRow
      id={id}
      title={label}
      description={description}
      control={
        <Select
          aria-label={label}
          value={String(preferences[key])}
          disabled={busy}
          options={options.map(([value, text]) => ({ value, label: text }))}
          onValueChange={value => void save({ [key]: value })}
        />
      }
    />
  );

  const toggle = (
    id: string,
    label: string,
    description: string,
    checked: boolean,
    patch: Partial<UiPreferences>,
  ) => (
    <SettingsRow
      id={id}
      title={label}
      description={description}
      control={
        <SettingsSwitch
          label={label}
          checked={checked}
          busy={busy}
          onToggle={() => void save(patch)}
        />
      }
    />
  );

  return (
    <div className="appearance-settings">
      <SettingsSection title="Theme and color">
        <SettingsRow
          id="appearance-theme"
          title="Theme"
          description="Match your system or pick light or dark."
          control={
            <Select
              aria-label="Theme"
              disabled={busy}
              value={theme}
              options={[
                { value: 'dark', label: 'Dark' },
                { value: 'light', label: 'Light' },
                { value: 'system', label: 'System' },
              ]}
              onValueChange={value => void save({}, value as Theme)}
            />
          }
        />
        <SettingsRow
          id="appearance-appearanceAccent"
          title="Accent"
          description="Color used for active controls and highlights."
          control={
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
                content: preferences.appearanceAccent === name && <Check size={12} aria-hidden="true" />,
              }))}
              onChange={name => void save({ appearanceAccent: name as ProjectAccent })}
            />
          }
        />
        {choices('appearance-density', 'density', 'Density', 'Spacing and height of controls and rows.', [
          ['compact', 'Compact'],
          ['comfortable', 'Comfortable'],
          ['touch', 'Touch'],
        ])}
      </SettingsSection>

      <SettingsSection title="Display">
        {choices('appearance-motion', 'motion', 'Motion', 'Control transitions and animations.', [
          ['system', 'System'],
          ['reduced', 'Reduced'],
          ['off', 'Off'],
        ])}
        {toggle(
          'appearance-contrast',
          'High contrast',
          'Increase border and text contrast across the app.',
          preferences.contrast === 'high',
          { contrast: preferences.contrast === 'high' ? 'normal' : 'high' },
        )}
      </SettingsSection>

      <SettingsSection title="Code and diffs">
        {choices('diff-color-scheme', 'diffColors', 'Diff colors', 'Colors for added and removed lines.', [
          ['red-green', 'Red and green'],
          ['blue-orange', 'Blue and orange'],
        ])}
        {toggle(
          'word-wrap',
          'Code line wrap',
          'Wrap long lines instead of scrolling sideways.',
          preferences.wordWrap,
          { wordWrap: !preferences.wordWrap },
        )}
      </SettingsSection>
    </div>
  );
}
