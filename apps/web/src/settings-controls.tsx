import { useEffect, useId, useState, type ReactNode } from 'react';
import { DEFAULT_PREFERENCES, type UiPreferences } from '../../../packages/contracts/preferences';
import { Select } from '../../../packages/ui-shell/Select';
import { useDesktop } from './desktop-context';
import { SETTINGS_ROWS, type SettingsInventoryRow } from './settings-inventory';
import {
  PREFERENCE_BINDINGS,
  MODIFIER_REQUIRED_BINDINGS,
  captureKeyForChord,
  chordNeedsModifier,
  findChordConflict,
  isReservedChord,
  resolveKeybindingsForPlatform,
} from './keyboard-bindings';

export interface PreferenceRowDefinition {
  key: keyof UiPreferences;
  options?: readonly string[];
  labels?: readonly string[];
  description?: string;
  desktopOnly?: boolean;
}

export const PREFERENCE_ROWS: Record<string, PreferenceRowDefinition> = {
  'send-shortcut': {
    key: 'sendShortcut',
    options: ['enter', 'mod-enter-multiline', 'mod-enter'],
    labels: ['Enter', 'Ctrl / ⌘ Enter (multiline)', 'Ctrl / ⌘ Enter'],
    description: 'Shift+Enter always adds a new line.',
  },
  'composer-spellcheck': {
    key: 'composerSpellcheck',
    description: 'Underline misspelled words as you type.',
  },
  'thread-notifications': {
    key: 'threadNotifications',
    options: ['off', 'notifications', 'sound', 'both'],
    labels: ['Off', 'Popups', 'Sound', 'Popups and sound'],
    description: 'Alert you when a chat finishes, fails, or needs you.',
    desktopOnly: true,
  },
  'time-format': {
    key: 'timeFormat',
    options: ['system', '12h', '24h'],
    labels: ['System', '12 hour', '24 hour'],
    description: 'Choose how timestamps appear across the app.',
  },
  'in-app-notifications': {
    key: 'inAppNotifications',
    description: 'Show a toast when another chat needs you while the app is open.',
    desktopOnly: true,
  },
  'notification-preview': {
    key: 'notificationPreview',
    options: ['full', 'title', 'private'],
    labels: ['Message preview', 'Title only', 'Private'],
    description: 'Choose what appears inside system popups.',
    desktopOnly: true,
  },
  'keep-awake-tasks': {
    key: 'keepAwakeTasks',
    description: 'Prevent sleep while a task runs. The screen can still turn off.',
    desktopOnly: true,
  },
  'skill-learning-enabled': {
    key: 'learningEnabled',
    description: 'Save useful steps as reusable skills. Uses your subscription.',
  },
};

export const rowTitle = (id: string) => SETTINGS_ROWS.find(item => item.id === id)?.title ?? id;

export function SettingsSection({
  title,
  action,
  description,
  plain = false,
  id,
  children,
}: {
  title: string;
  action?: ReactNode;
  description?: ReactNode;
  plain?: boolean;
  id?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className="settings-section" aria-labelledby={headingId} data-setting-id={id}>
      <div className="settings-section-header">
        <div className="settings-section-titles">
          <h2 id={headingId} className="settings-section-heading">{title}</h2>
          {description ? <p className="settings-section-description">{description}</p> : null}
        </div>
        {action ? <div className="settings-section-action">{action}</div> : null}
      </div>
      {plain ? children : <div className="settings-box">{children}</div>}
    </section>
  );
}

export function SettingsRow({
  id,
  title,
  description,
  control,
  tabIndex,
  className,
}: {
  id?: string;
  title: string;
  description?: ReactNode;
  control?: ReactNode;
  tabIndex?: number;
  className?: string;
}) {
  return (
    <div
      className={className ? `settings-row ${className}` : 'settings-row'}
      data-setting-id={id}
      tabIndex={tabIndex}
    >
      <div className="settings-row-copy">
        <h3>{title}</h3>
        {description ? <p>{description}</p> : null}
      </div>
      {control !== undefined && control !== null ? (
        <div className="settings-row-control">{control}</div>
      ) : null}
    </div>
  );
}

export function SettingsSwitch({
  label,
  checked,
  onToggle,
  busy = false,
  disabled = false,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
  busy?: boolean;
  disabled?: boolean;
}) {
  const off = busy || disabled;
  // Keep keyboard focus on the switch during a write so a repeat press can't activate Close.
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      aria-disabled={busy || undefined}
      disabled={disabled}
      className="settings-switch"
      onClick={() => { if (!off) onToggle(); }}
    >
      <span />
    </button>
  );
}

export function PreferenceControl({
  item,
  preferences,
  update,
  busy,
  disabled,
}: {
  item: Pick<SettingsInventoryRow, 'id' | 'title'>;
  preferences: UiPreferences;
  update: (value: Partial<UiPreferences>) => Promise<void>;
  busy: boolean;
  disabled?: boolean;
}) {
  const definition = PREFERENCE_ROWS[item.id]!;
  const value = preferences[definition.key];
  const off = busy || disabled;
  if (definition.options) {
    return (
      <Select
        aria-label={item.title}
        disabled={off}
        value={String(value)}
        onValueChange={next => void update({ [definition.key]: next })}
        options={definition.options.map((option, index) => ({
          value: option,
          label: definition.labels?.[index] ?? option,
        }))}
      />
    );
  }
  return (
    <SettingsSwitch
      label={item.title}
      checked={Boolean(value)}
      busy={busy}
      disabled={disabled}
      onToggle={() => void update({ [definition.key]: !value })}
    />
  );
}

export function ShortcutInput({
  action,
  label,
  value,
  bindings,
  save,
  busy,
}: {
  action: keyof UiPreferences['keybindings'];
  label: string;
  value: string;
  bindings: UiPreferences['keybindings'];
  save: (key: string, value: string) => void;
  busy: boolean;
}) {
  const desktop = useDesktop();
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState<{ chord: string; label: string } | null>(null);
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(''), 4000);
    return () => clearTimeout(timer);
  }, [error]);
  const defaultValue = resolveKeybindingsForPlatform(DEFAULT_PREFERENCES.keybindings, Boolean(desktop))[action];
  const commit = (chord: string) => {
    const clash = PREFERENCE_BINDINGS.find(binding => binding.preference !== action && bindings[binding.preference] === chord);
    if (clash) { setConflict({ chord, label: clash.label }); setError(''); return; }
    if (MODIFIER_REQUIRED_BINDINGS.has(action) && chordNeedsModifier(chord)) { setConflict(null); setError('Add Ctrl, Alt or Meta.'); return; }
    const overlap = findChordConflict(chord, action, bindings);
    if (overlap) { setConflict(null); setError(`Conflicts with “${overlap}”.`); return; }
    setConflict(null);
    setError('');
    save(action, chord);
  };
  const capture = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || (event.key === 'Tab' && !(event.ctrlKey || event.metaKey || event.altKey))) return;
    event.preventDefault();
    event.stopPropagation();
    if (['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) return;
    const key = captureKeyForChord(event);
    const modified = event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
    const reserved = ['Backspace', 'Delete', 'Enter', 'Escape', ' '].includes(event.key);
    const reject = (message: string) => { setConflict(null); setError(message); };
    if (!modified) {
      if (event.key === 'Escape' && action === 'stop') { commit('Escape'); return; }
      if (/^F(?:[1-9]|1[0-2])$/.test(key)) {
        if (!desktop && isReservedChord(key)) return reject('Chrome keeps that shortcut. Pick another.');
        commit(key);
        return;
      }
      return reject(reserved ? "That key can't be a shortcut." : 'Add a modifier: shortcuts must use Ctrl, Alt or Shift.');
    }
    if (reserved) return reject("That key can't be a shortcut.");
    const chord = [event.ctrlKey ? 'Ctrl' : '', event.metaKey ? 'Meta' : '', event.altKey ? 'Alt' : '', event.shiftKey ? 'Shift' : '', key]
      .filter(Boolean)
      .join('+');
    if (!desktop && isReservedChord(chord)) return reject('Chrome keeps that shortcut. Pick another.');
    commit(chord);
  };
  return (
    <span className="settings-shortcut-field">
      <span className="settings-shortcut-input-row">
        {value !== defaultValue && (
          <button
            type="button"
            className="settings-shortcut-reset"
            aria-label={`Reset ${label} to ${defaultValue}`}
            disabled={busy}
            onClick={() => { setConflict(null); setError(''); save(action, defaultValue); }}
          >
            Reset
          </button>
        )}
        <input
          aria-label={`${label} shortcut`}
          title={desktop ? 'Focus and press a shortcut' : "Focus and press a shortcut. Browser-reserved keys can't be used."}
          readOnly
          value={value}
          disabled={busy}
          onKeyDown={capture}
        />
      </span>
      {error && <span className="settings-shortcut-error" role="alert">{error}</span>}
      {conflict && (
        <span className="settings-shortcut-confirm" role="alert">
          Already used by {conflict.label}.{' '}
          <button type="button" disabled={busy} onClick={() => { save(action, conflict.chord); setConflict(null); }}>Use anyway</button>
          <button type="button" disabled={busy} onClick={() => setConflict(null)}>Cancel</button>
        </span>
      )}
    </span>
  );
}

export function SpellcheckLanguageControl({
  title,
  preferences,
  update,
  busy,
  desktop,
}: {
  title: string;
  preferences: UiPreferences;
  update: (value: Partial<UiPreferences>) => Promise<void>;
  busy: boolean;
  desktop: ReturnType<typeof useDesktop>;
}) {
  const [languages, setLanguages] = useState<{ platformManaged: boolean; available: string[] } | null>(null);
  useEffect(() => {
    let active = true;
    void desktop?.bridge.spellcheckLanguages?.()
      .then(value => { if (active) setLanguages(value); })
      .catch(() => { if (active) setLanguages({ platformManaged: false, available: [] }); });
    return () => { active = false; };
  }, [desktop?.bridge]);
  const displayNames = new Intl.DisplayNames([navigator.language], { type: 'language' });
  if (!desktop) return <span className="settings-state">Browser default</span>;
  if (languages?.platformManaged) return <span className="settings-state">Managed by macOS</span>;
  const labels = (languages?.available ?? []).map(tag => ({ tag, label: displayNames.of(tag) ?? tag }));
  const collisions = new Set(
    labels
      .map((a, i) => (labels.some((b, j) => i !== j && a.label === b.label) ? labels[i]!.tag : ''))
      .filter(Boolean),
  );
  const options = [
    { value: '', label: 'Match system' },
    ...[...labels]
      .sort((a, b) => a.label.localeCompare(b.label))
      .map(({ tag, label }) => ({ value: tag, label: collisions.has(tag) ? `${label} (${tag})` : label })),
  ];
  return (
    <Select
      aria-label={title}
      disabled={busy}
      value={preferences.spellcheckLanguage ?? ''}
      onValueChange={next => void update({ spellcheckLanguage: next === '' ? null : next })}
      options={options}
    />
  );
}
