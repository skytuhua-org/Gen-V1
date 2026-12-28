import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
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
  shortcutKeys,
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

/** The question a row asks before it removes something for good. */
export function RemoveConfirm({ name, busy, onRemove, onKeep }: { name: string; busy: boolean; onRemove: () => void; onKeep: () => void }) {
  const question = useRef<HTMLDivElement>(null);
  const keep = () => {
    const row = question.current?.closest('.hook-card, .settings-row');
    onKeep();
    // The row's own button is back a frame later; without this the focus lands on Close.
    requestAnimationFrame(() => row?.querySelector<HTMLButtonElement>('[data-remove]')?.focus());
  };
  return (
    <div
      ref={question}
      className="grant-confirm"
      role="group"
      aria-label={`Remove ${name}?`}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        keep();
      }}
    >
      <span>Remove {name}?</span>
      <button type="button" className="danger ghost" autoFocus disabled={busy} onClick={onRemove}>Remove</button>
      <button type="button" className="ghost" disabled={busy} onClick={keep}>Keep</button>
    </div>
  );
}

/** Dragging and typing stay local; letting go, or leaving the page, saves the last value once the write before it is done. */
export function useHeldValue<T>(saved: T, busy: boolean, save: (value: T) => Promise<boolean>) {
  const [held, setHeld] = useState<T | null>(null);
  const [released, setReleased] = useState(false);
  const sent = useRef<T | null>(null);
  const leave = useRef(() => {});
  leave.current = () => { if (held !== null && held !== saved && held !== sent.current) void save(held); };
  useEffect(() => () => leave.current(), []);
  useEffect(() => {
    if (!released || busy) return;
    setReleased(false);
    if (held === null || held === saved) { setHeld(null); return; }
    sent.current = held;
    void save(held).then(() => { sent.current = null; setHeld(current => current === held ? null : current); });
  }, [released, busy]);
  return { value: held ?? saved, change: setHeld, release: () => setReleased(true) };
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
  save: (changes: Partial<UiPreferences['keybindings']>) => Promise<boolean>;
  busy: boolean;
}) {
  const desktop = useDesktop();
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState<{ chord: string; label: string; other: keyof UiPreferences['keybindings'] } | null>(null);
  const [swapped, setSwapped] = useState('');
  useEffect(() => {
    if (!error && !swapped) return;
    const timer = setTimeout(() => { setError(''); setSwapped(''); }, 4000);
    return () => clearTimeout(timer);
  }, [error, swapped]);
  const defaultValue = resolveKeybindingsForPlatform(DEFAULT_PREFERENCES.keybindings, Boolean(desktop))[action];
  const usedElsewhere = (chord: string) => {
    const clash = PREFERENCE_BINDINGS.find(binding => binding.preference !== action && bindings[binding.preference] === chord);
    if (!clash) return false;
    // Only Stop can use a bare Escape, and thread shortcuts need a modifier, so those cannot take this one in return.
    const refused = value === 'Escape' || (MODIFIER_REQUIRED_BINDINGS.has(clash.preference) && chordNeedsModifier(value));
    setSwapped('');
    setConflict(refused ? null : { chord, label: clash.label, other: clash.preference });
    setError(refused ? `Already used by ${clash.label}. Change that shortcut first.` : '');
    return true;
  };
  const commit = (chord: string) => {
    if (MODIFIER_REQUIRED_BINDINGS.has(action) && chordNeedsModifier(chord)) { setConflict(null); setError('Add Ctrl, Alt or Meta.'); return; }
    if (usedElsewhere(chord)) return;
    const overlap = findChordConflict(chord, action, bindings);
    if (overlap) { setConflict(null); setError(`Conflicts with “${overlap}”.`); return; }
    setConflict(null);
    setError('');
    void save({ [action]: chord });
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
            aria-label={`Reset ${label} to ${shortcutKeys(defaultValue)}`}
            disabled={busy}
            onClick={() => { if (usedElsewhere(defaultValue)) return; setConflict(null); setError(''); void save({ [action]: defaultValue }); }}
          >
            Reset
          </button>
        )}
        <input
          aria-label={`${label} shortcut`}
          title={desktop ? 'Focus and press a shortcut' : "Focus and press a shortcut. Browser-reserved keys can't be used."}
          readOnly
          value={shortcutKeys(value)}
          disabled={busy}
          onKeyDown={capture}
        />
      </span>
      {error && <span className="settings-shortcut-error" role="alert">{error}</span>}
      {swapped && <span className="settings-state" role="status">{swapped}</span>}
      {conflict && (
        <span className="settings-shortcut-confirm" role="alert">
          Already used by {conflict.label}.{' '}
          <button type="button" disabled={busy} onClick={() => { void save({ [action]: conflict.chord, [conflict.other]: value }).then(ok => { if (ok) setSwapped(`Swapped with ${conflict.label}.`); }); setConflict(null); }}>Use anyway</button>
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
