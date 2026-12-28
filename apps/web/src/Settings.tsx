import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ModelInfo, Snapshot } from '../../../packages/contracts';
import type { AccountAuthTarget } from '../../../packages/contracts/authentication';
import { getPreferences, type UiPreferences } from '../../../packages/contracts/preferences';
import { errorMessage } from '../../../packages/ui-shell/format-utils';
import { mergeAccountModels, notifyAccountAuthChanged, onAccountCatalogChanged } from './account-api';
import { AgentFileProtection } from './AgentFileProtection';
import { AppearanceSettings } from './AppearanceSettings';
import { command, getModels } from './api';
import { Connections } from './Connections';
import { useDesktop } from './desktop-context';
import { registerEditorHandoff } from './editor-handoff';
import { chordFor, resolveKeybindingsForPlatform } from './keyboard-bindings';
import { NetworkProxySettings } from './NetworkProxySettings';
import { SettingsSection } from './settings-controls';
import { settingsDataFromSnapshot, type SettingsData } from './settings-data';
import {
  SETTINGS_ROWS,
  SETTINGS_SECTIONS,
  resolveSettingsSection,
  settingAvailability,
  type SettingsSectionId,
} from './settings-inventory';
import { SECTION_ICONS, SECTION_LABELS, SettingsNav } from './SettingsNav';
import { persistSettingsChange, SettingsRefreshError, settleSettingsOperations } from './settings-operations';
import { ChatPage, GeneralPage, ShortcutsPage } from './settings-pages/GeneralPages';
import { AboutPage, InstructionsPage, ProjectsPage, ToolsPage } from './settings-pages/WorkspacePages';
import { buildSupportedSettings, searchSettings, type SupportedSettingRow } from './settings-registry';
import { matchesShortcut } from './shell-layout';
import './settings.css';

export { SETTINGS_ROWS, SETTINGS_SECTIONS, settingAvailability };

const SUPPORTED_SETTINGS = buildSupportedSettings(SETTINGS_ROWS, SETTINGS_SECTIONS);
const SETTINGS_FOCUSABLE = 'button, input, textarea, select, a[href], summary, [tabindex]';
const isVisibleEnabledControl = (element: HTMLElement) =>
  !element.matches(':disabled') &&
  element.getAttribute('aria-disabled') !== 'true' &&
  element.tabIndex >= 0 &&
  element.getClientRects().length > 0 &&
  !element.closest('[inert], [hidden]') &&
  getComputedStyle(element).visibility !== 'hidden';

export interface SettingsActions {
  environmentSettings?: ReactNode;
  modelError: string;
  refresh: () => Promise<void>;
  loadModels: (refresh?: boolean, target?: AccountAuthTarget) => Promise<void>;
  close: () => void;
  addResource: () => void;
  initialSection?: string;
  keybindings?: UiPreferences['keybindings'];
  onSectionChange?: (label: string) => void;
}

export function Settings({ snapshot, ...actions }: SettingsActions & { snapshot: Snapshot }) {
  return <SettingsView {...actions} data={settingsDataFromSnapshot(snapshot)} />;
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
  onSectionChange,
}: SettingsActions & { data: SettingsData }) {
  const desktop = useDesktop();
  useLayoutEffect(() => registerEditorHandoff('settings-writes', settleSettingsOperations), []);

  const navigation = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const settingsLayout = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  const initialTarget = resolveSettingsSection(initialSection);
  const [section, setSection] = useState<SettingsSectionId>(initialTarget);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [pendingTarget, setPendingTarget] = useState<string | null>(null);
  const [connectionProvider, setConnectionProvider] = useState<string | null>(null);
  // Pages with typed text stay mounted once opened, so another page never drops a draft.
  const [opened, setOpened] = useState<ReadonlySet<SettingsSectionId>>(() => new Set([initialTarget]));

  const fromSave = useRef(false);
  const guardedRefresh = useCallback(async () => {
    if (!fromSave.current) setSaved(false);
    return refresh();
  }, [refresh]);

  useEffect(() => { setSaved(false); setError(''); }, [section, query]);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 4000);
    return () => clearTimeout(timer);
  }, [saved]);

  const searching = query.trim().length > 0;
  const activeLabel = searching ? 'Search' : SECTION_LABELS[section];
  useEffect(() => { onSectionChange?.(activeLabel); }, [activeLabel, onSectionChange]);

  // Press `/` anywhere in Settings (outside text fields) to jump to search.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !matchesShortcut(event, chordFor('settings-focus-search'))) return;
      const target = event.target;
      if (target instanceof HTMLElement && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) return;
      if (!settingsLayout.current?.closest('dialog[open]')) return;
      event.preventDefault();
      searchInput.current?.focus();
      searchInput.current?.select();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const [newTaskModels, setNewTaskModels] = useState<ModelInfo[]>([]);
  const [newTaskModelError, setNewTaskModelError] = useState(modelError);
  const catalogRequest = useRef(0);
  const catalogRead = useRef<AbortController | null>(null);
  const selectedAccountsKey = JSON.stringify(
    Object.entries(data.settings.selectedAccounts ?? {}).sort(([left], [right]) => left.localeCompare(right)),
  );
  const catalogSelection = useRef(selectedAccountsKey);
  catalogSelection.current = selectedAccountsKey;

  const loadNewTaskModels = useCallback(async (force = false, target?: AccountAuthTarget) => {
    const request = ++catalogRequest.current;
    const selection = catalogSelection.current;
    catalogRead.current?.abort();
    const controller = new AbortController();
    catalogRead.current = controller;
    try {
      const result = await getModels(force, controller.signal, target);
      if (request === catalogRequest.current && selection === catalogSelection.current) {
        setNewTaskModels(current => mergeAccountModels(current, result.models, target));
        setNewTaskModelError(result.error ?? '');
      }
    } catch (cause) {
      if (!controller.signal.aborted && request === catalogRequest.current && selection === catalogSelection.current) {
        setNewTaskModels(current => mergeAccountModels(current, [], target));
        setNewTaskModelError(errorMessage(cause, 'Models could not be loaded.'));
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

  useEffect(
    () => onAccountCatalogChanged(async (target, reason) => { if (reason !== 'reconciled') await loadNewTaskModels(true, target); }),
    [loadNewTaskModels],
  );

  const refreshModels = async (force = false, target?: AccountAuthTarget) => {
    await Promise.all([loadModels(force, target), loadNewTaskModels(force, target)]);
  };

  const preferences = getPreferences(data.settings);
  const keybindingsForPlatform = keybindings ?? resolveKeybindingsForPlatform(preferences.keybindings, Boolean(desktop));

  useLayoutEffect(() => {
    navigation.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
    content.current?.scrollTo(0, 0);
  }, [section]);

  useLayoutEffect(() => {
    if (!pendingTarget) return;
    const viewport = content.current;
    if (!viewport) { setPendingTarget(null); return; }
    const frame = requestAnimationFrame(() => {
      const node = viewport.querySelector<HTMLElement>(`[data-setting-id="${CSS.escape(pendingTarget)}"]`);
      if (!node) { viewport.tabIndex = -1; viewport.focus(); setPendingTarget(null); return; }
      for (let fold = node.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null) fold.open = true;
      let focusTarget = [node, ...node.querySelectorAll<HTMLElement>(SETTINGS_FOCUSABLE)].find(
        element => element.matches(SETTINGS_FOCUSABLE) && isVisibleEnabledControl(element),
      );
      if (!focusTarget) { node.tabIndex = -1; focusTarget = node; }
      const targetRect = focusTarget.getBoundingClientRect();
      const bounds = viewport.getBoundingClientRect();
      const scale = bounds.height / viewport.offsetHeight || 1;
      const height = targetRect.height / scale;
      const centered = Math.max(0, (viewport.clientHeight - height) / 2);
      viewport.scrollTop += (targetRect.top - bounds.top) / scale - (height > viewport.clientHeight ? 12 : centered);
      focusTarget.focus({ preventScroll: true });
      setPendingTarget(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingTarget, section, query]);

  const save = useCallback(async (write: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true); setSaved(false); setError('');
    try {
      fromSave.current = true;
      await persistSettingsChange(write, guardedRefresh);
      setSaved(true);
      return true;
    } catch (cause) {
      if (cause instanceof SettingsRefreshError) {
        setSaved(true);
        setError('Saved, but the view could not refresh. Reopen Settings to resync.');
        return true;
      }
      setError(errorMessage(cause, 'Settings could not be saved. Retry your change.'));
      return false;
    } finally {
      fromSave.current = false;
      setBusy(false);
    }
  }, [busy, guardedRefresh]);
  const persist = useCallback((payload: Record<string, unknown>) => save(() => command('settings.update', payload)), [save]);

  const cancelShortcutCapture = useCallback((target: EventTarget | null) => {
    if (!(target instanceof HTMLInputElement) || !target.readOnly) return false;
    const row = target.closest<HTMLElement>('[data-setting-id^="harness-keybinding-"]');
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

  const update = async (value: Partial<UiPreferences>) => { await persist({ preferences: value }); };

  const hasProjectDefaults = Object.keys(preferences.projectModelDefaults).length > 0;
  const hasLegacyCodexAccount = (data.accounts ?? []).some(account => account.providerId === 'openai-codex' && account.enabled);
  const results = searchSettings(query, SUPPORTED_SETTINGS, desktop ? 'desktop' : 'browser').filter(item =>
    (item.id !== 'spellcheck-language' || preferences.composerSpellcheck) &&
    (item.id !== 'project-model-defaults' || hasProjectDefaults) &&
    (item.id !== 'provider-openai-codex' || hasLegacyCodexAccount),
  );

  const chooseSection = (id: string) => {
    const resolved = resolveSettingsSection(id);
    setOpened(current => current.has(resolved) ? current : new Set([...current, resolved]));
    setQuery('');
    setSection(resolved);
  };

  const revealTarget = (item: SupportedSettingRow) => {
    chooseSection(item.section);
    if (item.id.startsWith('provider-')) setConnectionProvider(item.id.slice('provider-'.length));
    setPendingTarget(item.id);
  };

  const kept = (id: SettingsSectionId, page: ReactNode) => opened.has(id)
    ? <div style={{ display: !searching && section === id ? 'contents' : 'none' }}>{page}</div>
    : null;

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
      <SettingsNav
        navigationRef={navigation}
        searchInputRef={searchInput}
        section={section}
        query={query}
        searching={searching}
        onQueryChange={setQuery}
        onChooseSection={chooseSection}
      />

      <div ref={content} className="settings-content" aria-label="Settings content" role="tabpanel" id="settings-panel" aria-labelledby={`settings-tab-${section}`}>
        <div className="settings-page-heading">
          <h1 className="sr-only">{searching ? `Search results (${results.length})` : SECTION_LABELS[section]}</h1>
          <span className="settings-save-state" data-state={busy ? 'saving' : saved ? 'saved' : 'idle'} role="status">
            {busy ? 'Saving…' : saved ? 'Saved' : null}
          </span>
        </div>

        <div className={`settings-page-inner${!searching && section === 'providers' ? ' settings-page-wide' : ''}`}>
          {error ? <p role="status" className="notice error-text">{error}</p> : null}

          {searching ? (
            <>
              <div className="settings-results">
                {results.map(item => {
                  const Icon = SECTION_ICONS[item.section];
                  return (
                    <button type="button" key={item.id} className="settings-result" onClick={() => revealTarget(item)}>
                      <Icon size={14} aria-hidden="true" />
                      <span className="settings-result-copy">
                        <strong>{item.title}</strong>
                        <span className="settings-result-section">{item.sectionLabel}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {results.length === 0 ? <p className="settings-empty">No matching settings.</p> : null}
            </>
          ) : null}

          <div style={{ display: searching ? 'none' : 'contents' }}>
            {section === 'general' ? <GeneralPage data={data} newTaskModels={newTaskModels} newTaskModelError={newTaskModelError} refreshModels={refreshModels} save={save} preferences={preferences} update={update} persist={persist} busy={busy} /> : null}
            {section === 'appearance' ? <AppearanceSettings preferences={preferences} theme={data.settings.theme} busy={busy} save={(patch, theme) => persist({ preferences: patch, ...(theme ? { theme } : {}) })} /> : null}
            {section === 'chat' ? <ChatPage data={data} preferences={preferences} update={update} persist={persist} busy={busy} /> : null}
            {section === 'keyboard-shortcuts' ? <ShortcutsPage keybindingsForPlatform={keybindingsForPlatform} persist={persist} busy={busy} /> : null}
            {section === 'projects' ? <ProjectsPage data={data} busy={busy} setBusy={setBusy} setError={setError} guardedRefresh={guardedRefresh} addResource={addResource} /> : null}
            {section === 'about' ? <AboutPage data={data} preferences={preferences} persist={persist} /> : null}
          </div>

          {kept('tools', <ToolsPage data={data} preferences={preferences} update={update} guardedRefresh={guardedRefresh} busy={busy} visible={section === 'tools'} />)}
          {kept('instructions', <InstructionsPage preferences={preferences} update={update} />)}
          {kept('protected-files', (
            <SettingsSection title="Protected files" description="Files the agent cannot read or edit directly.">
              <div className="settings-padded" data-setting-id="agent-file-protection">
                <AgentFileProtection projects={data.projects.map(project => ({ id: `project:${project.id}`, label: project.name }))} busy={busy} />
              </div>
            </SettingsSection>
          ))}
          {kept('environment', (
            <SettingsSection title="Environment variables" description="Shared variables and protected secrets for terminals and MCP servers.">
              <div className="settings-padded" data-setting-id="harness-runtime">
                {environmentSettings ?? <p className="settings-card-intro">Unavailable here.</p>}
              </div>
            </SettingsSection>
          ))}

          {opened.has('providers') ? (
            <div data-setting-id="harness-accounts" hidden={searching || section !== 'providers'}>
              <Connections snapshot={data} refresh={guardedRefresh} loadModels={refreshModels} onAuthChanged={notifyAccountAuthChanged} expanded={connectionProvider} onExpandedChange={setConnectionProvider} />
            </div>
          ) : null}

          {kept('providers', (
            <SettingsSection title="Network proxy">
              <div data-setting-id="network-proxy">
                <NetworkProxySettings />
              </div>
            </SettingsSection>
          ))}
        </div>
      </div>
    </div>
  );
}
