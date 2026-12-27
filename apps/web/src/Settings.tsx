import {persistSettingsChange, SettingsRefreshError, settingsOperation, settleSettingsOperations} from './settings-operations';
import {registerEditorHandoff} from './editor-handoff';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {notifyAccountAuthChanged,onAccountCatalogChanged,mergeAccountModels,saveDefaultModel} from './account-api';
import {defaultModelKey} from './model-key';
import type {AccountAuthTarget} from '../../../packages/contracts/authentication';
import { Check, MoreHorizontal, RotateCcw, Search, ChevronRight } from 'lucide-react';
import type { ModelInfo, Snapshot } from '../../../packages/contracts';
import { getPreferences, DEFAULT_PREFERENCES, type UiPreferences } from '../../../packages/contracts/preferences';
import { Select } from '../../../packages/ui-shell/Select';
import { ActionMenu } from '../../../packages/ui-shell/ActionMenu';
import { toast } from '../../../packages/ui-shell/Toast';
import { command, getModels } from './api';
import { PersonalInstructionsCard } from './PersonalInstructionsCard';
import { EDITABLE_BINDINGS, SETTINGS_ROWS, SETTINGS_SECTIONS, settingAvailability, type SettingsInventoryRow, type SettingsSectionId } from './settings-inventory';
export { SETTINGS_ROWS, SETTINGS_SECTIONS, settingAvailability };
import { buildSupportedSettings, searchSettings, type SupportedSettingRow } from './settings-registry';
import { PREFERENCE_BINDINGS, MODIFIER_REQUIRED_BINDINGS, captureKeyForChord, chordFor, chordNeedsModifier, findChordConflict, isReservedChord, resolveKeybindingsForPlatform } from './keyboard-bindings';
import { matchesShortcut } from './shell-layout';
import { KeyboardReference } from './KeyboardReference';
import { SettingsTransfer } from './SettingsTransfer';
import { useDesktop } from './desktop-context';
import { Connections } from './Connections';
import { SkillLibrary } from './SkillLibrary';
import { IntegrationSettings } from './IntegrationSettings';
import { McpServerSettings } from './McpServerSettings';
import { UpdateControl } from './UpdateControl';
import { AppearanceSettings } from './AppearanceSettings';
import { StartupSettings } from './StartupSettings';
import { NetworkProxySettings } from './NetworkProxySettings';
import { AgentFileProtection } from './AgentFileProtection';
import { HookSettings } from './HookSettings';
import { version } from '../../../package.json';
import {settingsDataFromSnapshot, type SettingsData} from './settings-data';
import './settings.css';
import {errorMessage} from '../../../packages/ui-shell/format-utils';

// Old section ids still arrive from links and commands elsewhere in the app.
const legacySections: Record<string, SettingsSectionId> = { chat: 'general', threads: 'general', notifications: 'general', keybindings: 'general', browser: 'general', diffs: 'appearance', 'source-control': 'appearance', providers: 'accounts', connections: 'accounts', projects: 'agent', worktrees: 'agent', skills: 'agent', integrations: 'agent', hooks: 'agent', maintenance: 'about', archived: 'about', diagnostics: 'about', licenses: 'about' };
const preferenceRows: Record<string, { key: keyof UiPreferences; options?: readonly string[]; labels?: readonly string[]; description?: string; desktopOnly?: boolean }> = {
  'send-shortcut': { key: 'sendShortcut', options: ['enter', 'mod-enter-multiline', 'mod-enter'], labels: ['Enter', 'Ctrl / ⌘ Enter (multiline)', 'Ctrl / ⌘ Enter'], description: 'Shift Enter adds a new line.' },
  'composer-spellcheck': { key: 'composerSpellcheck' },
  'thread-notifications': { key: 'threadNotifications', options: ['off', 'notifications', 'sound', 'both'], labels: ['Off', 'Popups', 'Sound', 'Popups and sound'], description: 'When a task finishes, fails or needs you.', desktopOnly: true },
  'time-format': { key: 'timeFormat', options: ['system', '12h', '24h'], labels: ['System', '12 hour', '24 hour'] },
  'archive-confirmation': { key: 'archiveConfirmation', description: 'Ask before archiving a thread.' },
  'in-app-notifications': { key: 'inAppNotifications', description: 'Show notices for other tasks in the app.', desktopOnly: true },
  'notification-preview': { key: 'notificationPreview', options: ['full', 'title', 'private'], labels: ['Message preview', 'Title only', 'Private'], description: 'What a popup shows.', desktopOnly: true },
  'keep-awake-tasks': { key: 'keepAwakeTasks' },
  'skill-learning-enabled': { key: 'learningEnabled', description: 'Saves useful steps as skills. Uses your subscription.' },
};
const SUPPORTED_SETTINGS = buildSupportedSettings(SETTINGS_ROWS, SETTINGS_SECTIONS);
const rowTitle = (id: string) => SETTINGS_ROWS.find(row => row.id === id)!.title;
function PreferenceControl({ item, preferences, update, busy, disabled }: { item: Pick<SettingsInventoryRow, 'id' | 'title'>; preferences: UiPreferences; update: (value: Partial<UiPreferences>) => Promise<void>; busy: boolean; disabled?: boolean }) {
  const definition = preferenceRows[item.id]!, value = preferences[definition.key], off = busy || disabled;
  if (definition.options) return <Select aria-label={item.title} disabled={off} value={String(value)} onValueChange={next => void update({ [definition.key]: next })} options={definition.options.map((option, index) => ({ value: option, label: definition.labels?.[index] ?? option }))}/>;
  // Keep keyboard focus on the switch during a write so a repeat press can't activate the dialog's Close button.
  return <button type="button" role="switch" aria-label={item.title} aria-checked={Boolean(value)} aria-disabled={busy || undefined} disabled={disabled} className="settings-switch" onClick={() => { if (!off) void update({ [definition.key]: !value }); }}><span/></button>;
}
function ShortcutInput({ action, label, value, bindings, save, busy }: { action: keyof UiPreferences['keybindings']; label: string; value: string; bindings: UiPreferences['keybindings']; save: (key: string, value: string) => void; busy: boolean }) {
  const desktop = useDesktop();
  const [error, setError] = useState(''), [conflict, setConflict] = useState<{chord: string; label: string} | null>(null);
  useEffect(() => { if (!error) return; const timer = setTimeout(() => setError(''), 4000); return () => clearTimeout(timer); }, [error]);
  const defaultValue = resolveKeybindingsForPlatform(DEFAULT_PREFERENCES.keybindings, Boolean(desktop))[action];
  const commit = (chord: string) => {
    const clash = PREFERENCE_BINDINGS.find(binding => binding.preference !== action && bindings[binding.preference] === chord);
    if (clash) { setConflict({ chord, label: clash.label }); setError(''); return; }
    if (MODIFIER_REQUIRED_BINDINGS.has(action) && chordNeedsModifier(chord)) { setConflict(null); setError('Add Ctrl, Alt or Meta.'); return; }
    const overlap = findChordConflict(chord, action, bindings);
    if (overlap) { setConflict(null); setError(`Conflicts with “${overlap}”.`); return; }
    setConflict(null); setError(''); save(action, chord);
  };
  const capture = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || (event.key === 'Tab' && !(event.ctrlKey || event.metaKey || event.altKey))) return;
    event.preventDefault(); event.stopPropagation();
    if (['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) return;
    const key = captureKeyForChord(event);
    const modified = event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
    const reserved = ['Backspace', 'Delete', 'Enter', 'Escape', ' '].includes(event.key);
    const reject = (message: string) => { setConflict(null); setError(message); };
    if (!modified) {
      if (event.key === 'Escape' && action === 'stop') { commit('Escape'); return; }
      if (/^F(?:[1-9]|1[0-2])$/.test(key)) { if (!desktop && isReservedChord(key)) return reject('Chrome keeps that shortcut. Pick another.'); commit(key); return; }
      return reject(reserved ? "That key can't be a shortcut." : 'Add a modifier: shortcuts must use Ctrl, Alt or Shift.');
    }
    if (reserved) return reject("That key can't be a shortcut.");
    const chord = [event.ctrlKey ? 'Ctrl' : '', event.metaKey ? 'Meta' : '', event.altKey ? 'Alt' : '', event.shiftKey ? 'Shift' : '', key].filter(Boolean).join('+');
    // Browser-reserved only: the desktop app registers real accelerators and may honor chords Chrome keeps.
    if (!desktop && isReservedChord(chord)) return reject('Chrome keeps that shortcut. Pick another.');
    commit(chord);
  };
  return <span className="settings-shortcut-field">
    <span className="settings-shortcut-input-row">
      <input aria-label={`${label} shortcut`} title={desktop ? 'Focus and press a shortcut' : "Focus and press a shortcut. Browser-reserved keys can't be used."} readOnly value={value} disabled={busy} onKeyDown={capture}/>
      {value !== defaultValue && <button type="button" className="settings-shortcut-reset" aria-label={`Reset ${label} to ${defaultValue}`} disabled={busy} onClick={() => { setConflict(null); setError(''); save(action, defaultValue); }}>Reset</button>}
    </span>
    {error && <span className="settings-shortcut-error" role="alert">{error}</span>}
    {conflict && <span className="settings-shortcut-confirm" role="alert">Already used by {conflict.label}. <button type="button" disabled={busy} onClick={() => { save(action, conflict.chord); setConflict(null); }}>Use anyway</button><button type="button" disabled={busy} onClick={() => setConflict(null)}>Cancel</button></span>}
  </span>;

}
function SpellcheckLanguageControl({ title, preferences, update, busy, desktop }: { title: string; preferences: UiPreferences; update: (value: Partial<UiPreferences>) => Promise<void>; busy: boolean; desktop: ReturnType<typeof useDesktop> }) {
  const [languages, setLanguages] = useState<{ platformManaged: boolean; available: string[] } | null>(null);
  useEffect(() => { let active = true; void desktop?.bridge.spellcheckLanguages?.().then(value => { if (active) setLanguages(value); }).catch(() => { if (active) setLanguages({ platformManaged: false, available: [] }); }); return () => { active = false; }; }, [desktop?.bridge]);
  const displayNames = new Intl.DisplayNames([navigator.language], { type: 'language' });
  if (!desktop) return <span className="settings-note muted">Your browser chooses the spelling language.</span>;
  if (languages?.platformManaged) return <span className="settings-note muted">macOS uses the languages set in System Settings &gt; Keyboard &gt; Text Input.</span>;
  const labels = (languages?.available ?? []).map(tag => ({ tag, label: displayNames.of(tag) ?? tag }));
  const collisions = new Set(labels.map((a, i) => labels.some((b, j) => i !== j && a.label === b.label)).map((hit, i) => hit ? labels[i]!.tag : '').filter(Boolean));
  const options = [{ value: '', label: 'Match system' }, ...[...labels].sort((a, b) => a.label.localeCompare(b.label)).map(({ tag, label }) => ({ value: tag, label: collisions.has(tag) ? `${label} (${tag})` : label }))];
  return <Select aria-label={title} disabled={busy} value={preferences.spellcheckLanguage ?? ''} onValueChange={next => void update({ spellcheckLanguage: next === '' ? null : next })} options={options}/>;
}
/** A long form stays one row until it is opened. */
function SettingsFold({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return <details className="settings-fold" data-setting-id={id}><summary><h2>{title}</h2><ChevronRight size={14} aria-hidden="true"/></summary>{children}</details>;
}
export interface SettingsActions {
  environmentSettings?: ReactNode;
  modelError: string; refresh: () => Promise<void>; loadModels: (refresh?: boolean, target?: AccountAuthTarget) => Promise<void>;
  close: () => void; addResource: () => void; initialSection?: string; keybindings?: UiPreferences['keybindings'];
}
export function Settings({snapshot, ...actions}: SettingsActions & {snapshot: Snapshot}) {
  return <SettingsView {...actions} data={settingsDataFromSnapshot(snapshot)}/>;
}
type GrantResourceRow = SettingsData['resources'][number];
function GrantResources({resources, busy, setBusy, setError, refresh}: {resources: readonly GrantResourceRow[]; busy: boolean; setBusy: (value: boolean) => void; setError: (message: string) => void; refresh: () => Promise<void>}) {
  const groups: {key: string; label: string; kind: string; path: string; writable: boolean; grants: GrantResourceRow[]}[] = [];
  for (const resource of resources) {
    const key = `${resource.path}${resource.writable ? '|w' : '|r'}`;
    const existing = groups.find(group => group.key === key);
    if (existing) existing.grants.push(resource);
    else groups.push({key, label: resource.label, kind: resource.kind, path: resource.path, writable: resource.writable, grants: [resource]});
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
    setBusy(true); setError('');
    void settingsOperation(action)
      .catch(cause => setError(cause instanceof Error ? cause.message : 'The grant change could not be saved. Retry your change.'))
      .finally(() => setBusy(false));
  };
  const changePermission = (group: typeof groups[number], writable: boolean) => {
    if (writable === group.writable) return;
    run(async () => { for (const grant of group.grants) await command('resource.update', {resourceId: grant.id, writable}, grant.threadId); await refresh(); });
  };
  const revoke = (group: typeof groups[number]) => {
    setConfirming(null);
    setRemoving(group.key);
    const reduced = typeof document !== 'undefined' && document.documentElement.matches(':is([data-motion=reduced],[data-motion=off])');
    const delay = reduced ? 0 : 150;
    run(async () => {
      try {
        await new Promise(resolve => setTimeout(resolve, delay));
        for (const grant of group.grants) await command('resource.revoke', {resourceId: grant.id}, grant.threadId);
        await refresh();
        toast(`${group.label} removed.`);
      } finally { setRemoving(null); }
    });
  };
  return <>{groups.map(group => {
    const count = group.grants.length;
    const ownerCount = new Set(group.grants.map(grant => grant.threadId)).size;
    const ownerLabel = ownerCount === 1 ? group.grants[0].threadTitle || '1 thread' : `${ownerCount} threads`;
    const items = [
      {id: 'read-only', label: 'Read only', checked: !group.writable, onSelect: () => changePermission(group, false)},
      {id: 'approved-changes', label: 'Edits with approval', checked: group.writable, onSelect: () => changePermission(group, true)},
      {id: 'remove-grant', label: 'Remove access', onSelect: () => setConfirming(group.key)},
    ];
    return <div key={group.key} ref={element => { if (element) rows.current.set(group.key, element); else rows.current.delete(group.key); }} className={`grant-row${removing === group.key ? ' removing' : ''}`}>
      <div className="grant-main">
        <strong>{group.label}{count > 1 && <span className="grant-count">×{count}</span>}</strong>
        <span className="grant-path" title={`${group.path} · ${ownerLabel}`}>{group.path}</span>
      </div>
      <span className="settings-state">{group.writable ? 'Edits with approval' : 'Read only'}</span>
      <ActionMenu label={`${group.label} options`} icon={<MoreHorizontal size={14} aria-hidden="true"/>} iconOnly open={menu === group.key} onOpenChange={open => setMenu(open ? group.key : null)} disabled={busy} items={items}/>
      {confirming === group.key && <div className="grant-confirm" role="group" aria-label={`Remove ${group.label}?`} onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); collapseConfirm(group.key); return; }
        if (event.key === 'Tab') {
          const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
          if (buttons.length === 0) return;
          // The strip owns Tab while it is open: keep focus cycling on Remove/Keep
          // and do not let the enclosing modal edge-wrap pull focus out.
          event.preventDefault();
          event.stopPropagation();
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index === buttons.length - 1 ? 0 : index + 1);
          buttons[next]?.focus();
        }
      }}>
        <span>{count > 1 ? `Remove all ${count} grants for ${group.label}?` : `Remove ${group.label}?`}</span>
        <button type="button" className="danger ghost" autoFocus disabled={busy} onClick={() => revoke(group)}>Remove</button>
        <button type="button" className="ghost" disabled={busy} onClick={() => collapseConfirm(group.key)}>Keep</button>
      </div>}
    </div>;
  })}</>;
}

const SETTINGS_FOCUSABLE = 'button, input, textarea, select, a[href], summary, [tabindex]';
const isVisibleEnabledControl = (element: HTMLElement) => !element.matches(':disabled') && element.getAttribute('aria-disabled') !== 'true' && element.tabIndex >= 0 && element.getClientRects().length > 0 && !element.closest('[inert], [hidden]') && getComputedStyle(element).visibility !== 'hidden';

export function SettingsView({data, modelError, refresh, loadModels, addResource, initialSection = 'general', environmentSettings, keybindings}: SettingsActions & {data: SettingsData}) {
  const desktop = useDesktop();
  useLayoutEffect(() => registerEditorHandoff('settings-writes', settleSettingsOperations), []);
  const navigation = useRef<HTMLElement>(null), content = useRef<HTMLDivElement>(null);
  const settingsLayout = useRef<HTMLDivElement>(null);
  const target = legacySections[initialSection] ?? SETTINGS_SECTIONS.find(([id]) => id === initialSection)?.[0] ?? 'general';
  const [section, setSection] = useState<SettingsSectionId>(target), [advancedOpen, setAdvancedOpen] = useState(false);
  const [query, setQuery] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState(false);
  // The "Saved" chip only describes the save just performed (issue #1929):
  // it clears on section/search change, on any refresh that did not come
  // from the save itself, and after 4000ms so it never lingers.
  const fromSave = useRef(false);
  const guardedRefresh = useCallback(async () => { if (!fromSave.current) setSaved(false); return refresh(); }, [refresh]);
  useEffect(() => { setSaved(false); }, [section, query]);
  useEffect(() => { if (!saved) return; const timer = setTimeout(() => setSaved(false), 4000); return () => clearTimeout(timer); }, [saved]);
  const [pendingTarget, setPendingTarget] = useState<string | null>(null);
  const [connectionProvider,setConnectionProvider]=useState<string|null>(null);
  const [connectionsOpened,setConnectionsOpened]=useState(target==='accounts');
  const [newTaskModels, setNewTaskModels] = useState<ModelInfo[]>([]), [newTaskModelError, setNewTaskModelError] = useState(modelError);
  const catalogRequest = useRef(0), catalogRead = useRef<AbortController|null>(null);
  const selectedAccountsKey = JSON.stringify(Object.entries(data.settings.selectedAccounts ?? {}).sort(([left], [right]) => left.localeCompare(right)));
  const catalogSelection = useRef(selectedAccountsKey); catalogSelection.current = selectedAccountsKey;
  const loadNewTaskModels = useCallback(async (force = false,target?:AccountAuthTarget) => {
    const request = ++catalogRequest.current, selection = catalogSelection.current;
    catalogRead.current?.abort(); const controller = new AbortController(); catalogRead.current = controller;
    try { const result = await getModels(force, controller.signal, target); if (request === catalogRequest.current && selection === catalogSelection.current) { setNewTaskModels(current=>mergeAccountModels(current,result.models,target)); setNewTaskModelError(result.error ?? ''); } }
    catch (cause) { if (!controller.signal.aborted && request === catalogRequest.current && selection === catalogSelection.current) { setNewTaskModels(current=>mergeAccountModels(current,[],target)); setNewTaskModelError(errorMessage(cause, 'Models could not be loaded.')); } }
    finally { if (catalogRead.current === controller) catalogRead.current = null; }
  }, []);
  useLayoutEffect(() => { setNewTaskModels([]); setNewTaskModelError(''); void loadNewTaskModels(true); return () => { catalogRequest.current++; catalogRead.current?.abort(); catalogRead.current = null; }; }, [loadNewTaskModels, selectedAccountsKey]);
  useEffect(()=>onAccountCatalogChanged(async (target,reason)=>{if(reason!=='reconciled')await loadNewTaskModels(true,target);}),[loadNewTaskModels]);
  const refreshModels = async (force = false, target?: AccountAuthTarget) => { await Promise.all([loadModels(force, target), loadNewTaskModels(force, target)]); };
  const preferences = getPreferences(data.settings);
  const keybindingsForPlatform = keybindings ?? resolveKeybindingsForPlatform(preferences.keybindings, Boolean(desktop));
  useLayoutEffect(() => { navigation.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' }); content.current?.scrollTo(0, 0); }, [section]);
  // A selected search result opens its section (and Advanced, when the row is inside it),
  // then measures after one frame so the row has laid out.
  useLayoutEffect(() => {
    if (!pendingTarget) return;
    const viewport = content.current;
    if (!viewport) { setPendingTarget(null); return; }
    const frame = requestAnimationFrame(() => {
      const node = viewport.querySelector<HTMLElement>(`[data-setting-id="${CSS.escape(pendingTarget)}"]`);
      if (!node) { viewport.tabIndex = -1; viewport.focus(); setPendingTarget(null); return; }
      for (let fold = node.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null) fold.open = true;
      let focusTarget = [node, ...node.querySelectorAll<HTMLElement>(SETTINGS_FOCUSABLE)].find(element => element.matches(SETTINGS_FOCUSABLE) && isVisibleEnabledControl(element));
      if (!focusTarget) { node.tabIndex = -1; focusTarget = node; }
      const targetRect = focusTarget.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
      const scale = bounds.height / viewport.offsetHeight || 1;
      const height = targetRect.height / scale, centered = Math.max(0, (viewport.clientHeight - height) / 2);
      viewport.scrollTop += (targetRect.top - bounds.top) / scale - (height > viewport.clientHeight ? 12 : centered);
      focusTarget.focus({preventScroll: true});
      setPendingTarget(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingTarget, section, query, advancedOpen]);
  const persist = useCallback(async (payload: Record<string, unknown>) => {
    if (busy) return false;
    setBusy(true); setSaved(false); setError('');
    try { fromSave.current = true; await persistSettingsChange(() => command('settings.update', payload), guardedRefresh); setSaved(true); return true; }
    catch (cause) {
      if (cause instanceof SettingsRefreshError) { setSaved(true); setError('Saved, but the view could not refresh. Reopen Settings to resync.'); return true; }
      setError(errorMessage(cause, 'Settings could not be saved. Retry your change.')); return false;
    }
    finally { fromSave.current = false; setBusy(false); }
  }, [busy, guardedRefresh]);
  const cancelShortcutCapture = useCallback((target: EventTarget|null) => {
    if (!(target instanceof HTMLInputElement) || !target.readOnly) return false;
    const row = target.closest<HTMLElement>('[data-setting-id^="harness-keybinding-"]');
    if (!row || !settingsLayout.current?.contains(row)) return false;
    row.focus({preventScroll:true});
    if (row.dataset.settingId === 'harness-keybinding-stop') void persist({preferences:{keybindings:{stop:'Escape'}}});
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
    // The dialog receives native cancel even when keydown does not bubble.
    dialog.addEventListener('cancel', cancel, true);
    return () => dialog.removeEventListener('cancel', cancel, true);
  }, [cancelShortcutCapture]);
  const update = async (value: Partial<UiPreferences>) => { await persist({ preferences: value }); };
  const searching = query.trim().length > 0;
  const hasProjectDefaults = Object.keys(preferences.projectModelDefaults).length > 0;
  const results = searchSettings(query, SUPPORTED_SETTINGS, desktop ? 'desktop' : 'browser').filter(item => (item.id !== 'spellcheck-language' || preferences.composerSpellcheck) && (item.id !== 'project-model-defaults' || hasProjectDefaults));
  const powerState = desktop?.state.power;
  const powerLabel = powerState?.state === 'holding' ? 'A task is keeping this PC awake.' : powerState?.state === 'unavailable' ? 'Power status is unavailable.' : 'Stops sleep while a task runs. The screen can still turn off.';
  const chooseSection = (id: string) => { if (id === 'accounts') setConnectionsOpened(true); if (id !== section) setAdvancedOpen(false); setQuery(''); setSection(id as SettingsSectionId); };
  const revealTarget = (item: SupportedSettingRow) => { chooseSection(item.section); if (item.advanced) setAdvancedOpen(true); if (item.id.startsWith('provider-')) setConnectionProvider(item.id.slice('provider-'.length)); setPendingTarget(item.id); };
  const row = (id: string, control: ReactNode, description?: ReactNode) => <section className="settings-row" data-setting-id={id} tabIndex={id.startsWith('harness-keybinding-') ? -1 : undefined}><div className="settings-row-copy"><h2>{rowTitle(id)}</h2>{description ? <p>{description}</p> : null}</div><div className="settings-row-control">{control}</div></section>;
  const preference = (id: string, description: ReactNode = preferenceRows[id]!.description, disabled = false) => {
    if (preferenceRows[id]!.desktopOnly && !desktop) return null;
    return row(id, <PreferenceControl item={{id, title: rowTitle(id)}} preferences={preferences} update={update} busy={busy} disabled={disabled}/>, description);
  };
  const advanced = (children: ReactNode) => <details className="settings-advanced" open={advancedOpen} onToggle={event => setAdvancedOpen(event.currentTarget.open)}><summary>Advanced</summary><div className="settings-box">{children}</div></details>;
  const previewSound = async () => { const Audio = window.AudioContext; if (!Audio) return; const context = new Audio(); try { const tone = context.createOscillator(), gain = context.createGain(); tone.type = 'sine'; tone.frequency.value = 660; gain.gain.setValueAtTime(0, context.currentTime); gain.gain.linearRampToValueAtTime(preferences.notificationVolume * .12, context.currentTime + .025); gain.gain.exponentialRampToValueAtTime(.0001, context.currentTime + .25); tone.connect(gain).connect(context.destination); tone.start(); tone.stop(context.currentTime + .28); tone.onended = () => { void context.close(); }; } catch { await context.close(); } };
  const hours = preferences.notificationQuietHours;
  const projectDefaultRecords = <div className="settings-records">{Object.entries(preferences.projectModelDefaults).map(([key, entry]) => { const projectId = (() => { try { const parsed: unknown = JSON.parse(key); return Array.isArray(parsed) && typeof parsed[parsed.length - 1] === 'string' ? parsed[parsed.length - 1] as string : key; } catch { return key; } })(); const name = data.projects.find(project => project.id === projectId)?.name; return <div key={key} className="settings-record-line"><strong title={name ? undefined : key}>{name ?? <span className="muted" title={key}>{key}</span>}</strong><span>{entry.modelId} · {entry.thinkingLevel ?? 'Model default'}</span><button type="button" className="quiet" aria-label={`Remove project default for ${name ?? projectId}`} disabled={busy} onClick={() => { const next = { ...preferences.projectModelDefaults }; delete next[key]; void persist({ preferences: { projectModelDefaults: next } }); }}><RotateCcw size={13} aria-hidden="true"/></button></div>; })}</div>;
  const grantRecords = <div className="settings-records"><GrantResources resources={data.resources} busy={busy} setBusy={setBusy} setError={setError} refresh={guardedRefresh}/></div>;
  const archiveRecords = <div className="settings-records">{data.counts.archivedThreads !== data.archivedThreads.length && <p className="settings-empty">Showing {data.archivedThreads.length} of {data.counts.archivedThreads} archived threads.</p>}{data.archivedThreads?.length ? data.archivedThreads.map(thread => <section className="settings-row" key={thread.id}><div className="settings-row-copy"><h3>{thread.title}</h3>{thread.projectName && <p>{thread.projectName}</p>}</div><button type="button" className="secondary" disabled={busy} onClick={() => { setBusy(true); void settingsOperation(() => command('thread.restore', {}, thread.id).then(guardedRefresh)).catch(cause => setError(String(cause))).finally(() => setBusy(false)); }}>Restore</button></section>) : <div className="settings-empty-card"><p>{data.counts.archivedThreads ? 'No archived threads are available here.' : 'No archived threads.'}</p></div>}</div>;
  return <div ref={settingsLayout} className="settings-layout" onKeyDownCapture={event => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (cancelShortcutCapture(event.target)) { event.preventDefault(); event.stopPropagation(); }
  }} onKeyDown={event => { if (searching && !event.nativeEvent.isComposing && matchesShortcut(event, chordFor('settings-clear-search'))) { event.preventDefault(); event.stopPropagation(); setQuery(''); } }}>
    <aside className="settings-navigation"><label className="settings-search"><Search size={14}/><input type="search" aria-label="Search all settings" placeholder="Search" value={query} onChange={event => setQuery(event.target.value)}/></label>
      <div className="settings-section-select"><Select aria-label="Settings section" value={section} options={SETTINGS_SECTIONS.map(([value, label]) => ({value, label}))} onValueChange={chooseSection}/></div>
      <nav ref={navigation} role="tablist" aria-orientation="vertical" aria-label="Settings sections" onKeyDown={event => { if (event.nativeEvent.isComposing) return; const intent = matchesShortcut(event, chordFor('settings-next-section')) ? 'next' : matchesShortcut(event, chordFor('settings-previous-section')) ? 'previous' : matchesShortcut(event, chordFor('settings-first-section')) ? 'first' : matchesShortcut(event, chordFor('settings-last-section')) ? 'last' : null; if (!intent) return; const buttons = [...event.currentTarget.querySelectorAll('button')], index = buttons.indexOf(document.activeElement as HTMLButtonElement); event.preventDefault(); const target = buttons[intent === 'first' ? 0 : intent === 'last' ? buttons.length - 1 : (index + (intent === 'next' ? 1 : -1) + buttons.length) % buttons.length]; if (!target) return; target.click(); target.focus(); }}>
        {SETTINGS_SECTIONS.map(([id, label]) => {const selectedTab = !searching && section === id, tabStop = searching ? id === 'general' : selectedTab;return <button type="button" role="tab" id={'settings-tab-' + id} aria-controls="settings-panel" aria-selected={selectedTab} tabIndex={tabStop ? 0 : -1} key={id} className={selectedTab ? 'selected' : ''} onClick={() => chooseSection(id)} aria-current={selectedTab ? 'page' : undefined}><span>{label}</span></button>;})}
      </nav>
    </aside>
    <div ref={content} className="settings-content" aria-label="Settings content" role="tabpanel" id="settings-panel" aria-labelledby={'settings-tab-' + section}><div className="settings-page-heading"><h1 className="sr-only">{searching ? `Search results (${results.length})` : SETTINGS_SECTIONS.find(([id]) => id === section)![1]}</h1><span className="settings-save-state" data-state={busy ? 'saving' : saved ? 'saved' : 'idle'} role="status">{busy ? 'Saving…' : saved ? <><Check size={12}/>Saved</> : null}</span></div>
      {error && <p role="status" className="notice error-text">{error}</p>}
      {searching && <>
        <div className="settings-results">
          {results.map(item => <button type="button" key={item.id} className="settings-result" onClick={() => revealTarget(item)}><strong>{item.title}</strong><span className="settings-result-section">{item.sectionLabel}{item.advanced && ' · Advanced'}</span></button>)}
        </div>
        {results.length === 0 && <p className="settings-empty">No matching settings.</p>}
      </>}
      <div style={{display: searching ? 'none' : 'contents'}}>
      {section === 'general' && <>
        {newTaskModelError && <p role="status" className="error-text">{newTaskModelError}</p>}
        <div className="settings-box">
        {row('default-model', <div className="settings-inline-controls"><Select aria-label="Default model" disabled={busy || newTaskModels.length === 0} value={defaultModelKey(data.settings) ?? ''} options={[{ value: '', label: 'Select model', disabled: true }, ...newTaskModels.map(model => ({ value: model.id, label: model.accountId ? `${model.name} · ${data.accounts?.find(account => account.id === model.accountId)?.label ?? 'Other account'}` : model.name }))]} onValueChange={key => { setBusy(true); void settingsOperation(() => saveDefaultModel(key, data.settings).then(guardedRefresh)).catch(cause => setError(String(cause))).finally(() => setBusy(false)); }}/><button type="button" className="secondary" aria-label="Refresh models" disabled={busy} onClick={() => void refreshModels(true)}>Refresh</button></div>, 'For new threads.')}
        {preference('send-shortcut')}
        {preference('composer-spellcheck')}
        {preference('thread-notifications')}
        </div>
        {advanced(<>
          {desktop && <StartupSettings/>}
          {desktop && preference('keep-awake-tasks', <span className={`settings-power-status settings-power-${powerState?.state ?? 'off'}`} role="status" aria-live="polite"><span className="settings-power-dot" aria-hidden="true"/>{powerLabel}</span>)}
          {preference('time-format')}
          {preference('archive-confirmation')}
          {preference('in-app-notifications')}
          {desktop && row('notification-volume', <div className="settings-inline-controls"><output htmlFor="notification-volume">{`${Math.round(preferences.notificationVolume * 100)}%`}</output><label className="settings-range"><input id="notification-volume" type="range" aria-label="Sound volume" min="0" max="1" step=".05" disabled={busy} value={preferences.notificationVolume} onChange={event => void update({ notificationVolume: Number(event.target.value) })}/></label><button type="button" className="quiet" aria-label="Test sound" disabled={busy} onClick={() => void previewSound()}>Test</button></div>)}
          {preference('notification-preview')}
          {desktop && row('notification-quiet-hours', <button type="button" role="switch" className="settings-switch" aria-label="Quiet hours" aria-checked={hours.enabled} aria-disabled={busy || undefined} onClick={() => { if (!busy) void update({ notificationQuietHours: { ...hours, enabled: !hours.enabled } }); }}><span/></button>, 'No popups or sound during these hours.')}
          {desktop && hours.enabled && <div className="settings-row quiet-hours-times"><label>From<input type="time" aria-label="Quiet hours start" disabled={busy} value={hours.start} onChange={event => { if (event.target.value) void update({ notificationQuietHours: { ...hours, start: event.target.value } }); }}/></label><label>Until<input type="time" aria-label="Quiet hours end" disabled={busy} value={hours.end} onChange={event => { if (event.target.value) void update({ notificationQuietHours: { ...hours, end: event.target.value } }); }}/></label></div>}
          <div className="settings-row-reveal" data-open={preferences.composerSpellcheck} inert={!preferences.composerSpellcheck}>{row('spellcheck-language', <SpellcheckLanguageControl title={rowTitle('spellcheck-language')} preferences={preferences} update={update} busy={busy} desktop={desktop}/>)}</div>
          <SettingsFold title="Keyboard shortcuts">
          {EDITABLE_BINDINGS.map(({ preference: action, label }) => <Fragment key={action}>{row(`harness-keybinding-${action}`, <ShortcutInput action={action} label={label} value={keybindingsForPlatform[action]} bindings={keybindingsForPlatform} busy={busy} save={(key, value) => void persist({ preferences: { keybindings: { [key]: value } } })}/>)}</Fragment>)}
          <div data-setting-id="harness-keyboard-reference"><KeyboardReference keybindings={keybindingsForPlatform} exclude={EDITABLE_BINDINGS.map(binding => binding.preference)}/></div>
          </SettingsFold>
        </>)}
      </>}
      {section === 'appearance' && <AppearanceSettings preferences={preferences} theme={data.settings.theme} busy={busy} save={(patch, theme) => persist({ preferences: patch, ...(theme ? { theme } : {}) })} advanced={advanced}/>}
      {section === 'agent' && <>
        <PersonalInstructionsCard enabled={preferences.personalInstructionsEnabled} update={patch => void update(patch)} desktop={desktop?.bridge}/>
        <div className="settings-box">{row('project-overview', <div className="settings-inline-controls">{!data.resources.length && <span className="settings-state">None yet</span>}<button type="button" className="secondary" onClick={addResource}>Add</button></div>)}{data.resources.length > 0 && grantRecords}</div>
        <div data-setting-id="harness-skills"><SkillLibrary snapshot={data} refresh={guardedRefresh} busy={busy}/></div>
        <div data-setting-id="mcp-servers"><McpServerSettings/></div>
        <div data-setting-id="harness-integrations"><IntegrationSettings/></div>
        {advanced(<>
          <SettingsFold id="agent-file-protection" title="Protected files"><AgentFileProtection projects={data.projects.map(project => ({id: `project:${project.id}`, label: project.name}))} busy={busy}/></SettingsFold>
          <SettingsFold id="harness-runtime" title="Environment variables">{environmentSettings ?? <p className="settings-card-intro">Unavailable here.</p>}</SettingsFold>
          <HookSettings/>
          {preference('skill-learning-enabled', data.learning?.supported === false ? 'Unavailable.' : undefined, data.learning?.supported === false)}
          {hasProjectDefaults && <div className="settings-row-group">{row('project-model-defaults', null)}{projectDefaultRecords}</div>}
        </>)}
      </>}
      {section === 'about' && <>
        <div className="settings-box" data-setting-id="app-version"><section className="settings-row"><div className="settings-row-copy"><h2>Version</h2></div><span className="settings-state">{version} · {desktop ? 'Windows app' : 'Browser'}</span></section><UpdateControl/></div>
        <div className="settings-box">{row('archive', <span className="settings-state">{data.counts.archivedThreads > 0 ? `${data.counts.archivedThreads} archived` : 'None'}</span>)}{data.counts.archivedThreads > 0 && archiveRecords}
        {row('open-source-notices', null, 'Gen V1 includes open-source software. The licenses are in THIRD_PARTY_NOTICES.md in the app folder.')}</div>
        {advanced(<section className="settings-row" data-setting-id="settings-transfer"><SettingsTransfer theme={data.settings.theme} preferences={preferences} persist={persist}/></section>)}
      </>}
      </div>
      {connectionsOpened && <div data-setting-id="harness-accounts" hidden={searching||section!=='accounts'}><Connections snapshot={data} refresh={guardedRefresh} loadModels={refreshModels} onAuthChanged={notifyAccountAuthChanged} expanded={connectionProvider} onExpandedChange={setConnectionProvider}/></div>}
      {!searching && section === 'accounts' && advanced(<div data-setting-id="network-proxy"><NetworkProxySettings/></div>)}
    </div>
  </div>;
}
