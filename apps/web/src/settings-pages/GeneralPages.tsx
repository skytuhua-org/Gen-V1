import { RotateCcw } from 'lucide-react';
import type { ModelInfo } from '../../../../packages/contracts';
import type { UiPreferences } from '../../../../packages/contracts/preferences';
import { Select } from '../../../../packages/ui-shell/Select';
import { saveDefaultModel } from '../account-api';
import { defaultModelKey } from '../model-key';
import { useDesktop } from '../desktop-context';
import { KeyboardReference } from '../KeyboardReference';
import { StartupSettings } from '../StartupSettings';
import type { SettingsData } from '../settings-data';
import { EDITABLE_BINDINGS } from '../settings-inventory';
import { settingsOperation } from '../settings-operations';
import {
  PREFERENCE_ROWS,
  PreferenceControl,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  ShortcutInput,
  SpellcheckLanguageControl,
  rowTitle,
} from '../settings-controls';

interface PreferenceHelpers {
  preferences: UiPreferences;
  update: (value: Partial<UiPreferences>) => Promise<void>;
  persist: (payload: Record<string, unknown>) => Promise<boolean>;
  busy: boolean;
}

export function GeneralPage({
  data,
  newTaskModels,
  newTaskModelError,
  refreshModels,
  guardedRefresh,
  setBusy,
  setError,
  preferences,
  update,
  busy,
}: PreferenceHelpers & {
  data: SettingsData;
  newTaskModels: ModelInfo[];
  newTaskModelError: string;
  refreshModels: (force?: boolean) => Promise<void>;
  guardedRefresh: () => Promise<void>;
  setBusy: (value: boolean) => void;
  setError: (message: string) => void;
}) {
  const desktop = useDesktop();
  const powerState = desktop?.state.power;
  const powerLabel = powerState?.state === 'holding'
    ? 'A task is keeping this PC awake.'
    : powerState?.state === 'unavailable'
      ? 'Power status is unavailable.'
      : 'Prevent sleep while a task runs. The screen can still turn off.';
  const hours = preferences.notificationQuietHours;

  const prefRow = (id: string, description = PREFERENCE_ROWS[id]!.description) => (
    <SettingsRow
      id={id}
      title={rowTitle(id)}
      description={description}
      control={<PreferenceControl item={{ id, title: rowTitle(id) }} preferences={preferences} update={update} busy={busy} />}
    />
  );

  const previewSound = async () => {
    const Audio = window.AudioContext;
    if (!Audio) return;
    const context = new Audio();
    try {
      const tone = context.createOscillator();
      const gain = context.createGain();
      tone.type = 'sine';
      tone.frequency.value = 660;
      gain.gain.setValueAtTime(0, context.currentTime);
      gain.gain.linearRampToValueAtTime(preferences.notificationVolume * 0.12, context.currentTime + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.25);
      tone.connect(gain).connect(context.destination);
      tone.start();
      tone.stop(context.currentTime + 0.28);
      tone.onended = () => { void context.close(); };
    } catch {
      await context.close();
    }
  };

  return (
    <>
      {desktop && (
        <SettingsSection title="Notifications">
          {prefRow('thread-notifications')}
          {prefRow('in-app-notifications')}
          <SettingsRow
            id="notification-volume"
            title={rowTitle('notification-volume')}
            description="Volume for notification chimes."
            control={
              <div className="settings-inline-controls">
                <output htmlFor="notification-volume">{`${Math.round(preferences.notificationVolume * 100)}%`}</output>
                <label className="settings-range">
                  <input
                    id="notification-volume"
                    type="range"
                    aria-label="Sound volume"
                    min="0"
                    max="1"
                    step=".05"
                    disabled={busy}
                    value={preferences.notificationVolume}
                    onChange={event => void update({ notificationVolume: Number(event.target.value) })}
                  />
                </label>
                <button type="button" className="quiet" aria-label="Test sound" disabled={busy} onClick={() => void previewSound()}>
                  Test
                </button>
              </div>
            }
          />
          {prefRow('notification-preview')}
          <SettingsRow
            id="notification-quiet-hours"
            title={rowTitle('notification-quiet-hours')}
            description="Mute popups and sound during these hours."
            control={
              <SettingsSwitch
                label="Quiet hours"
                checked={hours.enabled}
                busy={busy}
                onToggle={() => void update({ notificationQuietHours: { ...hours, enabled: !hours.enabled } })}
              />
            }
          />
          {hours.enabled && (
            <div className="settings-row quiet-hours-times">
              <label>
                <span>From</span>
                <input
                  type="time"
                  aria-label="Quiet hours start"
                  disabled={busy}
                  value={hours.start}
                  onChange={event => {
                    if (event.target.value) void update({ notificationQuietHours: { ...hours, start: event.target.value } });
                  }}
                />
              </label>
              <label>
                <span>Until</span>
                <input
                  type="time"
                  aria-label="Quiet hours end"
                  disabled={busy}
                  value={hours.end}
                  onChange={event => {
                    if (event.target.value) void update({ notificationQuietHours: { ...hours, end: event.target.value } });
                  }}
                />
              </label>
            </div>
          )}
        </SettingsSection>
      )}

      {desktop && (
        <SettingsSection title="Startup and power">
          <StartupSettings />
          <SettingsRow
            id="keep-awake-tasks"
            title={rowTitle('keep-awake-tasks')}
            description={
              <span className={`settings-power-status settings-power-${powerState?.state ?? 'off'}`} role="status" aria-live="polite">
                <span className="settings-power-dot" aria-hidden="true" />
                {powerLabel}
              </span>
            }
            control={<PreferenceControl item={{ id: 'keep-awake-tasks', title: rowTitle('keep-awake-tasks') }} preferences={preferences} update={update} busy={busy} />}
          />
        </SettingsSection>
      )}

      <SettingsSection title="Defaults">
        {newTaskModelError && <p role="status" className="error-text settings-box-notice">{newTaskModelError}</p>}
        <SettingsRow
          id="default-model"
          title={rowTitle('default-model')}
          description="Model used when you start a new chat."
          control={
            <div className="settings-inline-controls">
              <button type="button" className="secondary" aria-label="Refresh models" disabled={busy} onClick={() => void refreshModels(true)}>
                Refresh
              </button>
              <Select
                aria-label="Default model"
                disabled={busy || newTaskModels.length === 0}
                value={defaultModelKey(data.settings) ?? ''}
                options={[
                  { value: '', label: 'Select model', disabled: true },
                  ...newTaskModels.map(model => ({
                    value: model.id,
                    label: model.accountId
                      ? `${model.name} · ${data.accounts?.find(account => account.id === model.accountId)?.label ?? 'Other account'}`
                      : model.name,
                  })),
                ]}
                onValueChange={key => {
                  setBusy(true);
                  void settingsOperation(() => saveDefaultModel(key, data.settings).then(guardedRefresh))
                    .catch(cause => setError(String(cause)))
                    .finally(() => setBusy(false));
                }}
              />
            </div>
          }
        />
        {prefRow('time-format')}
      </SettingsSection>
    </>
  );
}

export function ChatPage({
  data,
  preferences,
  update,
  persist,
  busy,
}: PreferenceHelpers & {
  data: SettingsData;
}) {
  const desktop = useDesktop();
  const projectDefaultEntries = Object.entries(preferences.projectModelDefaults);
  return (
    <>
      <SettingsSection title="Composer">
        <SettingsRow
          id="send-shortcut"
          title={rowTitle('send-shortcut')}
          description={PREFERENCE_ROWS['send-shortcut']!.description}
          control={<PreferenceControl item={{ id: 'send-shortcut', title: rowTitle('send-shortcut') }} preferences={preferences} update={update} busy={busy} />}
        />
        <SettingsRow
          id="composer-spellcheck"
          title={rowTitle('composer-spellcheck')}
          description={PREFERENCE_ROWS['composer-spellcheck']!.description}
          control={<PreferenceControl item={{ id: 'composer-spellcheck', title: rowTitle('composer-spellcheck') }} preferences={preferences} update={update} busy={busy} />}
        />
        <div className="settings-row-reveal" data-open={preferences.composerSpellcheck} inert={!preferences.composerSpellcheck}>
          <SettingsRow
            id="spellcheck-language"
            title={rowTitle('spellcheck-language')}
            description="Dictionary used for spell checking."
            control={<SpellcheckLanguageControl title={rowTitle('spellcheck-language')} preferences={preferences} update={update} busy={busy} desktop={desktop} />}
          />
        </div>
      </SettingsSection>

      <SettingsSection title="Reading">
        <SettingsRow
          id="chat-width"
          title={rowTitle('chat-width')}
          description="Maximum width of messages and the composer."
          control={
            <Select
              aria-label="Chat width"
              value={String(preferences.chatWidth)}
              disabled={busy}
              options={[
                { value: 'comfortable', label: 'Narrow (680 px)' },
                { value: 'wide', label: 'Wide (760 px)' },
                { value: 'full', label: 'Full width' },
              ]}
              onValueChange={value => void persist({ preferences: { chatWidth: value } })}
            />
          }
        />
      </SettingsSection>

      {projectDefaultEntries.length > 0 && (
        <SettingsSection title="Project model defaults" id="project-model-defaults">
          <div className="settings-records">
            {projectDefaultEntries.map(([key, entry]) => {
              const projectId = (() => {
                try {
                  const parsed: unknown = JSON.parse(key);
                  return Array.isArray(parsed) && typeof parsed[parsed.length - 1] === 'string'
                    ? (parsed[parsed.length - 1] as string)
                    : key;
                } catch {
                  return key;
                }
              })();
              const name = data.projects.find(project => project.id === projectId)?.name;
              return (
                <div key={key} className="settings-record-line">
                  <div>
                    <strong title={name ? undefined : key}>{name ?? <span className="muted" title={key}>{key}</span>}</strong>
                    <span>{entry.modelId} · {entry.thinkingLevel ?? 'Model default'}</span>
                  </div>
                  <button
                    type="button"
                    className="quiet"
                    aria-label={`Remove project default for ${name ?? projectId}`}
                    disabled={busy}
                    onClick={() => {
                      const next = { ...preferences.projectModelDefaults };
                      delete next[key];
                      void persist({ preferences: { projectModelDefaults: next } });
                    }}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        </SettingsSection>
      )}
    </>
  );
}

export function ShortcutsPage({
  keybindingsForPlatform,
  persist,
  busy,
}: {
  keybindingsForPlatform: UiPreferences['keybindings'];
  persist: (payload: Record<string, unknown>) => Promise<boolean>;
  busy: boolean;
}) {
  return (
    <>
      <SettingsSection title="Shortcuts" description="Click a shortcut and press a new key combination to change it.">
        {EDITABLE_BINDINGS.map(({ preference: action, label }) => (
          <SettingsRow
            key={action}
            id={`harness-keybinding-${action}`}
            title={label}
            tabIndex={-1}
            control={
              <ShortcutInput
                action={action}
                label={label}
                value={keybindingsForPlatform[action]}
                bindings={keybindingsForPlatform}
                busy={busy}
                save={(key, value) => void persist({ preferences: { keybindings: { [key]: value } } })}
              />
            }
          />
        ))}
      </SettingsSection>

      <div data-setting-id="harness-keyboard-reference">
        <KeyboardReference
          keybindings={keybindingsForPlatform}
          exclude={EDITABLE_BINDINGS.map(binding => binding.preference)}
        />
      </div>
    </>
  );
}
