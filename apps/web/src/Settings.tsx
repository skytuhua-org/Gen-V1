import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, MoreHorizontal, RotateCcw, Search } from 'lucide-react';
import type { ModelInfo, Snapshot } from '../../../packages/contracts';
import type { AccountAuthTarget } from '../../../packages/contracts/authentication';
import { DEFAULT_PREFERENCES, getPreferences, type UiPreferences } from '../../../packages/contracts/preferences';
import { ActionMenu } from '../../../packages/ui-shell/ActionMenu';
import { Select } from '../../../packages/ui-shell/Select';
import { toast } from '../../../packages/ui-shell/Toast';
import { errorMessage } from '../../../packages/ui-shell/format-utils';
import { version } from '../../../package.json';
import { mergeAccountModels, notifyAccountAuthChanged, onAccountCatalogChanged } from './account-api';
import { AgentFileProtection } from './AgentFileProtection';
import { command, getModels } from './api';
import { AppearanceSettings } from './AppearanceSettings';
import { Connections } from './Connections';
import { useDesktop } from './desktop-context';
import { registerEditorHandoff } from './editor-handoff';
import { HookSettings } from './HookSettings';
import { IntegrationSettings } from './IntegrationSettings';
import {
  MODIFIER_REQUIRED_BINDINGS,
  PREFERENCE_BINDINGS,
  captureKeyForChord,
  chordFor,
  chordNeedsModifier,
  findChordConflict,
  isReservedChord,
  resolveKeybindingsForPlatform,
} from './keyboard-bindings';
import { KeyboardReference } from './KeyboardReference';
import { NetworkProxySettings } from './NetworkProxySettings';
import { PersonalInstructionsCard } from './PersonalInstructionsCard';
import { settingsDataFromSnapshot, type SettingsData } from './settings-data';
import {
  CORE_PREFERENCE_BINDINGS,
  CORE_SHORTCUT_ACTIONS,
  SETTINGS_ROWS,
  SETTINGS_SECTIONS,
  settingAvailability,
  type SettingsInventoryRow,
  type SettingsSectionId,
} from './settings-inventory';
import { persistSettingsChange, SettingsRefreshError, settingsOperation, settleSettingsOperations } from './settings-operations';
import { buildSupportedSettings, searchSettings, type SupportedSettingRow } from './settings-registry';
import { SettingsTransfer } from './SettingsTransfer';
import { matchesShortcut } from './shell-layout';
import { LearningSwitch, SkillLibrary } from './SkillLibrary';
import { StartupSettings } from './StartupSettings';
import { UpdateControl } from './UpdateControl';
import { usagePercent } from './usage-presentation';
import './settings.css';

export { SETTINGS_ROWS, SETTINGS_SECTIONS, settingAvailability };

const LEGACY_SECTIONS: Record<string, SettingsSectionId> = {
  general: 'general',
  appearance: 'appearance',
  accounts: 'accounts',
  agent: 'agent',
  about: 'about',
  providers: 'accounts',
  connections: 'accounts',
  chat: 'general',
  threads: 'general',
  notifications: 'general',
  keybindings: 'general',
  browser: 'general',
  projects: 'agent',
  worktrees: 'agent',
  skills: 'agent',
  integrations: 'agent',
  hooks: 'agent',
  diffs: 'appearance',
  'source-control': 'appearance',
  maintenance: 'about',
  archived: 'about',
  diagnostics: 'about',
  licenses: 'about',
};

const SUPPORTED_SETTINGS = buildSupportedSettings(SETTINGS_ROWS, SETTINGS_SECTIONS);

function SettingsSwitch({
  label,
  checked,
  disabled,
  busy,
  onToggle,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  busy?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      aria-disabled={busy || undefined}
      disabled={disabled}
      className="settings-switch"
      onClick={() => { if (!disabled && !busy) onToggle(); }}
    >
      <span/>
    </button>
  );
}

function ShortcutInput({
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
    if (MODIFIER_REQUIRED_BINDINGS.has(action) && chordNeedsModifier(chord)) {
      setConflict(null);
      setError('Add Ctrl, Alt, or Meta.');
      return;
    }
    const overlap = findChordConflict(chord, action, bindings);
    if (overlap) { setConflict(null); setError(`Used by "${overlap}".`); return; }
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
        if (!desktop && isReservedChord(key)) return reject('Reserved by the browser.');
        commit(key);
        return;
      }
      return reject(reserved ? "Can't use that key." : 'Add Ctrl, Alt, or Shift.');
    }
    if (reserved) return reject("Can't use that key.");
    const chord = [event.ctrlKey ? 'Ctrl' : '', event.metaKey ? 'Meta' : '', event.altKey ? 'Alt' : '', event.shiftKey ? 'Shift' : '', key].filter(Boolean).join('+');
    if (!desktop && isReservedChord(chord)) return reject('Reserved by the browser.');
    commit(chord);
  };
  return (
    <span className="settings-shortcut-field">
      <span className="settings-shortcut-input-row">
        <input
          aria-label={`${label} shortcut`}
          title="Focus and press a shortcut."
          readOnly
          value={value}
          disabled={busy}
          onKeyDown={capture}
        />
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
      </span>
      {error && <span className="settings-shortcut-error" role="alert">{error}</span>}
      {conflict && (
        <span className="settings-shortcut-confirm" role="alert">
          Used by {conflict.label}.{' '}
          <button type="button" disabled={busy} onClick={() => { save(action, conflict.chord); setConflict(null); }}>Use anyway</button>
          <button type="button" disabled={busy} onClick={() => setConflict(null)}>Cancel</button>
        </span>
      )}
    </span>
  );
}

function SpellcheckLanguageControl({
  preferences,
  update,
  busy,
  desktop,
}: {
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
  if (!desktop) return <span className="settings-note muted">Set in your browser.</span>;
  if (languages?.platformManaged) return <span className="settings-note muted">Set in System Settings.</span>;
  const displayNames = new Intl.DisplayNames([navigator.language], { type: 'language' });
  const labels = (languages?.available ?? []).map(tag => ({ tag, label: displayNames.of(tag) ?? tag }));
  const collisions = new Set(labels.map((a, i) => labels.some((b, j) => i !== j && a.label === b.label)).map((hit, i) => (hit ? labels[i]!.tag : '')).filter(Boolean));
  const options = [
    { value: '', label: 'Match system' },
    ...[...labels].sort((a, b) => a.label.localeCompare(b.label)).map(({ tag, label }) => ({
      value: tag,
      label: collisions.has(tag) ? `${label} (${tag})` : label,
    })),
  ];
  return (
    <Select
      aria-label="Spelling language"
      disabled={busy}
      value={preferences.spellcheckLanguage ?? ''}
      onValueChange={next => void update({ spellcheckLanguage: next === '' ? null : next })}
      options={options}
    />
  );
}

type GrantResourceRow = SettingsData['resources'][number];
function GrantResources({
  resources,
  busy,
  setBusy,
  setError,
  refresh,
}: {
  resources: readonly GrantResourceRow[];
  busy: boolean;
  setBusy: (value: boolean) => void;
  setError: (message: string) => void;
  refresh: () => Promise<void>;
}) {
  const groups: { key: string; label: string; kind: string; path: string; writable: boolean; grants: GrantResourceRow[] }[] = [];
  for (const resource of resources) {
    const key = `${resource.path}${resource.writable ? '|w' : '|r'}`;
    const existing = groups.find(group => group.key === key);
    if (existing) existing.grants.push(resource);
    else groups.push({ key, label: resource.label, kind: resource.kind, path: resource.path, writable: resource.writable, grants: [resource] });
  }
  const [menu, setMenu] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const collapseConfirm = (key: string) => {
    setConfirming(null);
    requestAnimationFrame(() => rows.current.get(key)?.querySelector<HTMLButtonElement>('.ui-action-trigger')?.focus());
  };
  const run = (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    void settingsOperation(action)
      .catch(cause => setError(cause instanceof Error ? cause.message : 'Could not update access. Try again.'))
      .finally(() => setBusy(false));
  };
  const changePermission = (group: typeof groups[number], writable: boolean) => {
    if (writable === group.writable) return;
    run(async () => {
      for (const grant of group.grants) await command('resource.update', { resourceId: grant.id, writable }, grant.threadId);
      await refresh();
    });
  };
  const revoke = (group: typeof groups[number]) => {
    setConfirming(null);
    setRemoving(group.key);
    const reduced = typeof document !== 'undefined' && document.documentElement.matches(':is([data-motion=reduced],[data-motion=off])');
    const delay = reduced ? 0 : 150;
    run(async () => {
      try {
        await new Promise(resolve => setTimeout(resolve, delay));
        for (const grant of group.grants) await command('resource.revoke', { resourceId: grant.id }, grant.threadId);
        await refresh();
        toast(`${group.label} removed.`);
      } finally {
        setRemoving(null);
      }
    });
  };
  if (groups.length === 0) return <p className="settings-empty">None yet.</p>;
  return (
    <>
      {groups.map(group => {
        const count = group.grants.length;
        const ownerCount = new Set(group.grants.map(grant => grant.threadId)).size;
        const ownerLabel = ownerCount === 1 ? group.grants[0]!.threadTitle || '1 thread' : `${ownerCount} threads`;
        const items = [
          { id: 'read-only', label: 'Read only', checked: !group.writable, onSelect: () => changePermission(group, false) },
          { id: 'approved-changes', label: 'Allow edits with approval', checked: group.writable, onSelect: () => changePermission(group, true) },
          { id: 'remove-grant', label: 'Remove', onSelect: () => setConfirming(group.key) },
        ];
        return (
          <div
            key={group.key}
            ref={element => { if (element) rows.current.set(group.key, element); else rows.current.delete(group.key); }}
            className={`grant-row${removing === group.key ? ' removing' : ''}`}
          >
            <div className="grant-main">
              <strong>{group.label}{count > 1 && <span className="grant-count">×{count}</span>}</strong>
              <span className="grant-owners" title={ownerLabel}>{ownerLabel}</span>
              <span>{group.kind} · {group.writable ? 'Edits with approval' : 'Read only'}</span>
              <code>{group.path}</code>
            </div>
            <ActionMenu
              label={`${group.label} options`}
              icon={<MoreHorizontal size={14} aria-hidden="true"/>}
              iconOnly
              open={menu === group.key}
              onOpenChange={open => setMenu(open ? group.key : null)}
              disabled={busy}
              items={items}
            />
            {confirming === group.key && (
              <div
                className="grant-confirm"
                role="group"
                aria-label={`Remove ${group.label}?`}
                onKeyDown={event => {
                  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); collapseConfirm(group.key); return; }
                  if (event.key === 'Tab') {
                    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
                    if (buttons.length === 0) return;
                    event.preventDefault();
                    event.stopPropagation();
                    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                    const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index === buttons.length - 1 ? 0 : index + 1);
                    buttons[next]?.focus();
                  }
                }}
              >
                <span>{count > 1 ? `Remove all ${count} grants for ${group.label}?` : `Remove ${group.label}?`}</span>
                <button type="button" className="danger ghost" autoFocus disabled={busy} onClick={() => revoke(group)}>Remove</button>
                <button type="button" className="ghost" disabled={busy} onClick={() => collapseConfirm(group.key)}>Keep</button>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

type PendingSettingsTarget = { targetId: string; focusLabel?: string; focusId?: string };
const SETTINGS_FOCUSABLE = 'button, input, textarea, select, a[href], summary, [tabindex]';
const normalizeFocusText = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
const hyphenatedFocusText = (value: string) => normalizeFocusText(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const focusControlElements = (root: HTMLElement) =>
  [root, ...root.querySelectorAll<HTMLElement>(SETTINGS_FOCUSABLE)].filter((element, index, all) => element instanceof HTMLElement && element.matches(SETTINGS_FOCUSABLE) && all.indexOf(element) === index);
const isVisibleEnabledControl = (element: HTMLElement) =>
  !element.matches(':disabled') && element.getAttribute('aria-disabled') !== 'true' && element.tabIndex >= 0 && element.getClientRects().length > 0 && !element.closest('[inert], [hidden]') && getComputedStyle(element).visibility !== 'hidden';
const exactSettingControl = (root: HTMLElement, focusLabel: string, focusId?: string) => {
  const controls = focusControlElements(root);
  const wanted = normalizeFocusText(focusLabel);
  const hyphenated = hyphenatedFocusText(wanted);
  const exactText = (value: string | null | undefined) => normalizeFocusText(value) === wanted;
  return controls.find(element => exactText(element.getAttribute('aria-label')))
    ?? controls.find(element => exactText(element.closest('label')?.textContent))
    ?? controls.find(element => exactText(element.textContent))
    ?? controls.find(element => { const id = element.dataset.settingId; return id === focusId || id === hyphenated; })
    ?? null;
};

export function resolveSettingsFocusTarget(root: HTMLElement, target: Pick<PendingSettingsTarget, 'focusLabel' | 'focusId'>): HTMLElement | null {
  if (!target.focusLabel) return focusControlElements(root).find(isVisibleEnabledControl) ?? null;
  const exact = exactSettingControl(root, target.focusLabel, target.focusId);
  if (!exact) return null;
  exact.closest('details')?.setAttribute('open', '');
  if (isVisibleEnabledControl(exact)) return exact;
  const owner = exact.parentElement?.closest<HTMLElement>('[data-setting-id]') ?? root;
  owner.tabIndex = -1;
  return owner;
}

export interface SettingsActions {
  environmentSettings?: ReactNode;
  modelError: string;
  refresh: () => Promise<void>;
  loadModels: (refresh?: boolean, target?: AccountAuthTarget) => Promise<void>;
  close: () => void;
  addResource: () => void;
  initialSection?: string;
  keybindings?: UiPreferences['keybindings'];
}

export function Settings({ snapshot, ...actions }: SettingsActions & { snapshot: Snapshot }) {
  return <SettingsView {...actions} data={settingsDataFromSnapshot(snapshot)}/>;
}

export function SettingsView({
  data,
  modelError,
  refresh,
  loadModels,
  addResource,
  initialSection = 'general',
  environmentSettings,
  keybindings,
}: SettingsActions & { data: SettingsData }) {
  const desktop = useDesktop();
  useLayoutEffect(() => registerEditorHandoff('settings-writes', settleSettingsOperations), []);
  const navigation = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const settingsLayout = useRef<HTMLDivElement>(null);
  const target: SettingsSectionId = LEGACY_SECTIONS[initialSection] ?? 'general';
  const [section, setSection] = useState<SettingsSectionId>(target);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState<Partial<Record<SettingsSectionId, boolean>>>({});
  const [pendingTarget, setPendingTarget] = useState<PendingSettingsTarget | null>(null);
  const [connectionProvider, setConnectionProvider] = useState('openai');
  const [expandedProvider, setExpandedProvider] = useState<string | null>(null);
  const [connectionsOpened, setConnectionsOpened] = useState(target === 'accounts');
  const [newTaskModels, setNewTaskModels] = useState<ModelInfo[]>([]);
  const [newTaskModelError, setNewTaskModelError] = useState(modelError);

  const fromSave = useRef(false);
  const guardedRefresh = useCallback(async () => {
    if (!fromSave.current) setSaved(false);
    return refresh();
  }, [refresh]);
  useEffect(() => { setSaved(false); }, [section, query]);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 4000);
    return () => clearTimeout(timer);
  }, [saved]);

  const catalogRequest = useRef(0);
  const catalogRead = useRef<AbortController | null>(null);
  const selectedAccountsKey = JSON.stringify(Object.entries(data.settings.selectedAccounts ?? {}).sort(([left], [right]) => left.localeCompare(right)));
  const catalogSelection = useRef(selectedAccountsKey);
  catalogSelection.current = selectedAccountsKey;
  const selectedAccounts = useRef(data.settings.selectedAccounts);
  selectedAccounts.current = data.settings.selectedAccounts;

  const loadNewTaskModels = useCallback(async (force = false, targetAccount?: AccountAuthTarget) => {
    const request = ++catalogRequest.current;
    const selection = catalogSelection.current;
    catalogRead.current?.abort();
    const controller = new AbortController();
    catalogRead.current = controller;
    try {
      const result = await getModels(force, undefined, controller.signal, targetAccount, selection);
      if (request === catalogRequest.current && selection === catalogSelection.current) {
        setNewTaskModels(current => mergeAccountModels(current, result.models, targetAccount));
        setNewTaskModelError(result.error ?? '');
      }
    } catch (cause) {
      if (!controller.signal.aborted && request === catalogRequest.current && selection === catalogSelection.current) {
        setNewTaskModels(current => mergeAccountModels(current, [], targetAccount));
        setNewTaskModelError(errorMessage(cause, 'Could not load models.'));
      }
    } finally {
      if (catalogRead.current === controller) catalogRead.current = null;
    }
  }, []);

  useLayoutEffect(() => {
    setNewTaskModels([]);
    setNewTaskModelError('');
    void loadNewTaskModels(true);
    return () => {
      catalogRequest.current++;
      catalogRead.current?.abort();
      catalogRead.current = null;
    };
  }, [loadNewTaskModels, selectedAccountsKey]);

  useEffect(() => onAccountCatalogChanged(async (targetAccount, reason) => {
    if (reason !== 'reconciled' && (selectedAccounts.current?.[targetAccount.providerId] ?? null) === targetAccount.accountId) {
      await loadNewTaskModels(true, targetAccount);
    }
  }), [loadNewTaskModels]);

  const refreshModels = async (force = false, targetAccount?: AccountAuthTarget) => {
    await Promise.all([loadModels(force, targetAccount), loadNewTaskModels(force, targetAccount)]);
  };

  const preferences = getPreferences(data.settings);
  const keybindingsForPlatform = keybindings ?? resolveKeybindingsForPlatform(preferences.keybindings, Boolean(desktop));
  const hasProjectDefaults = Object.keys(preferences.projectModelDefaults).length > 0;

  useLayoutEffect(() => {
    navigation.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
    content.current?.scrollTo(0, 0);
  }, [section]);

  useLayoutEffect(() => {
    if (!pendingTarget) return;
    const viewport = content.current;
    if (!viewport) { setPendingTarget(null); return; }
    let cancelled = false;
    let frame = 0;
    let attempts = 0;
    const measure = () => {
      if (cancelled) return;
      const node = viewport.querySelector<HTMLElement>(`[data-setting-id="${CSS.escape(pendingTarget.targetId)}"]`);
      if (!node) {
        if (++attempts < 60) { frame = requestAnimationFrame(measure); return; }
        viewport.tabIndex = -1;
        viewport.focus();
        setPendingTarget(null);
        return;
      }
      if (node instanceof HTMLDetailsElement) node.open = true;
      node.closest('details')?.setAttribute('open', '');
      const resolved = resolveSettingsFocusTarget(node, pendingTarget);
      attempts++;
      if (!resolved && pendingTarget.focusLabel && attempts < 60) { frame = requestAnimationFrame(measure); return; }
      const focusTarget = resolved ?? (() => { node.tabIndex = -1; return node; })();
      focusTarget.closest('details')?.setAttribute('open', '');
      const targetRect = focusTarget.getBoundingClientRect();
      const bounds = viewport.getBoundingClientRect();
      const scale = bounds.height / viewport.offsetHeight || 1;
      const height = targetRect.height / scale;
      const centered = Math.max(0, (viewport.clientHeight - height) / 2);
      viewport.scrollTop += (targetRect.top - bounds.top) / scale - (height > viewport.clientHeight ? 12 : centered);
      focusTarget.focus({ preventScroll: true });
      setPendingTarget(null);
    };
    frame = requestAnimationFrame(measure);
    return () => { cancelled = true; cancelAnimationFrame(frame); };
  }, [pendingTarget, section, query, advancedOpen]);

  const persist = useCallback(async (payload: Record<string, unknown>, onAccepted?: () => void) => {
    if (busy) return false;
    setBusy(true);
    setSaved(false);
    setError('');
    try {
      fromSave.current = true;
      await persistSettingsChange(async () => {
        const result = await command('settings.update', payload);
        onAccepted?.();
        return result;
      }, guardedRefresh);
      setSaved(true);
      return true;
    } catch (cause) {
      if (cause instanceof SettingsRefreshError) {
        setSaved(true);
        setError('Saved, but the view could not refresh. Reopen Settings to sync.');
        return true;
      }
      setError(errorMessage(cause, 'Could not save settings. Try again.'));
      return false;
    } finally {
      fromSave.current = false;
      setBusy(false);
    }
  }, [busy, guardedRefresh]);

  const cancelShortcutCapture = useCallback((eventTarget: EventTarget | null) => {
    if (!(eventTarget instanceof HTMLInputElement) || !eventTarget.readOnly) return false;
    const row = eventTarget.closest<HTMLElement>('[data-setting-id^="harness-keybinding-"]');
    if (!row || !settingsLayout.current?.contains(row)) return false;
    row.focus({ preventScroll: true });
    if (row.dataset.settingId === 'harness-keybinding-stop') void persist({ preferences: { keybindings: { stop: 'Escape' } } });
    return true;
  }, [persist]);

  useLayoutEffect(() => {
    const dialog = settingsLayout.current?.closest('dialog');
    if (!dialog) return;
    const cancel = (event: Event) => {
      if (!cancelShortcutCapture(dialog.ownerDocument.activeElement)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    dialog.addEventListener('cancel', cancel, true);
    return () => dialog.removeEventListener('cancel', cancel, true);
  }, [cancelShortcutCapture]);

  const update = async (value: Partial<UiPreferences>) => {
    await persist({ preferences: value });
  };

  const searching = query.trim().length > 0;
  const platform = desktop ? 'desktop' : 'browser';
  const searchResults = searching
    ? searchSettings(query, SUPPORTED_SETTINGS, platform).filter(item =>
      (item.id !== 'spellcheck-language' || preferences.composerSpellcheck)
      && (item.id !== 'project-model-defaults' || hasProjectDefaults),
    )
    : [];

  const heading = searching ? `Search results (${searchResults.length})` : SETTINGS_SECTIONS.find(([id]) => id === section)?.[1];

  const powerState = desktop?.state.power;
  const powerLabel = powerState?.state === 'holding'
    ? 'Keeping this PC awake for a running task.'
    : powerState?.state === 'unavailable'
      ? 'Power status unavailable.'
      : 'This PC sleeps normally.';

  const chooseSection = (id: string, after?: () => void) => {
    const next = (LEGACY_SECTIONS[id] ?? id) as SettingsSectionId;
    if (next === 'accounts') setConnectionsOpened(true);
    setQuery('');
    setSection(next);
    after?.();
  };

  const setSectionAdvanced = (id: SettingsSectionId, open: boolean) => {
    setAdvancedOpen(current => (current[id] === open ? current : { ...current, [id]: open }));
  };

  const revealTarget = (item: SupportedSettingRow) => {
    chooseSection(item.section, () => {
      if (item.advanced) setSectionAdvanced(item.section, true);
      if (item.targetId.startsWith('provider-')) {
        const providerId = item.targetId.slice('provider-'.length);
        setConnectionProvider(providerId);
        setExpandedProvider(providerId);
      }
      setPendingTarget({ targetId: item.targetId, focusLabel: item.focusLabel, focusId: item.id });
    });
  };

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

  const hours = preferences.notificationQuietHours;

  const projectDefaultRecords = (
    <div className="settings-records">
      {Object.entries(preferences.projectModelDefaults).map(([key, entry]) => {
        const projectId = (() => {
          try {
            const parsed: unknown = JSON.parse(key);
            return Array.isArray(parsed) && typeof parsed[parsed.length - 1] === 'string' ? parsed[parsed.length - 1] as string : key;
          } catch {
            return key;
          }
        })();
        const name = data.projects.find(project => project.id === projectId)?.name;
        return (
          <div key={key} className="settings-record-line">
            <div>
              <strong title={name ? undefined : key}>{name ?? key}</strong>
              <span>{entry.modelId}{entry.thinkingLevel ? ` · ${entry.thinkingLevel}` : ''}</span>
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
              <RotateCcw size={13} aria-hidden="true"/>
            </button>
          </div>
        );
      })}
    </div>
  );

  const archiveRecords = (
    <div className="settings-records">
      {data.counts.archivedThreads !== data.archivedThreads.length && (
        <p className="settings-empty">Showing {data.archivedThreads.length} of {data.counts.archivedThreads} archived threads.</p>
      )}
      {data.archivedThreads?.length ? (
        data.archivedThreads.map(thread => (
          <section className="settings-row" key={thread.id}>
            <div className="settings-row-copy">
              <h3>{thread.title}</h3>
              <p>{thread.projectName ?? 'Thread'}</p>
            </div>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void settingsOperation(() => command('thread.restore', {}, thread.id).then(guardedRefresh))
                  .catch(cause => setError(String(cause)))
                  .finally(() => setBusy(false));
              }}
            >
              Restore
            </button>
          </section>
        ))
      ) : (
        <div className="settings-empty-card">
          <p>{data.counts.archivedThreads ? 'No archived threads are available here.' : 'No archived threads.'}</p>
        </div>
      )}
    </div>
  );

  const row = (id: string, title: string, description: string | undefined, control: ReactNode) => (
    <section className="settings-row" data-setting-id={id}>
      <div className="settings-row-copy">
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      <div className="settings-row-control">{control}</div>
    </section>
  );

  const advanced = (id: SettingsSectionId, children: ReactNode) => (
    <details
      className="settings-advanced"
      data-settings-advanced={id}
      open={Boolean(advancedOpen[id])}
      onToggle={event => setSectionAdvanced(id, event.currentTarget.open)}
    >
      <summary>Advanced</summary>
      <div className="settings-advanced-body">{children}</div>
    </details>
  );

  return (
    <div
      ref={settingsLayout}
      className="settings-layout"
      onKeyDownCapture={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        if (cancelShortcutCapture(event.target)) { event.preventDefault(); event.stopPropagation(); }
      }}
      onKeyDown={event => {
        if (searching && !event.nativeEvent.isComposing && matchesShortcut(event, chordFor('settings-clear-search'))) {
          event.preventDefault();
          event.stopPropagation();
          setQuery('');
        }
      }}
    >
      <aside className="settings-navigation">
        <label className="settings-search">
          <Search size={14} aria-hidden="true"/>
          <input
            type="search"
            aria-label="Search all settings"
            placeholder="Search settings"
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
        </label>
        <div className="settings-section-select">
          <Select
            aria-label="Settings section"
            value={section}
            options={SETTINGS_SECTIONS.map(([value, label]) => ({ value, label }))}
            onValueChange={chooseSection}
          />
        </div>
        <nav
          ref={navigation}
          role="tablist"
          aria-orientation="vertical"
          aria-label="Settings sections"
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            const intent = matchesShortcut(event, chordFor('settings-next-section'))
              ? 'next'
              : matchesShortcut(event, chordFor('settings-previous-section'))
                ? 'previous'
                : matchesShortcut(event, chordFor('settings-first-section'))
                  ? 'first'
                  : matchesShortcut(event, chordFor('settings-last-section'))
                    ? 'last'
                    : null;
            if (!intent) return;
            const buttons = [...event.currentTarget.querySelectorAll('button')];
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            event.preventDefault();
            const nextButton = buttons[intent === 'first' ? 0 : intent === 'last' ? buttons.length - 1 : (index + (intent === 'next' ? 1 : -1) + buttons.length) % buttons.length];
            if (!nextButton) return;
            nextButton.click();
            nextButton.focus();
          }}
        >
          {SETTINGS_SECTIONS.map(([id, label]) => {
            const selectedTab = !searching && section === id;
            const tabStop = searching ? SETTINGS_SECTIONS[0][0] === id : selectedTab;
            return (
              <button
                type="button"
                role="tab"
                id={'settings-tab-' + id}
                aria-controls="settings-panel"
                aria-selected={selectedTab}
                tabIndex={tabStop ? 0 : -1}
                key={id}
                className={selectedTab ? 'selected' : ''}
                onClick={() => chooseSection(id)}
                aria-current={selectedTab ? 'page' : undefined}
              >
                <span>{label}</span>
              </button>
            );
          })}
        </nav>
      </aside>
      <div
        ref={content}
        className="settings-content"
        aria-label="Settings content"
        role="tabpanel"
        id="settings-panel"
        aria-labelledby={'settings-tab-' + section}
      >
        <div className="settings-page-heading">
          <h1>{heading}</h1>
          <span className="settings-save-state" data-state={busy ? 'saving' : saved ? 'saved' : 'idle'} role="status">
            {busy ? 'Saving…' : saved ? <><Check size={12}/>Saved</> : null}
          </span>
        </div>
        {error && <p role="status" className="notice error-text">{error}</p>}
        {searching && (
          <>
            <div className="settings-results">
              {searchResults.map((item: SupportedSettingRow) => (
                <button type="button" key={item.id} className="settings-result" onClick={() => revealTarget(item)}>
                  <strong>{item.title}</strong>
                  <span className="settings-result-section">{item.sectionLabel}{item.advanced ? ' · Advanced' : ''}</span>
                </button>
              ))}
            </div>
            {searchResults.length === 0 && <p className="settings-empty">No matching settings.</p>}
          </>
        )}
        <div style={{ display: searching ? 'none' : 'contents' }}>
          {section === 'general' && (
            <>
              {newTaskModelError && <p role="status" className="error-text">{newTaskModelError}</p>}
              {row(
                'default-model',
                'Default model',
                'For new threads.',
                <div className="settings-inline-controls">
                  <Select
                    aria-label="Default model"
                    disabled={busy || newTaskModels.length === 0}
                    value={data.settings.modelId ?? ''}
                    options={[{ value: '', label: 'Select model', disabled: true }, ...newTaskModels.map(model => ({ value: model.id, label: model.name }))]}
                    onValueChange={modelId => void persist({ modelId })}
                  />
                  <button type="button" className="quiet" disabled={busy} onClick={() => void refreshModels(true)}>Refresh</button>
                </div>,
              )}
              {row(
                'send-shortcut',
                'Send shortcut',
                'Shift+Enter adds a new line.',
                <Select
                  aria-label="Send shortcut"
                  disabled={busy}
                  value={preferences.sendShortcut}
                  options={[
                    { value: 'enter', label: 'Enter' },
                    { value: 'mod-enter-multiline', label: 'Ctrl / ⌘ Enter (multiline)' },
                    { value: 'mod-enter', label: 'Ctrl / ⌘ Enter' },
                  ]}
                  onValueChange={sendShortcut => void update({ sendShortcut: sendShortcut as UiPreferences['sendShortcut'] })}
                />,
              )}
              {row(
                'composer-spellcheck',
                'Check spelling',
                undefined,
                <SettingsSwitch
                  label="Check spelling"
                  checked={preferences.composerSpellcheck}
                  busy={busy}
                  onToggle={() => void update({ composerSpellcheck: !preferences.composerSpellcheck })}
                />,
              )}
              {row(
                'thread-notifications',
                'Task notifications',
                desktop ? undefined : 'Desktop app only.',
                <Select
                  aria-label="Task notifications"
                  disabled={busy || !desktop}
                  value={preferences.threadNotifications}
                  options={[
                    { value: 'off', label: 'Off' },
                    { value: 'notifications', label: 'Popups' },
                    { value: 'sound', label: 'Sound' },
                    { value: 'both', label: 'Popups and sound' },
                  ]}
                  onValueChange={threadNotifications => void update({ threadNotifications: threadNotifications as UiPreferences['threadNotifications'] })}
                />,
              )}
              {advanced(
                'general',
                <>
                  {desktop && <StartupSettings/>}
                  {desktop && (
                    <section className="settings-row" data-setting-id="keep-awake-tasks">
                      <div className="settings-row-copy">
                        <h2>Keep the PC awake</h2>
                        <p className={`settings-power-status settings-power-${powerState?.state ?? 'off'}`} role="status" aria-live="polite">
                          <span className="settings-power-dot" aria-hidden="true"/>{powerLabel}
                        </p>
                      </div>
                      <div className="settings-row-control">
                        <SettingsSwitch
                          label="Keep the PC awake"
                          checked={preferences.keepAwakeTasks}
                          busy={busy}
                          onToggle={() => void update({ keepAwakeTasks: !preferences.keepAwakeTasks })}
                        />
                      </div>
                    </section>
                  )}
                  {row(
                    'time-format',
                    'Time format',
                    undefined,
                    <Select
                      aria-label="Time format"
                      disabled={busy}
                      value={preferences.timeFormat}
                      options={[
                        { value: 'system', label: 'System' },
                        { value: '12h', label: '12 hour' },
                        { value: '24h', label: '24 hour' },
                      ]}
                      onValueChange={timeFormat => void update({ timeFormat: timeFormat as UiPreferences['timeFormat'] })}
                    />,
                  )}
                  {row(
                    'archive-confirmation',
                    'Archive confirmation',
                    'Ask before archiving a thread.',
                    <SettingsSwitch
                      label="Archive confirmation"
                      checked={preferences.archiveConfirmation}
                      busy={busy}
                      onToggle={() => void update({ archiveConfirmation: !preferences.archiveConfirmation })}
                    />,
                  )}
                  {row(
                    'in-app-notifications',
                    'In-app notifications',
                    desktop ? undefined : 'Desktop app only.',
                    <SettingsSwitch
                      label="In-app notifications"
                      checked={preferences.inAppNotifications}
                      busy={busy}
                      disabled={!desktop}
                      onToggle={() => void update({ inAppNotifications: !preferences.inAppNotifications })}
                    />,
                  )}
                  {row(
                    'notification-volume',
                    'Sound',
                    desktop ? undefined : 'Desktop app only.',
                    <div className="settings-inline-controls">
                      <output htmlFor="notification-volume">{usagePercent(preferences.notificationVolume * 100)}</output>
                      <label className="settings-range">
                        <input
                          id="notification-volume"
                          type="range"
                          aria-label="Sound volume"
                          min="0"
                          max="1"
                          step=".05"
                          disabled={busy || !desktop}
                          value={preferences.notificationVolume}
                          onChange={event => void update({ notificationVolume: Number(event.target.value) })}
                        />
                      </label>
                      <button type="button" className="quiet" disabled={busy || !desktop} onClick={() => void previewSound()}>Test</button>
                    </div>,
                  )}
                  {row(
                    'notification-preview',
                    'Preview privacy',
                    desktop ? undefined : 'Desktop app only.',
                    <Select
                      aria-label="Preview privacy"
                      disabled={busy || !desktop}
                      value={preferences.notificationPreview}
                      options={[
                        { value: 'full', label: 'Message preview' },
                        { value: 'title', label: 'Title only' },
                        { value: 'private', label: 'Private' },
                      ]}
                      onValueChange={notificationPreview => void update({ notificationPreview: notificationPreview as UiPreferences['notificationPreview'] })}
                    />,
                  )}
                  {row(
                    'notification-quiet-hours',
                    'Quiet hours',
                    desktop ? 'Mute popups and sound.' : 'Desktop app only.',
                    <SettingsSwitch
                      label="Quiet hours"
                      checked={hours.enabled}
                      busy={busy}
                      disabled={!desktop}
                      onToggle={() => void update({ notificationQuietHours: { ...hours, enabled: !hours.enabled } })}
                    />,
                  )}
                  {hours.enabled && (
                    <div className="settings-row quiet-hours-times">
                      <label>From<input type="time" aria-label="Quiet hours start" disabled={busy || !desktop} value={hours.start} onChange={event => { if (event.target.value) void update({ notificationQuietHours: { ...hours, start: event.target.value } }); }}/></label>
                      <label>Until<input type="time" aria-label="Quiet hours end" disabled={busy || !desktop} value={hours.end} onChange={event => { if (event.target.value) void update({ notificationQuietHours: { ...hours, end: event.target.value } }); }}/></label>
                    </div>
                  )}
                  <div className="settings-row-reveal" data-open={preferences.composerSpellcheck} inert={!preferences.composerSpellcheck}>
                    {row('spellcheck-language', 'Spelling language', undefined, <SpellcheckLanguageControl preferences={preferences} update={update} busy={busy} desktop={desktop}/>)}
                  </div>
                  <div className="settings-shortcuts-section">
                    <h2 className="settings-subheading">Keyboard shortcuts</h2>
                    {CORE_PREFERENCE_BINDINGS.map(({ preference, label }) => (
                      <section key={preference} className="settings-row" data-setting-id={`harness-keybinding-${preference}`} tabIndex={-1}>
                        <div className="settings-row-copy">
                          <h3>{label}</h3>
                        </div>
                        <div className="settings-row-control">
                          <ShortcutInput
                            action={preference}
                            label={label}
                            value={keybindingsForPlatform[preference]}
                            bindings={keybindingsForPlatform}
                            busy={busy}
                            save={(key, value) => void persist({ preferences: { keybindings: { [key]: value } } })}
                          />
                        </div>
                      </section>
                    ))}
                    <div data-setting-id="harness-keyboard-reference">
                      <KeyboardReference keybindings={keybindingsForPlatform} excludePreferences={CORE_SHORTCUT_ACTIONS}/>
                    </div>
                  </div>
                </>,
              )}
            </>
          )}

          {section === 'appearance' && (
            <AppearanceSettings
              preferences={preferences}
              theme={data.settings.theme}
              busy={busy}
              save={(patch, theme) => persist({ preferences: patch, ...(theme ? { theme } : {}) })}
              advancedOpen={Boolean(advancedOpen.appearance)}
              onAdvancedOpenChange={open => setSectionAdvanced('appearance', open)}
            />
          )}

          {connectionsOpened && (
            <div data-setting-id="harness-accounts" hidden={searching || section !== 'accounts'}>
              <Connections
                snapshot={data}
                refresh={guardedRefresh}
                loadModels={refreshModels}
                onAuthChanged={notifyAccountAuthChanged}
                providerId={connectionProvider}
                onProviderChange={setConnectionProvider}
                initialExpanded={expandedProvider}
              />
            </div>
          )}
          {section === 'accounts' && advanced(
            'accounts',
            <div data-setting-id="network-proxy"><NetworkProxySettings/></div>,
          )}

          {section === 'agent' && (
            <>
              <PersonalInstructionsCard
                enabled={preferences.personalInstructionsEnabled}
                update={patch => void update(patch)}
                desktop={desktop?.bridge}
              />
              <div className="settings-row-group">
                {row(
                  'project-overview',
                  'Granted folders and files',
                  undefined,
                  <button type="button" className="secondary" onClick={addResource}>Add</button>,
                )}
                <div className="settings-records">
                  <GrantResources resources={data.resources} busy={busy} setBusy={setBusy} setError={setError} refresh={guardedRefresh}/>
                </div>
              </div>
              <div data-setting-id="harness-skills">
                <SkillLibrary snapshot={data} refresh={guardedRefresh} busy={busy}/>
              </div>
              <div data-setting-id="harness-integrations">
                <IntegrationSettings/>
              </div>
              {advanced(
                'agent',
                <>
                  <AgentFileProtection projects={data.projects.map(project => ({ id: `project:${project.id}`, label: project.name }))} busy={busy}/>
                  <section className="settings-card" data-setting-id="harness-runtime">
                    {environmentSettings ?? <p className="settings-card-intro">Environment variables are unavailable here.</p>}
                  </section>
                  <div data-setting-id="hooks">
                    <HookSettings/>
                  </div>
                  <LearningSwitch
                    enabled={preferences.learningEnabled}
                    supported={data.learning?.supported !== false}
                    busy={busy}
                    onChange={value => void update({ learningEnabled: value })}
                  />
                  {hasProjectDefaults && (
                    <div className="settings-row-group" data-setting-id="project-model-defaults">
                      <section className="settings-row">
                        <div className="settings-row-copy">
                          <h2>Project model defaults</h2>
                        </div>
                      </section>
                      {projectDefaultRecords}
                    </div>
                  )}
                </>,
              )}
            </>
          )}

          {section === 'about' && (
            <>
              <div data-setting-id="app-version">
                <p className="settings-version">Gen V1 {version} · {desktop ? 'Windows desktop' : 'Browser'}</p>
                <UpdateControl/>
              </div>
              <div className="settings-row-group">
                {row(
                  'archive',
                  'Archived threads',
                  undefined,
                  data.counts.archivedThreads > 0 ? <span className="settings-value">{data.counts.archivedThreads} archived</span> : null,
                )}
                {archiveRecords}
              </div>
              {row(
                'open-source-notices',
                'Open-source notices',
                'Includes open-source software. Full license texts are in THIRD_PARTY_NOTICES.md inside the app.',
                null,
              )}
              {advanced(
                'about',
                <section className="settings-row" data-setting-id="settings-transfer">
                  <SettingsTransfer theme={data.settings.theme} preferences={preferences} persist={persist}/>
                </section>,
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
