import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { AppWindow, Columns2, Menu, PanelLeftOpen, PanelRight, SquareArrowDownLeft, WifiOff, X } from 'lucide-react';
import type { CompactionOutcomeV1, Snapshot, Thread, ThreadGroup, WorkspaceEvent } from '../../../packages/contracts';
import { getPreferences } from '../../../packages/contracts/preferences';
import type { PanelBinding } from '../../../packages/contracts/workspace.ts';
import { ApiError, bootstrap, command, getSnapshot, searchThreadMessages, subscribe } from './api';
import { createPersonalAgentComposers, type ConversationComposerTarget } from './agents-workspace/composer';
import { ChatStatus } from './ChatStatus';
import type { ThreadNavigationRow } from '../../../packages/contracts/shell-read-models';
import { Dialog, messageOf, SettingsWindow } from './app-panels';
import { Composer, type PrepareThread, type ProjectSelection } from './Composer';
import { canConnectFolder } from './ConnectFolderNotice';
import { compactionOutcomeText } from './ContextInspector';
import { ResourcePicker } from './ConversationPanels';
import { DesktopBrowserDock } from './DesktopBrowser';
import { DockZones, dockZoneAt, type ChatDrag, type DockZone } from './DockZones';
import { useDesktop, useDesktopCloseGuard, useDesktopReady } from './desktop-context';
import { prepareEditorHandoff } from './editor-handoff';
import { EnvironmentSettings } from './EnvironmentSettings';
import { createExplorerOpenHandler } from './explorer-open-project';
import { useFileReferenceContext } from './FileReference';
import type { FileReference } from './file-references';
import type { FileRevealRequest } from './files/file-reveal';
import { journalCompareAndSwap, journalFlush, journalReadRecord, journalWrite, settleJournalHandoff } from './journal';
import { ariaKeyShortcuts, resolveKeybindingsForPlatform, shortcutKeys } from './keyboard-bindings';
import { LoadingState } from './LoadingState';
import { readString, storageKeys, writeString } from './local-store';
import { resolveMotionDuration } from './motion-policy';
import { workspacePanelBounds } from './panel-geometry';
import { modelChoiceKey } from './project-model-defaults';
import { saveDefaultModel } from './account-api';
import { threadModelKey } from './model-key';
import { ProjectPicker } from './ProjectPicker';
import { announcementRegionText, runEventAnnouncements } from './run-announcements';
import { reconcileRunProgress } from './run-progress';
import { focusSidebarSearch, MAX_BESIDE, useShellLayout } from './shell-layout';
import { ShellSidebar } from './ShellSidebar';
import { useSidebarCollapse } from './sidebar-collapse';
import { defaultSharedSnapshotRegistry, reduceCompactionFeeds, type CompactionFeed, type SharedSnapshotTransportDeps } from './snapshot-events';
import { animateTask, reducedMotion } from './task-motion';
import type { TerminalExcerptComposer } from './TerminalBody';
import { delegatedThread, hasPinnedAccount, threadParent } from './thread-helpers';
import { dedupeReplayedFrames } from './thread-messages';
import { matchingThreads, type HistoricalThreadMatches } from './thread-search';
import { changedFiles, sidebarDetails, threadGroups, threadProjects } from './sidebar-rows';
import { ThreadGroupDialog } from './ThreadGroupDialog';
import { displayThreadTitle } from './thread-title';
import { Transcript } from './Transcript';
import { useAppearance } from './useAppearance';
import { useConversationKeyboardShortcuts } from './useConversationKeyboardShortcuts';
import { useModelCatalog } from './useModelCatalog';
import { useModalRegion } from './focus';
import { ComposerSkeleton } from './ViewSkeletons';
import { useWorkspaceState } from './workspace-api';
import { WorkspaceProvider, type WorkspaceContextValue, type WorkspaceTab } from './workspace-context';
import { createWorkspaceNotifications } from './workspace-notifications';
import { WorkspaceNotificationContext, WorkspaceNotifications } from './WorkspaceNotifications';
import { ResizeHandle, WorkspacePanel } from './WorkspacePanel';
import { SurfaceBoundary } from './SurfaceBoundary';
import { ActionMenu } from '../../../packages/ui-shell/ActionMenu';
import { ChatView } from '../../../packages/ui-shell/ChatView';
import { NOT_ANSWERING } from '../../../packages/ui-shell/format-utils';
import { toast, Toaster } from '../../../packages/ui-shell/Toast';
import { TooltipLayer } from '../../../packages/ui-shell/Tooltip';
import './prompt-history.css';
import './shell.css';
import './connections.css';
import './workspace-integration.css';

const emptySnapshot: Snapshot = {
  seq: 0,
  threads: [],
  messages: [],
  artifacts: [],
  userStates: [],
  data: [],
  requests: [],
  operations: [],
  resources: [],
  usage: {},
  settings: { theme: 'dark', modelId: null },
  activeThreadId: null,
};

const compactionOutcomeKey = (outcome: CompactionOutcomeV1) => `compaction:${outcome.threadId}:${outcome.runId}`;

function DeferredUnmount({ open, render }: { open: boolean; render: (leaving: boolean, onExitEnd: () => void) => ReactNode }) {
  const [leaving, setLeaving] = useState(false);
  const prev = useRef(open);
  if (prev.current !== open) {
    prev.current = open;
    if (!open) {
      const animated = !reducedMotion() && document.querySelector('.app-shell')?.getAttribute('data-panel-animations') !== 'false';
      if (animated) setLeaving(true);
    } else if (leaving) {
      setLeaving(false);
    }
  }
  useEffect(() => {
    if (!leaving) return;
    const token = getComputedStyle(document.documentElement).getPropertyValue('--ui-motion-remove');
    const speed = Number(document.documentElement.style.getPropertyValue('--motion-speed'));
    const ms = resolveMotionDuration(140, token || undefined, speed) + 160;
    const timeout = window.setTimeout(() => setLeaving(false), Math.max(ms, 240));
    return () => window.clearTimeout(timeout);
  }, [leaving]);
  if (open) return render(false, () => setLeaving(false));
  return leaving ? render(true, () => setLeaving(false)) : null;
}

const sharedSnapshotDeps: SharedSnapshotTransportDeps = {
  bootstrap,
  fetchSnapshot: getSnapshot,
  subscribe,
  onWorkspaceEvent: event => {
    if (event.type.startsWith('workspace.') || event.type.startsWith('project.')) {
      window.dispatchEvent(new Event('harness:workspace-changed'));
    }
  },
};

/** One chat without the thread list: beside the main chat, or in a window of its own. */
export interface ChatOnly {
  threadId: string;
  beside?: { close: () => void; popOut: () => void; onUnsaved: (unsaved: boolean) => void; openFile: (file: FileReference) => void; drag: ChatDrag };
}

const BESIDE_FULL = 'Close a chat to open another beside it.';
const UNSAVED_CHAT = 'Save or discard the edits in this chat first.';

export function App({ chat }: { chat?: ChatOnly }) {
  const desktop = useDesktop();
  const hostPlatform = typeof navigator !== 'undefined' ? navigator.platform : '';
  const projectPathPlaceholder = hostPlatform.startsWith('Win')
    ? 'C:\\Projects\\My project'
    : hostPlatform.startsWith('Linux')
      ? '/home/you/projects/my-project'
      : '/Users/you/Projects/my-project';
  const starterInput = useRef<((value: string) => void) | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>(emptySnapshot);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const [loaded, setLoaded] = useState(false);
  const [online, setOnline] = useState(true);
  const parentNotifications = useContext(WorkspaceNotificationContext);
  const [notifications] = useState(() => parentNotifications ?? createWorkspaceNotifications());
  const notificationOwner = useId();
  const [compactionFeeds, setCompactionFeeds] = useState<Record<string, CompactionFeed>>({});
  const compactionFeedsRef = useRef<Record<string, CompactionFeed>>({});
  const updateCompactionFeeds = useCallback((update: (current: Record<string, CompactionFeed>) => Record<string, CompactionFeed>) => {
    const next = update(compactionFeedsRef.current);
    if (next === compactionFeedsRef.current) return;
    compactionFeedsRef.current = next;
    setCompactionFeeds(next);
  }, []);
  const openCompactionInspectors = useRef(new Map<string, number>());
  const reportCompactionInspectorOpen = useCallback((threadId: string, open: boolean) => {
    const count = (openCompactionInspectors.current.get(threadId) ?? 0) + (open ? 1 : -1);
    if (count > 0) openCompactionInspectors.current.set(threadId, count);
    else openCompactionInspectors.current.delete(threadId);
  }, []);
  const error = useSyncExternalStore(
    notifications.subscribe,
    () => notifications.getSnapshot().find(entry => !entry.leaving && entry.status !== 'success')?.message ?? '',
  );
  const reportError = useCallback((message: string) => { notifications.report(message); }, [notifications]);
  useEffect(() => () => { if (!parentNotifications) notifications.clear(); }, [notifications, parentNotifications]);

  const composers = useMemo(() => createPersonalAgentComposers(), []);
  useEffect(() => () => composers.dispose(), [composers]);

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (chat) return chat.threadId;
    try { return readString(storageKeys.selectedThread) || null; } catch { return null; }
  });
  const [draftProjectId, setDraftProjectId] = useState<string | undefined>(undefined);
  const [draftGroup, setDraftGroup] = useState<ThreadGroup | undefined>(undefined);
  const [groupDialog, setGroupDialog] = useState<{ thread: ThreadNavigationRow; rename?: ThreadGroup } | null>(null);
  const liveMessages = useRef(new Set<string>());
  const liveTurns = useRef(new Set<string>());
  const entryThread = useRef(selectedId);
  if (entryThread.current !== selectedId) {
    liveMessages.current.clear();
    liveTurns.current.clear();
    entryThread.current = selectedId;
  }

  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const sidebar = useRef<HTMLElement>(null);
  const sidebarScrim = useRef<HTMLButtonElement>(null);
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 700px)').matches);
  useEffect(() => {
    const query = matchMedia('(max-width: 700px)');
    const change = () => setMobile(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  useModalRegion(sidebar, mobile && sidebarOpen, () => setSidebarOpen(false), 'input', sidebarScrim);
  useLayoutEffect(() => { if (searchFocusRequest) focusSidebarSearch(searchRef.current); }, [searchFocusRequest]);

  const [focusedResource, setFocusedResource] = useState<string | undefined>(undefined);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState('general');
  const [layout, setLayout] = useShellLayout(!chat);
  const preferences = useMemo(() => getPreferences(snapshot.settings), [snapshot.settings]);
  const isDesktop = Boolean(desktop);
  const keybindingsForPlatform = useMemo(
    () => resolveKeybindingsForPlatform(preferences.keybindings, isDesktop),
    [preferences.keybindings, isDesktop],
  );
  const preferencesForPlatform = useMemo(
    () => ({ ...preferences, keybindings: keybindingsForPlatform }),
    [preferences, keybindingsForPlatform],
  );
  const prepareSidebarToggle = useSidebarCollapse(
    sidebar,
    layout.sidebarCollapsed,
    preferences.panelAnimations && preferences.motionDuration > 0,
    mobile,
  );
  useAppearance(preferences);

  const [panelOwner, setPanelOwner] = useState<HTMLDivElement | null>(null);
  const [panelOwnerWidth, setPanelOwnerWidth] = useState(0);
  useLayoutEffect(() => {
    if (!panelOwner) return;
    const measure = () => setPanelOwnerWidth(panelOwner.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panelOwner);
    return () => observer.disconnect();
  }, [panelOwner]);
  const panelBounds = workspacePanelBounds(panelOwnerWidth, layout.rightPanelWidth, 1 + (chat || mobile ? 0 : layout.beside.filter(id => id !== selectedId && snapshot.threads.some(item => item.id === id)).length));
  const panelWidth = panelBounds.width;
  const panelRegionRef = useRef<HTMLElement>(null);
  const panelOpenRef = useRef(layout.rightPanelOpen);
  panelOpenRef.current = layout.rightPanelOpen;
  const panelFocusOnOpen = useRef(false);
  const focusPanelToggle = useCallback(() => {
    const toggle = document.querySelector<HTMLElement>('.workspace-panel-toggle');
    (toggle ?? document.body).focus({ preventScroll: true });
  }, []);
  const rescuePanelFocus = useCallback(() => {
    const panel = document.querySelector<HTMLElement>('.workspace-right');
    if (panel?.contains(document.activeElement)) focusPanelToggle();
  }, [focusPanelToggle]);
  useEffect(() => {
    if (!panelFocusOnOpen.current || !layout.rightPanelOpen) return;
    panelFocusOnOpen.current = false;
    // The panel mounts in the same commit; focus after paint so the landmark is stable.
    const frame = requestAnimationFrame(() => panelRegionRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [layout.rightPanelOpen]);
  // Keep the panel mounted through its exit animation after rightPanelOpen flips false.
  const [panelLeaving, setPanelLeaving] = useState(false);
  const panelWasOpen = useRef(layout.rightPanelOpen);
  useEffect(() => {
    if (panelWasOpen.current && !layout.rightPanelOpen && preferences.panelAnimations && !reducedMotion()) setPanelLeaving(true);
    else if (panelLeaving && (!preferences.panelAnimations || reducedMotion())) setPanelLeaving(false);
    panelWasOpen.current = layout.rightPanelOpen;
  }, [layout.rightPanelOpen, preferences.panelAnimations, panelLeaving]);

  const [deleting, setDeleting] = useState<ThreadNavigationRow | null>(null), [deletePending, setDeletePending] = useState(false), [deleteError, setDeleteError] = useState('');
  const [resourcePicker, setResourcePicker] = useState<{ threadId: string | (() => Promise<string>); opener: HTMLElement | null; session: number } | null>(null);
  const resourcePickerSession = useRef(0);
  const openResourcePicker = (threadId: string | (() => Promise<string>), opener: HTMLElement | null = document.activeElement as HTMLElement | null) =>
    setResourcePicker({ threadId, opener, session: ++resourcePickerSession.current });
  const [composerBusy, setComposerBusy] = useState(false);
  const composerPending = useRef(false);
  const [threadCreating, setThreadCreating] = useState(false);
  const creationPending = useRef<Promise<string> | null>(null);

  const [dirtyWidgets, setDirtyWidgets] = useState<Record<string, string>>({});
  const widgetDiscards = useRef(new Map<string, () => Promise<void>>());
  const onDirtyWidget = useCallback((id: string, threadId: string, dirty: boolean, discard?: () => Promise<void>) => {
    if (dirty && discard) widgetDiscards.current.set(id, discard);
    else widgetDiscards.current.delete(id);
    setDirtyWidgets(previous => {
      if ((dirty && previous[id] === threadId) || (!dirty && !Object.hasOwn(previous, id))) return previous;
      const next = { ...previous };
      if (dirty) next[id] = threadId;
      else delete next[id];
      return next;
    });
  }, []);
  const [widgetDiscardError, setWidgetDiscardError] = useState('');
  const thread = snapshot.threads.find(item => item.id === selectedId);
  const threadRef = useRef(thread);
  threadRef.current = thread;
  const discardHiddenWidgets = async () => {
    setWidgetDiscardError('');
    let failed = 0;
    for (const artifactId of Object.keys(dirtyWidgets).filter(id => dirtyWidgets[id] !== thread?.id)) {
      const discard = widgetDiscards.current.get(artifactId);
      if (!discard) { failed++; continue; }
      try { await discard(); } catch { failed++; }
    }
    if (failed) {
      setWidgetDiscardError(`The edits for ${failed} widget${failed > 1 ? 's' : ''} could not be discarded. Reopen the conversation and try again.`);
    }
  };
  useEffect(() => {
    if (!Object.keys(dirtyWidgets).length) return;
    const retain = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', retain);
    return () => window.removeEventListener('beforeunload', retain);
  }, [dirtyWidgets]);

  const [renaming, setRenaming] = useState<string | null>(null), [renameError, setRenameError] = useState('');
  const renameInput = useRef<HTMLInputElement>(null);
  const renameSelected = useRef(false);
  const [title, setTitle] = useState('');
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);

  const chatOnly = Boolean(chat);
  const apply = useCallback((value: Snapshot) => {
    if (value.seq >= snapshotRef.current.seq) {
      reconcileRunProgress(value);
      const previous = snapshotRef.current;
      if (previous.seq > 0) {
        const knownMessages = new Set(previous.messages.map(message => message.id));
        for (const message of value.messages) {
          if (!knownMessages.has(message.id) && message.threadId === (entryThread.current ?? value.activeThreadId)) {
            liveMessages.current.add(message.id);
          }
        }
      }
      value = { ...value, messages: dedupeReplayedFrames(value.messages) };
      snapshotRef.current = value;
      setSnapshot(value);
      // First launch on this device: continue the thread the server has open.
      if (!chatOnly && previous.seq === 0 && readString(storageKeys.selectedThread) === null) setSelectedId(value.activeThreadId);
    }
  }, [chatOnly]);

  const snapshotSessionKey = `${typeof location !== 'undefined' ? location.origin : 'local'}|${desktop?.context.windowId ?? 'web'}`;
  const refresh = useCallback(async (value?: Snapshot): Promise<void> => {
    await defaultSharedSnapshotRegistry.get(snapshotSessionKey, sharedSnapshotDeps).refresh(value);
  }, [snapshotSessionKey]);

  const workspaceState = useWorkspaceState(loaded);
  const workspaceEnvelope = workspaceState.envelope;

  const workareaErrorsRef = useRef<HTMLDivElement>(null);
  const workspaceErrorTops = useRef(new WeakMap<Element, number>());

  const activeProjectId = (thread ? thread.projectId : draftProjectId) ?? undefined;
  const draftProjectName = !thread && draftProjectId
    ? workspaceEnvelope?.projects.find(item => item.id === draftProjectId)?.name
      ?? snapshot.threads.find(item => item.projectId === draftProjectId)?.projectName
      ?? undefined
    : undefined;

  const modelBinding = hasPinnedAccount(thread, snapshot) ? thread?.accountId ?? null : undefined;
  const selectedAccountsKey = JSON.stringify(
    Object.entries(snapshot.settings.selectedAccounts ?? {}).sort(([left], [right]) => left.localeCompare(right)),
  );
  const modelOwner = `${thread?.id ?? 'new'}:${thread?.modelId ?? 'unset'}:${modelBinding === undefined ? 'unbound' : modelBinding ?? 'legacy'}`;
  const enabledAccounts = (snapshot.accounts ?? []).filter(account => account.enabled).map(account => account.id).join();
  const modelContext = `${modelOwner}:${enabledAccounts}${modelBinding === undefined ? `:${selectedAccountsKey}:${activeProjectId ?? ''}` : ''}`;
  // The project default can only resolve once the workspace envelope has the
  // project; reloading on this flip keeps a just-loaded composer on it.
  const projectModelReady = activeProjectId
    ? Boolean(workspaceEnvelope?.projects.some(item => item.id === activeProjectId))
    : true;
  // Re-resolve when saved project defaults change so an open, unsent composer
  // follows the latest default (unless an explicit pick).
  const projectDefaultsStamp = activeProjectId
    ? JSON.stringify(getPreferences(snapshot.settings).projectModelDefaults)
    : '';
  const { models, modelsKnown, modelError, modelId, setModelId, modelResolution, loadModels, retryModels, markExplicitModelChoice } = useModelCatalog({
    loaded,
    modelThread: thread,
    projectId: activeProjectId,
    modelOwner,
    modelContext,
    projectModelReady,
    projectDefaultsStamp,
    workspaceEnvelope,
    snapshotRef,
    settingsOpen,
    recoverSignIn: desktop?.recoverSignIn,
  });
  const connectionLost = useRef(false);
  useEffect(() => {
    if (!online) { connectionLost.current = true; return; }
    if (!connectionLost.current) return;
    connectionLost.current = false;
    retryModels();
    for (const entry of notifications.getSnapshot()) if (entry.message === NOT_ANSWERING) notifications.remove(entry.id);
  }, [online, retryModels, notifications]);

  const trackCompactionOutcome = useCallback((event: WorkspaceEvent) => {
    if (!event.threadId || (event.type !== 'runtime.compaction.start' && event.type !== 'runtime.compaction.end')) return;
    const owner = snapshotRef.current.threads.find(value => value.id === event.threadId);
    const reduction = reduceCompactionFeeds(compactionFeedsRef.current, event, owner);
    if (reduction.feeds !== compactionFeedsRef.current) updateCompactionFeeds(() => reduction.feeds);
    if (!reduction.outcome) return;
    const outcome = reduction.outcome;
    toast(compactionOutcomeText(outcome), {
      tone: outcome.status === 'failed' && outcome.reason !== 'not_needed' ? 'error' : 'info',
      key: compactionOutcomeKey(outcome),
      durationMs: 5000,
      silent: openCompactionInspectors.current.has(outcome.threadId),
    });
  }, [updateCompactionFeeds]);

  useEffect(() => {
    let active = true;
    const startupKey = 'workspace-startup:' + notificationOwner;
    const syncKey = 'workspace-sync:' + notificationOwner;
    const transport = defaultSharedSnapshotRegistry.get(snapshotSessionKey, sharedSnapshotDeps);
    const detach = transport.attach({
      onSnapshot: value => { if (active) apply(value); },
      onLoaded: () => { if (active) setLoaded(true); },
      onEvent: event => { if (active) trackCompactionOutcome(event); },
      onOnline: value => { if (active) setOnline(value); },
      onError: (stage, cause, retry) => {
        // The main chat already reports a lost connection for the whole window.
        if (!active || parentNotifications) return;
        notifications.report(
          messageOf(cause),
          stage === 'startup'
            ? { key: startupKey, title: 'Couldn’t open workspace', retry }
            : { key: syncKey, title: 'Couldn’t update workspace', retry },
        );
      },
    });
    return () => {
      active = false;
      detach();
      for (const entry of notifications.getSnapshot()) {
        if (entry.key === startupKey || entry.key === syncKey) notifications.remove(entry.id);
      }
    };
  }, [snapshotSessionKey, apply, notifications, notificationOwner, parentNotifications, trackCompactionOutcome]);

  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)');
    const change = () => setSystemDark(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  const theme = snapshot.settings.theme === 'system' ? (systemDark ? 'dark' : 'light') : snapshot.settings.theme;
  useLayoutEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useDesktopReady(loaded);

  useLayoutEffect(() => {
    const root = workareaErrorsRef.current;
    if (!root) return;
    const animated = !reducedMotion() && root.closest('.app-shell')?.getAttribute('data-panel-animations') !== 'false';
    for (const el of root.querySelectorAll('.workspace-error')) {
      const top = el.getBoundingClientRect().top;
      const before = workspaceErrorTops.current.get(el);
      if (animated && before !== undefined && before !== top && !el.hasAttribute('data-leaving')) {
        animateTask(el, [{ transform: `translateY(${before - top}px)` }, { transform: 'translateY(0px)' }], 160, {
          duration: '--ui-motion-status',
          easing: '--ui-ease-move',
        });
      }
      workspaceErrorTops.current.set(el, top);
    }
  }, [widgetDiscardError, dirtyWidgets, thread?.id]);

  useEffect(() => {
    if (!desktop) return;
    void desktop.bridge.setSpellcheck?.({ enabled: preferences.composerSpellcheck, language: preferences.spellcheckLanguage }).catch(() => {});
  }, [desktop, preferences.composerSpellcheck, preferences.spellcheckLanguage]);

  const saveDrafts = async () => {
    if (thread) await settleJournalHandoff([`draft:${thread.id}`, `agents-pending:${thread.id}`]);
    await journalFlush();
  };
  const prepareWorkspace = async () => {
    await saveDrafts();
    await prepareEditorHandoff();
  };
  useDesktopCloseGuard('composer-journal:shell', () => saveDrafts());

  const [announcement, setAnnouncement] = useState('');
  const [alert, setAlert] = useState('');
  const previousRunEvent = useRef<{ threadId: string | null; status: string | null; pending: string[] } | null>(null);
  useEffect(() => {
    const requests = snapshot.requests.filter(item => item.threadId === thread?.id && (item.status === 'pending' || (item.status === 'accepted' && Boolean(item.presentation))));
    const pending = [
      ...requests.map(item => item.title),
      ...snapshot.operations.filter(item => item.threadId === thread?.id && item.status === 'prepared' && !item.approved).map(item => item.description || item.kind),
    ];
    const currentThreadId = thread?.id ?? null;
    const previous = previousRunEvent.current;
    previousRunEvent.current = { threadId: currentThreadId, status: thread?.status ?? null, pending };
    if (!previous || previous.threadId !== currentThreadId) return;
    const events = runEventAnnouncements({
      previousStatus: previous.status,
      status: thread?.status ?? null,
      error: thread?.error,
      previousPendingApprovals: previous.pending,
      pendingApprovals: pending,
    });
    setAlert(value => announcementRegionText(value, events.filter(event => event.assertive).map(event => event.text)));
    setAnnouncement(value => announcementRegionText(value, events.filter(event => !event.assertive).map(event => event.text)));
  }, [thread?.id, thread?.status, thread?.error, snapshot.requests, snapshot.operations]);

  const runComposerAction = async (action: () => Promise<void>) => {
    if (composerPending.current || creationPending.current) return;
    composerPending.current = true;
    setComposerBusy(true);
    try { await action(); } finally { composerPending.current = false; setComposerBusy(false); }
  };

  // A thread is open in one place at a time, so its draft has one owner.
  const besideIds = chat || mobile ? [] : layout.beside.filter(id => id !== thread?.id && snapshot.threads.some(item => item.id === id));
  // The side panel belongs to the chat used last.
  const [usedChat, setUsedChat] = useState<string | null>(null);
  const panelThread = besideIds.includes(usedChat ?? '') ? snapshot.threads.find(item => item.id === usedChat) : thread;
  const besideUnsaved = useRef(new Set<string>());
  const besideReporters = useRef(new Map<string, (unsaved: boolean) => void>());
  const besideReporter = (id: string) => {
    let report = besideReporters.current.get(id);
    if (!report) besideReporters.current.set(id, report = value => { if (value) besideUnsaved.current.add(id); else besideUnsaved.current.delete(id); });
    return report;
  };
  const [besideMenu, setBesideMenu] = useState(false);
  const chatWindows = useRef(new Map<string, Window>());
  const setBeside = (change: (ids: string[]) => string[]) => setLayout(value => ({ ...value, beside: change(value.beside) }));
  const focusOpenChat = (id: string): boolean => {
    if (besideIds.includes(id)) {
      document.querySelector<HTMLElement>(`[data-composer-thread="${CSS.escape(id)}"] textarea[aria-label="Message"]`)?.focus();
      return true;
    }
    const native = desktop?.state.windows.find(item => item.surface.kind === 'thread' && item.surface.threadId === id);
    if (native) { void desktop!.bridge.focus(native.id).catch(cause => reportError(messageOf(cause))); return true; }
    const opened = chatWindows.current.get(id);
    if (!opened || opened.closed) return false;
    opened.focus();
    return true;
  };
  // Moving a chat waits for windows to open and close; what is open by then is read from here.
  const openNow = useRef({ main: thread?.id, beside: besideIds, dirtyWidgets, canBeside: !chat && !mobile });
  openNow.current = { main: thread?.id, beside: besideIds, dirtyWidgets, canBeside: !chat && !mobile };
  const holdsEdits = (id: string) => besideUnsaved.current.has(id) || Object.values(openNow.current.dirtyWidgets).includes(id);
  const addBeside = (id: string, replace = false) => {
    const { beside } = openNow.current, next = [...beside, id].slice(-MAX_BESIDE);
    if (!replace && beside.length >= MAX_BESIDE) { toast(BESIDE_FULL); return; }
    if (holdsEdits(id) || beside.some(item => !next.includes(item) && holdsEdits(item))) { toast(UNSAVED_CHAT); return; }
    setSidebarOpen(false);
    setLayout(value => ({ ...value, rightPanelOpen: false, beside: next }));
  };
  const openBeside = (id: string, replace = false) => { if (!focusOpenChat(id)) addBeside(id, replace); };
  /** An unused side chat is opened again instead of piling up. */
  const askSide = async (parentId: string) => {
    const { threads, messages } = snapshotRef.current, unused = threads.find(item => item.sideParentId === parentId && !messages.some(message => message.threadId === item.id));
    const id = unused?.id ?? ((await command('thread.create', { sideParentId: parentId })).result as { id: string }).id;
    await refresh();
    if (mobile) select(id); else openBeside(id, true);
  };
  const popOut = async (id: string, atCursor = false) => {
    if (focusOpenChat(id) && !openNow.current.beside.includes(id)) return;
    if (holdsEdits(id)) { toast(UNSAVED_CHAT); return; }
    await prepareWorkspace();
    // This window lets go of the chat first, so its draft never has two owners.
    const { main, beside } = openNow.current, next = beside[0] ?? null;
    if (id === main) selectNow(next);
    setBeside(ids => ids.filter(item => item !== id && (id !== main || item !== next)));
    try {
      if (desktop) { await desktop.bridge.openThread(id, atCursor); return; }
      const opened = window.open(`/?thread=${encodeURIComponent(id)}`, `gen-chat-${id}`, 'popup,width=900,height=840');
      if (!opened) throw Error('The browser blocked the new window. Allow pop-ups for this site and try again.');
      chatWindows.current.set(id, opened);
    } catch (cause) {
      if (id === main && (openNow.current.main ?? null) === next) { selectNow(id); if (next) setBeside(ids => [next, ...ids]); }
      else if (beside.includes(id)) setBeside(ids => [...ids, id].slice(-MAX_BESIDE));
      throw cause;
    }
  };

  const selectNow = (id: string | null) => {
    if (chat) return;
    setSelectedId(id);
    setSidebarOpen(false);
    // An empty value remembers "new thread"; a missing one means nothing was chosen yet.
    writeString(storageKeys.selectedThread, id ?? '');
  };
  // A chat on the move: its row or title over this window, or its own window over the strip at the top.
  const [dock, setDock] = useState<{ zone: DockZone | null } | null>(null);
  const zoneAt = (x: number, y: number) => {
    const area = workareaErrorsRef.current?.getBoundingClientRect();
    return area ? dockZoneAt(x, y, area, openNow.current.canBeside && openNow.current.beside.length < MAX_BESIDE) : null;
  };
  const place = (id: string, zone: DockZone) => {
    const { main, beside, canBeside } = openNow.current;
    if (id === main || zone === 'beside' && beside.includes(id)) return;
    if (zone === 'beside' && canBeside) { addBeside(id); return; }
    if (besideUnsaved.current.has(id)) { toast(UNSAVED_CHAT); return; }
    setBeside(ids => ids.filter(item => item !== id));
    selectNow(id);
    void saveDrafts().catch(cause => reportError(messageOf(cause)));
  };
  /** Closes the chat's own window, then shows the chat here. The window stays when it holds edits. */
  const takeBack = async (id: string, zone: DockZone) => {
    if (!await desktop!.bridge.closeThread!(id)) { toast(UNSAVED_CHAT); return; }
    await refresh().catch(cause => reportError(messageOf(cause)));
    dockRef.current.place(id, zone);
  };
  const dropRow = (id: string, zone: DockZone) => {
    if (desktop?.bridge.closeThread && desktop.state.windows.some(item => item.surface.kind === 'thread' && item.surface.threadId === id)) {
      void takeBack(id, zone).catch(cause => reportError(messageOf(cause)));
    } else if (openNow.current.beside.includes(id) || !focusOpenChat(id)) place(id, zone);
  };
  const draggedChat = useRef<string | null>(null);
  const chatDrag: ChatDrag = {
    start: (id, event) => {
      draggedChat.current = id;
      event.dataTransfer.effectAllowed = 'move';
      // Changing the page inside the event would end the drag at once.
      window.setTimeout(() => { if (draggedChat.current === id) setDock({ zone: null }); }, 0);
    },
    end: (id, event) => {
      draggedChat.current = null;
      setDock(null);
      const outside = event.clientX < 0 || event.clientY < 0 || event.clientX > innerWidth || event.clientY > innerHeight;
      if (outside && event.dataTransfer.dropEffect === 'none') void popOut(id, true).catch(cause => reportError(messageOf(cause)));
    },
  };
  const dockRef = useRef({ zoneAt, takeBack, place });
  dockRef.current = { zoneAt, takeBack, place };
  useEffect(() => chatOnly ? undefined : desktop?.bridge.onDock?.(event => {
    const { zoneAt, takeBack } = dockRef.current;
    if (event.type === 'drag') { setDock({ zone: zoneAt(event.x, event.y) }); return; }
    setDock(null);
    if (event.type === 'leave') return;
    const zone = event.x === undefined || event.y === undefined ? 'main' : zoneAt(event.x, event.y);
    if (zone) void takeBack(event.threadId, zone).catch(cause => reportError(messageOf(cause)));
  }), [desktop?.bridge, chatOnly, reportError]);
  // In a browser the chat window asks the page that opened it, which shows the chat and closes that window.
  useEffect(() => {
    if (chatOnly || desktop) return;
    const putBack = (event: MessageEvent) => {
      const id = (event.data as { genPutBack?: unknown } | null)?.genPutBack, source = event.source as Window | null;
      const open = (event.data as { genChatOpen?: unknown } | null)?.genChatOpen;
      if (event.origin !== location.origin || !source || source === window || source.opener !== window) return;
      if (typeof open === 'string') chatWindows.current.set(open, source);
      if (typeof id !== 'string') return;
      chatWindows.current.delete(id);
      source.close();
      dockRef.current.place(id, 'main');
      window.focus();
    };
    window.addEventListener('message', putBack);
    const windows = new BroadcastChannel('gen-chat-windows');
    windows.postMessage('who');
    windows.close();
    return () => window.removeEventListener('message', putBack);
  }, [chatOnly, desktop]);
  const windowChat = chat && !chat.beside && !desktop ? chat.threadId : undefined;
  useEffect(() => {
    if (!windowChat) return;
    const windows = new BroadcastChannel('gen-chat-windows');
    windows.onmessage = () => (window.opener as Window | null)?.postMessage({ genChatOpen: windowChat }, location.origin);
    return () => windows.close();
  }, [windowChat]);
  const canPutBack = Boolean(chat && !chat.beside && (desktop ? desktop.bridge.putBack : window.opener));
  const putBack = async () => {
    if (Object.keys(dirtyWidgets).length) { toast(UNSAVED_CHAT); return; }
    await prepareWorkspace();
    if (desktop) { await desktop.bridge.putBack!(); return; }
    (window.opener as Window).postMessage({ genPutBack: chat!.threadId }, location.origin);
    window.setTimeout(() => toast('The main window did not answer. Open Gen V1 in a new tab, then close this window.'), 2000);
  };

  // Flushing the source journal is enough; editor handoff guards must not block
  // or abort a thread switch.
  const select = (id: string | null) => {
    if (id && focusOpenChat(id)) { setSidebarOpen(false); return; }
    selectNow(id);
    void saveDrafts().catch(cause => reportError(messageOf(cause)));
  };
  const selectRef = useRef(select);
  selectRef.current = select;

  const createThread = (prepare?: PrepareThread, projectId?: string): Promise<string> => {
    if (creationPending.current) return creationPending.current;
    setThreadCreating(true);
    const before = new Set(snapshotRef.current.threads.map(item => item.id));
    creationPending.current = (async () => {
      const receipt = await command('thread.create', projectId ? { projectId } : {});
      const result = receipt.result as { id?: string; threadId?: string; thread?: { id?: string } } | null;
      const id = result?.id ?? result?.threadId ?? result?.thread?.id ?? (await getSnapshot()).threads.find(item => !before.has(item.id))?.id;
      if (!id) throw new Error('The new thread was not returned by the host.');
      if (draftGroup) await command('thread.group', { group: draftGroup }, id).catch(cause => reportError(messageOf(cause)));
      // Migrate before publishing the thread: its keyed composer must recover the
      // newest draft, and pending actions remain guarded across that remount.
      await prepare?.(id);
      await refresh();
      select(id);
      return id;
    })().finally(() => {
      creationPending.current = null;
      setThreadCreating(false);
    });
    return creationPending.current;
  };

  const ensureThread = async (prepare: PrepareThread) => {
    if (!thread) return createThread(prepare, draftProjectId);
    await prepare(thread.id);
    return thread.id;
  };

  const chatField = () => findScope.current?.querySelector<HTMLTextAreaElement>('.composer-dock textarea[aria-label="Message"]:enabled');
  const focusComposerSoon = () => {
    const origin = document.activeElement;
    let tries = 0;
    // The message box of a new chat is ready a few frames after it shows.
    const attempt = () => {
      const field = document.querySelector<HTMLTextAreaElement>('.composer-dock:not([data-composer-thread]) textarea[aria-label="Message"]:enabled');
      if (field?.getClientRects().length) field.focus({ preventScroll: true });
      else if (++tries < 60 && [origin, document.body].includes(document.activeElement)) requestAnimationFrame(attempt);
    };
    requestAnimationFrame(attempt);
  };

  // An omitted project means the current one; null means no project.
  const startNewThread = async (projectId?: string | null, model?: string, group?: ThreadGroup) => {
    if (composerPending.current || creationPending.current) return;
    await prepareWorkspace();
    const current = threadRef.current;
    setDraftProjectId((projectId === undefined ? (current ? current.projectId : draftProjectId) : projectId) ?? undefined);
    if (model) await journalWrite(modelChoiceKey('new'), model).catch(() => {});
    setDraftGroup(group);
    selectNow(null);
    focusComposerSoon();
  };
  useEffect(() => { if (thread) setDraftGroup(undefined); }, [thread?.id]);
  const newThreadRef = useRef(startNewThread);
  newThreadRef.current = startNewThread;

  const chatRoot = useRef<HTMLElement>(null);
  const { sidebarRows } = useConversationKeyboardShortcuts({
    settingsOpen,
    setSettingsOpen,
    snapshotRef,
    threadRef,
    composers,
    refresh,
    reportError,
    keybindingsForPlatform,
    selectRef,
    thread,
    setSidebarOpen,
    setLayout,
    setSearchFocusRequest,
    composerPending,
    newThreadRef,
    mobile,
    panelOpenRef,
    rescuePanelFocus,
    panelFocusOnOpen,
    setSettingsSection,
    chatRoot: chat?.beside ? chatRoot : undefined,
    chatOnly,
  });

  const [projectPicker, setProjectPicker] = useState<ProjectSelection | null>(null);
  const [projectPicking, setProjectPicking] = useState(false);
  const [projectPickerError, setProjectPickerError] = useState('');
  const openProjectSelection = (threadId?: string, opener: HTMLElement | null = document.activeElement as HTMLElement | null, initialActiveProjectId?: string) => {
    setProjectPickerError('');
    setProjectPicker({ threadId, opener, initialActiveProjectId });
  };
  const closeProjectSelection = () => {
    const opener = projectPicker?.opener;
    setProjectPicker(null);
    requestAnimationFrame(() => { if (opener?.isConnected) opener.focus({ preventScroll: true }); });
  };

  const [projectConnectOpen, setProjectConnectOpen] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [projectPath, setProjectPath] = useState('');
  const [projectConnectError, setProjectConnectError] = useState('');
  const [projectConnectFormError, setProjectConnectFormError] = useState('');
  const [projectPathTouched, setProjectPathTouched] = useState(false);
  const projectPathInvalid = useMemo(() => {
    const value = projectPath.trim();
    if (!value) return false;
    return hostPlatform.startsWith('Win')
      ? !/^[A-Za-z]:[\\/]/.test(value) && !value.startsWith('\\\\')
      : !value.startsWith('/');
  }, [projectPath, hostPlatform]);
  const projectPathError = projectPathInvalid && projectPathTouched;
  const projectConnectPicker = useRef<ProjectSelection | null>(null);
  const projectConnectTarget = useRef<{ threadId?: string; projectId?: string; opener: HTMLElement | null; fallbackOpener: HTMLElement | null } | null>(null);
  const [projectConnecting, setProjectConnecting] = useState(false);
  const projectConnectPending = useRef(false);
  const projectConnectName = useRef<HTMLInputElement>(null);
  const projectConnectPath = useRef<HTMLInputElement>(null);
  const projectConnectScope = useRef<HTMLDivElement>(null);
  const projectFocusFrame = useRef(0);
  useLayoutEffect(() => {
    if (!projectConnectOpen) return;
    const name = projectConnectName.current;
    name?.setSelectionRange(0, name.value.length);
  }, [projectConnectOpen]);
  useEffect(() => () => cancelAnimationFrame(projectFocusFrame.current), []);

  const openProjectConnect = (binding: Pick<PanelBinding, 'threadId' | 'projectId'>, options?: { fallbackOpener?: HTMLElement | null }) => {
    if (projectConnectPending.current) return;
    cancelAnimationFrame(projectFocusFrame.current);
    projectConnectTarget.current = { ...binding, opener: document.activeElement as HTMLElement | null, fallbackOpener: options?.fallbackOpener ?? null };
    setProjectConnectError('');
    setProjectConnectFormError('');
    setProjectPathTouched(false);
    setProjectConnectOpen(true);
  };
  const closeProjectConnect = () => {
    if (projectConnectPending.current) return;
    const opener = projectConnectTarget.current?.opener;
    const fallbackOpener = projectConnectTarget.current?.fallbackOpener;
    const resume = projectConnectPicker.current;
    projectConnectTarget.current = null;
    projectConnectPicker.current = null;
    setProjectConnectOpen(false);
    if (resume) { setProjectPicker(resume); return; }
    requestAnimationFrame(() => {
      const visible = (element: HTMLElement | null | undefined): element is HTMLElement => {
        if (!element?.isConnected || !element.getClientRects().length || element.closest('[inert],[hidden],[aria-hidden="true"]')) return false;
        return element instanceof HTMLButtonElement || element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement ? !element.disabled : true;
      };
      const target = [opener, fallbackOpener, document.querySelector<HTMLElement>('.workspace-panel-toggle:not(:disabled)'), document.querySelector<HTMLElement>('input[aria-label="Search threads"]')].find(visible);
      target?.focus({ preventScroll: true });
    });
  };
  const focusConnectedComposer = (threadId: string) => {
    const deadline = performance.now() + 2000;
    let previous: Element | null = null;
    const focus = () => {
      const root = projectConnectScope.current;
      if (!root) return;
      const current = document.activeElement;
      if (previous && current !== document.body && current !== previous && current instanceof HTMLElement && current.getClientRects().length) return;
      previous = current;
      const fields = root.querySelectorAll<HTMLTextAreaElement>(`[data-composer-thread="${CSS.escape(threadId)}"] textarea[aria-label="Message"]:enabled`);
      for (const field of fields) {
        if (!field.getClientRects().length || field.closest('[inert],[hidden],[aria-hidden="true"]')) continue;
        field.focus({ preventScroll: true });
        if (document.activeElement !== field) continue;
        field.setSelectionRange(field.value.length, field.value.length);
        return;
      }
      if (performance.now() < deadline) projectFocusFrame.current = requestAnimationFrame(focus);
    };
    projectFocusFrame.current = requestAnimationFrame(focus);
  };

  const chooseProject = async (selection: ProjectSelection, project: NonNullable<typeof workspaceEnvelope>['projects'][number] | null) => {
    if (project && (project.authority.kind !== 'local' || !project.rootPath)) throw Error('Choose a connected personal project.');
    const target = selection.threadId ? snapshotRef.current.threads.find(value => value.id === selection.threadId) : undefined;
    if (selection.threadId && !target) throw Error('This conversation is no longer available.');
    setProjectPicking(true);
    setProjectPickerError('');
    try {
      await prepareEditorHandoff();
      await journalFlush();
      if (!target) {
        setDraftProjectId(project?.id);
        return undefined;
      }
      if (target.projectId === project?.id) return target.id;
      if (!project || target.runId || target.sessionPath || target.workspaceId) {
        setDraftProjectId(project?.id);
        selectNow(null);
        return undefined;
      }
      await workspaceState.send('workspace.project.connect', { name: project.name, path: project.rootPath, threadId: target.id });
      await refresh();
      return target.id;
    } finally {
      setProjectPicking(false);
    }
  };
  const pickProject = async (project: NonNullable<typeof workspaceEnvelope>['projects'][number] | null) => {
    if (projectPicking || !projectPicker) return;
    if (await chooseProject(projectPicker, project)) closeProjectSelection();
    else { setProjectPicker(null); focusComposerSoon(); }
  };

  const connectProject = async () => {
    const target = projectConnectTarget.current;
    if (!target || projectConnectPending.current) return;
    const picker = projectConnectPicker.current;
    if (projectPathInvalid) {
      setProjectPathTouched(true);
      setProjectConnectError('');
      setProjectConnectFormError('');
      projectConnectPath.current?.focus({ preventScroll: true });
      return;
    }
    const name = projectName;
    const path = projectPath.trim();
    projectConnectPending.current = true;
    setProjectConnecting(true);
    setProjectConnectError('');
    setProjectConnectFormError('');
    let connected = false;
    try {
      await prepareWorkspace();
      if (target.threadId && !snapshotRef.current.threads.some(item => item.id === target.threadId && (item.projectId ?? undefined) === (target.projectId ?? undefined))) {
        throw new ApiError('NOT_FOUND', 'The owning project changed. Close this dialog and reopen it from that conversation.');
      }
      const result = await workspaceState.send('workspace.project.connect', { name, path, ...(target.threadId ? { threadId: target.threadId } : {}) });
      connected = true;
      const project = result.projects.find(item => item.id === result.connectedProjectId && item.authority.kind === 'local' && item.rootPath);
      if (!project) throw Error('The host did not return the connected project. Refresh and retry.');
      await refresh();
      let threadId: string | undefined;
      if (picker) threadId = await chooseProject(picker, project);
      else if (target.threadId) { await refresh(); threadId = target.threadId; }
      else setDraftProjectId(project.id);
      projectConnectTarget.current = null;
      projectConnectPicker.current = null;
      setProjectConnectOpen(false);
      if (project.name !== name.trim()) toast(`This folder is already connected as "${project.name}".`);
      if (threadId) focusConnectedComposer(threadId);
      else focusComposerSoon();
    } catch (cause) {
      if (projectConnectTarget.current !== target) return;
      const formLevel = connected || (cause instanceof ApiError && ['PROJECT_BUSY', 'WORKSPACE_CHANGED', 'PROJECT_NOT_CONNECTED', 'NOT_FOUND'].includes(cause.code));
      if (formLevel) setProjectConnectFormError(messageOf(cause));
      else setProjectConnectError(messageOf(cause));
      (formLevel ? projectConnectName : projectConnectPath).current?.focus({ preventScroll: true });
    } finally {
      projectConnectPending.current = false;
      setProjectConnecting(false);
    }
  };

  const workspaceStateRef = useRef(workspaceState);
  workspaceStateRef.current = workspaceState;
  const explorerActionsRef = useRef({ createThread });
  explorerActionsRef.current = { createThread };
  const explorerHandlerRef = useRef<((path: string) => void) | null>(null);
  if (!explorerHandlerRef.current) {
    explorerHandlerRef.current = createExplorerOpenHandler(() => ({
      projects: () => workspaceStateRef.current.envelope?.projects ?? null,
      connect: (name, folder) => workspaceStateRef.current.send('workspace.project.connect', { name, path: folder }),
      pendingThread: () => creationPending.current,
      createThread: projectId => explorerActionsRef.current.createThread(undefined, projectId),
      select: threadId => selectRef.current(threadId),
      toast,
    }));
  }
  // Only the main window consumes Explorer open requests, once a workspace
  // envelope exists; unsubscribing tells the main process it is not ready again.
  useEffect(() => {
    const dispatch = explorerHandlerRef.current;
    if (desktop?.context.surface.kind !== 'main' || !loaded || !workspaceEnvelope || !dispatch || !desktop?.bridge.onOpenProjectRequest) return;
    return desktop.bridge.onOpenProjectRequest(dispatch);
  }, [desktop?.bridge, desktop?.context.surface.kind, loaded, workspaceEnvelope != null]);

  useEffect(() => chatOnly ? undefined : desktop?.bridge.onAttentionOpen?.(id => selectRef.current(id)), [desktop?.bridge, chatOnly]);

  const unsaved = Object.keys(dirtyWidgets).length > 0;
  const reportUnsaved = chat?.beside?.onUnsaved;
  useEffect(() => { reportUnsaved?.(unsaved); return () => reportUnsaved?.(false); }, [reportUnsaved, unsaved]);
  const windowTitle = chat && !chat.beside && thread ? displayThreadTitle(thread) : '';
  useEffect(() => { if (windowTitle) document.title = windowTitle; }, [windowTitle]);

  const archivedIds = useMemo(() => new Set((snapshot.archivedThreads ?? []).map(item => item.id)), [snapshot.archivedThreads]);
  /** Chats archived by an older version open and move like any other. */
  const bringBack = async (id: string) => { if (archivedIds.has(id)) { await command('thread.restore', {}, id); await refresh(); } };
  const settle = async (item: ThreadNavigationRow, settled: boolean) => {
    try {
      await bringBack(item.id);
      await command('thread.presentation', { settled, ...(settled ? { pinned: false, unread: false } : {}) }, item.id);
      await refresh();
    } catch (cause) { reportError(messageOf(cause)); }
  };
  const deleteThread = async (item: ThreadNavigationRow) => {
    const gone = new Set([item.id, ...snapshotRef.current.threads.filter(row => threadParent(row) === item.id).map(row => row.id)]);
    if ([...gone].some(id => besideUnsaved.current.has(id))) { setDeleteError('A side chat of this thread has unsaved edits. Save or close it first.'); return; }
    setDeletePending(true);
    try {
      const { keptFolders = [] } = (await command('thread.delete', {}, item.id)).result as { keptFolders?: string[] };
      setDirtyWidgets(previous => Object.fromEntries(Object.entries(previous).filter(([, threadId]) => !gone.has(threadId))));
      setDeleting(null);
      if (item.id === thread?.id || thread && threadParent(thread) === item.id) select(null);
      if (keptFolders.length) toast(`Its working copy has unsaved work, so the folder stays: ${keptFolders.join(', ')}`);
      await refresh();
    } catch (cause) { setDeleteError(messageOf(cause)); } finally { setDeletePending(false); }
  };

  const [deepMatches, setDeepMatches] = useState<HistoricalThreadMatches>();
  useEffect(() => {
    const query = search.trim();
    const ids = Object.keys(snapshot.messagesTruncated ?? {});
    if (!query || !ids.length) { setDeepMatches(undefined); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void searchThreadMessages(query, ids, controller.signal).then(page => {
        if (!controller.signal.aborted) setDeepMatches({ query, ids: new Set(page.threadIds) });
      }).catch(() => {});
    }, 250);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [search, snapshot.messagesTruncated]);
  const sidebarThreads = useMemo(() => {
    // A pending approval waits for the user even while the thread still counts as working.
    const waiting = new Set([
      ...snapshot.requests.filter(item => item.status === 'pending'),
      ...snapshot.operations.filter(item => item.status === 'unknown' || item.status === 'prepared' && !item.approved),
    ].map(item => item.threadId));
    return {
      matching: matchingThreads(snapshot.threads, [...snapshot.messages, ...changedFiles(snapshot.operations)], search, preferences.projectOrder, deepMatches)
        .map(item => waiting.has(item.id) ? { ...item, status: 'awaiting_input' as const } : item),
      details: sidebarDetails(snapshot, search),
      projects: threadProjects([...snapshot.archivedThreads ?? [], ...snapshot.threads]),
      archived: matchingThreads(snapshot.archivedThreads ?? [], [], search, 'recent').filter(item => !threadParent(item)),
    };
  }, [snapshot, search, preferences.projectOrder, deepMatches]);
  const setGroup = (threadId: string, payload: { group: ThreadGroup | null; everyone?: boolean }) =>
    command('thread.group', payload, threadId).then(() => refresh()).catch(cause => reportError(messageOf(cause)));

  const updateModel = async (id: string) => {
    setModelId(id);
    const ownerKey = thread?.id ?? 'new';
    await journalWrite(modelChoiceKey(ownerKey), id).catch(() => reportError('The model choice could not be saved.'));
    if (!markExplicitModelChoice()) return;
    void saveDefaultModel(id, snapshotRef.current.settings).then(() => refresh()).catch(cause => reportError(messageOf(cause)));
  };

  const openTab = (tab: WorkspaceTab) => {
    setLayout(value => ({
      ...value,
      rightPanelOpen: true,
      activeTab: tab,
      openTabs: value.openTabs.includes(tab) ? value.openTabs : [...value.openTabs, tab],
    }));
  };
  const closeTab = (tab: WorkspaceTab) => {
    setLayout(value => {
      const openTabs = value.openTabs.filter(item => item !== tab);
      const activeTab = value.activeTab === tab ? (openTabs[openTabs.length - 1] ?? 'artifact') : value.activeTab;
      return {
        ...value,
        openTabs,
        activeTab,
        ...(tab === 'artifact' ? { activeArtifactId: null } : {}),
      };
    });
  };
  const revealWorkspaceTool = (kind: WorkspaceTab, resourceId?: string, artifactId?: string) => {
    if (resourceId) setFocusedResource(resourceId);
    setLayout(value => ({
      ...value,
      rightPanelOpen: true,
      activeTab: kind,
      openTabs: value.openTabs.includes(kind) ? value.openTabs : [...value.openTabs, kind],
      ...(artifactId !== undefined ? { activeArtifactId: artifactId || null } : {}),
    }));
  };

  const workspaceContext: WorkspaceContextValue = {
    activeArtifactId: layout.activeArtifactId,
    requestOpenArtifact: (id: string) => revealWorkspaceTool('artifact', undefined, id),
    closeArtifact: () => closeTab('artifact'),
    rightPanelOpen: layout.rightPanelOpen,
    activeTab: layout.activeTab,
    setActiveTab: (activeTab: WorkspaceTab) => openTab(activeTab),
    openTabs: layout.openTabs,
    openTab,
    closeTab,
  };

  const [fileReveal, setFileReveal] = useState<FileRevealRequest | null>(null);
  const fileRevealId = useRef(0);
  const handleFileReveal = (id: number) => setFileReveal(value => value?.id === id ? null : value);
  const fileRefsMain = Boolean(thread && thread.projectId && !threadParent(thread) && !delegatedThread(thread));
  const openFileReference = (ref: FileReference, owner = thread) => {
    if (chat?.beside) { chat.beside.openFile(ref); return; }
    if (!owner?.projectId) return;
    setUsedChat(owner.id);
    setFileReveal({ id: ++fileRevealId.current, projectId: owner.projectId, threadId: owner.id, path: ref.path, line: ref.line ?? undefined, panelId: 'sidebar' });
    revealWorkspaceTool('files');
  };
  const fileRefContext = useFileReferenceContext(
    fileRefsMain && thread ? { projectId: thread.projectId!, threadId: thread.id } : null,
    ref => openFileReference(ref),
  );

  const excerptComposerFor = (owner?: Thread): TerminalExcerptComposer | undefined => {
    if (!owner?.projectId || owner.parentThreadId || delegatedThread(owner)) return;
    const target: ConversationComposerTarget = {
      kind: 'conversation',
      threadId: owner.id,
      projectId: owner.projectId,
      modelId: threadModelKey(owner),
      working: Boolean(owner.runId) || owner.status === 'working',
    };
    return {
      projectId: owner.projectId,
      threadId: owner.id,
      addExcerpt: async excerpt => {
        await composers.prepare(target);
        await composers.addExcerpt(target, excerpt);
      },
    };
  };

  const openManualBrowser = async (url = '') => {
    if (!desktop || desktop.context.surface.kind !== 'main') throw Error('Open the browser from the desktop workspace.');
    await prepareWorkspace();
    await desktop.bridge.browser({ type: 'open' });
    if (url) await desktop.bridge.browser({ type: 'navigate', url });
  };

  useEffect(() => {
    const present = new Set([...snapshot.threads.map(item => item.id), ...(snapshot.archivedThreads ?? []).map(item => item.id)]);
    updateCompactionFeeds(current => {
      let changed = false;
      const next: Record<string, CompactionFeed> = {};
      for (const [threadId, feed] of Object.entries(current)) {
        if (present.has(threadId) && threadId === thread?.id) next[threadId] = feed;
        else changed = true;
      }
      return changed ? next : current;
    });
  }, [snapshot.threads, snapshot.archivedThreads, thread?.id, updateCompactionFeeds]);

  const [dockNode, setDockNode] = useState<HTMLElement | null>(null);
  const registerDockNode = useCallback((el: HTMLElement | null) => setDockNode(el), []);
  const findScope = useRef<HTMLDivElement>(null);

  const panelToggle = (
    <button
      type="button"
      className={`icon-button workspace-panel-toggle ${layout.rightPanelOpen ? 'selected' : ''}`}
      aria-label={layout.rightPanelOpen ? 'Hide workspace panel' : 'Open workspace panel'}
      aria-pressed={layout.rightPanelOpen}
      title={`${layout.rightPanelOpen ? 'Close right panel' : 'Open right panel'} (${shortcutKeys(keybindingsForPlatform.toggleRightPanel)})`}
      aria-keyshortcuts={ariaKeyShortcuts(['toggle-workspace-panel'], keybindingsForPlatform)}
      onClick={() => {
        if (panelOpenRef.current) rescuePanelFocus();
        else panelFocusOnOpen.current = true;
        setLayout(value => ({ ...value, rightPanelOpen: !value.rightPanelOpen }));
      }}
    >
      <PanelRight size={17} />
    </button>
  );

  const conversationTitle = displayThreadTitle(thread);
  const projectLabel = thread?.projectName ?? draftProjectName;
  const conversationHeaderLabel = projectLabel ? `${projectLabel} / ${conversationTitle}` : conversationTitle;
  const interfaceFont = preferences.interfaceFont === 'system'
    ? '-apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif'
    : preferences.interfaceFont === 'Inter'
      ? '"Inter Variable", sans-serif'
      : preferences.interfaceFont;
  const promptFont = preferences.promptFont === 'system' ? 'inherit' : preferences.promptFont;
  const shellStyle = {
    '--sidebar-width': layout.sidebarWidth + 'px',
    '--right-panel-width': panelWidth + 'px',
    '--panel-motion': (preferences.panelAnimations ? preferences.motionDuration : 0) + 'ms',
    '--prompt-font': promptFont,
    '--code-font': preferences.codeFont,
    '--interface-font': interfaceFont,
    '--interface-font-size': preferences.fontSize + 'px',
  } as CSSProperties;

  const projectConnectThread = snapshot.threads.find(item => item.id === projectConnectTarget.current?.threadId);
  const projectConnectStarted = !canConnectFolder(projectConnectThread);

  const openElsewhere = new Set([thread?.id, ...besideIds]);
  const besideChoices = [...snapshot.threads]
    .filter(item => !openElsewhere.has(item.id) && !delegatedThread(item))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 8);
  const titleDrag = chat ? chat.beside?.drag : mobile ? undefined : chatDrag;
  const chatActions = chat ? !chat.beside ? canPutBack && (
    <button type="button" className="icon-button" aria-label="Put back in the main window" title="Put back in the main window. You can also drag this window by its title bar to the top of the main window." onClick={() => void putBack().catch(cause => reportError(messageOf(cause)))}>
      <SquareArrowDownLeft size={16} />
    </button>
  ) : (
    <>
      <button type="button" className="icon-button" aria-label="Open in new window" title="Open in new window" onClick={() => unsaved ? toast(UNSAVED_CHAT) : chat.beside!.popOut()}>
        <AppWindow size={16} />
      </button>
      <button type="button" className="icon-button" aria-label={`Close ${conversationTitle}`} title="Close this chat" onClick={() => unsaved ? toast(UNSAVED_CHAT) : chat.beside!.close()}>
        <X size={16} />
      </button>
    </>
  ) : (
    <>
      {!mobile && besideChoices.length > 0 && (
        <ActionMenu
          label="Open a chat beside this one"
          title={besideIds.length >= MAX_BESIDE ? 'Close a chat to open another' : 'Open a chat beside this one'}
          icon={<Columns2 size={16} aria-hidden="true" />}
          iconOnly
          open={besideMenu}
          onOpenChange={setBesideMenu}
          disabled={besideIds.length >= MAX_BESIDE}
          items={besideChoices.map(item => ({ id: item.id, label: displayThreadTitle(item), onSelect: () => openBeside(item.id) }))}
        />
      )}
      {thread && !mobile && (
        <button type="button" className="icon-button" aria-label="Open in new window" title="Open in new window. You can also drag the title out of this window." onClick={() => void popOut(thread.id).catch(cause => reportError(messageOf(cause)))}>
          <AppWindow size={16} />
        </button>
      )}
    </>
  );

  const chatView = chat && loaded && !thread ? (
    <div className="panel-empty">
      <strong>This chat is no longer open</strong>
      <p>It was deleted, or put away under Settled in the sidebar.</p>
    </div>
  ) : (
    <ChatView
      headerLabel={conversationHeaderLabel}
      header={
        <div className="breadcrumb">
          {projectLabel && (
            <span className="breadcrumb-project" title={projectLabel}>
              <span>{projectLabel}</span>
              <span className="breadcrumb-slash" aria-hidden="true">/</span>
            </span>
          )}
          <strong
            title={conversationTitle}
            draggable={Boolean(thread && titleDrag) || undefined}
            onDragStart={event => { if (thread) { event.dataTransfer.setData('text/plain', conversationTitle); titleDrag?.start(thread.id, event); } }}
            onDragEnd={event => { if (thread) titleDrag?.end(thread.id, event); }}
          >{conversationTitle}</strong>
        </div>
      }
      actions={
        <>
          {!online && (
            <span className="connection-state" title="Reconnecting">
              <WifiOff size={13} />
              Reconnecting
            </span>
          )}
          {thread && <ChatStatus
            thread={thread}
            snapshot={snapshot}
            related={snapshot.threads.filter(item => threadParent(item) === thread.id)}
            open={layout.statusOpen}
            chatWidth={preferences.chatWidth}
            setOpen={statusOpen => setLayout(value => ({ ...value, statusOpen }))}
            openThread={select}
            openPanel={panel => revealWorkspaceTool(panel)}
          />}
          {chatActions}
        </>
      }
    >
      <SurfaceBoundary label="conversation" resetKey={thread?.id ?? 'new'}>
        <Transcript
          snapshot={snapshot}
          loaded={loaded}
          error={error}
          thread={thread}
          activeThreadId={thread?.id}
          dirtyWidgets={dirtyWidgets}
          theme={theme}
          preferences={preferences}
          draftProjectName={draftProjectName}
          draftGroupName={thread ? undefined : draftGroup?.name}
          needsModel={modelsKnown && !models.length}
          fileRefContext={fileRefContext}
          findScopeRef={findScope}
          liveMessages={liveMessages}
          liveTurns={liveTurns}
          announcement={announcement}
          alert={alert}
          onAnnouncement={setAnnouncement}
          refresh={refresh}
          reportError={reportError}
          onDirtyWidget={onDirtyWidget}
          onConnectModel={() => { setSettingsSection('providers'); setSettingsOpen(true); }}
          onSelectProject={threadId => openProjectSelection(threadId)}
        />
      </SurfaceBoundary>
      {thread && delegatedThread(thread) ? (
        <div className="canvas-thread-readonly">Read-only. Continue or stop it in the parent conversation.</div>
      ) : loaded ? (
        <Composer
          starterInput={starterInput}
          sharedComposers={composers}
          selectProject={openProjectSelection}
          overlayOpen={Boolean(projectPicker || projectConnectOpen || settingsOpen || resourcePicker || renaming || (mobile && sidebarOpen))}
          key={thread?.id ?? 'new'}
          thread={thread}
          models={models}
          modelsKnown={modelsKnown}
          modelError={modelError}
          onRetryModels={retryModels}
          draftProjectName={draftProjectName}
          modelId={modelId}
          setModelId={updateModel}
          modelResolution={modelResolution}
          compactionOutcome={thread ? compactionFeeds[thread.id]?.outcome : undefined}
          onCompactionInspectorOpenChange={reportCompactionInspectorOpen}
          askSide={chat ? undefined : askSide}
          onEditProjectDefaults={modelResolution.projectId ? () => { setSettingsSection('general'); setSettingsOpen(true); } : undefined}
          snapshot={snapshot}
          ensureThread={ensureThread}
          dockRef={registerDockNode}
          busy={composerBusy || threadCreating}
          runAction={runComposerAction}
          refresh={refresh}
          setup={() => { setSettingsSection('providers'); setSettingsOpen(true); }}
          openResource={openResourcePicker}
          reportError={reportError}
        />
      ) : (
        <div className="composer-dock">
          <LoadingState pending={!error} hasContent={false} label="Opening conversation…" skeleton={<ComposerSkeleton />} />
        </div>
      )}
    </ChatView>
  );

  const dialogs = (
    <>
      {deleting && (
        <Dialog title="Delete this thread?" close={() => setDeleting(null)} closeDisabled={deletePending}>
          <p>“{displayThreadTitle(deleting)}” is deleted for good{snapshot.threads.some(item => threadParent(item) === deleting.id) ? ', with its side chats and subagents' : ''}. Files in your project stay.</p>
          {Object.values(dirtyWidgets).some(id => id === deleting.id || snapshot.threads.some(item => item.id === id && threadParent(item) === deleting.id)) && <p>Its unsaved edits are lost too.</p>}
          {deleteError && <p role="status" className="error-text">{deleteError}</p>}
          <footer className="dialog-actions">
            <button className="quiet" disabled={deletePending} onClick={() => setDeleting(null)}>Cancel</button>
            <button className="danger" disabled={deletePending} onClick={() => void deleteThread(deleting)}>Delete thread</button>
          </footer>
        </Dialog>
      )}
      {resourcePicker && (
        <ResourcePicker
          key={resourcePicker.session}
          threadId={resourcePicker.threadId}
          opener={resourcePicker.opener}
          close={() => setResourcePicker(current => current === resourcePicker ? null : current)}
          refresh={refresh}
        />
      )}
      {projectPicker && (
        <ProjectPicker
          open
          authority={{ kind: 'local' }}
          preferences={preferences}
          projects={workspaceEnvelope?.projects ?? []}
          selectedProjectId={projectPicker.threadId ? snapshot.threads.find(value => value.id === projectPicker.threadId)?.projectId : draftProjectId}
          initialActiveProjectId={projectPicker.initialActiveProjectId}
          recentProjectIds={[...new Set([...snapshot.threads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).flatMap(value => value.projectId ? [value.projectId] : []))]}
          busy={projectPicking}
          error={projectPickerError}
          onClose={closeProjectSelection}
          onSelect={pickProject}
          onAddProject={() => { projectConnectPicker.current = projectPicker; setProjectPicker(null); openProjectConnect({}); }}
        />
      )}
      {projectConnectOpen && (
        <Dialog title="Connect project" close={closeProjectConnect} closeDisabled={projectConnecting} initialFocusRef={projectConnectName}>
          {projectConnectStarted && <p className="panel-note">Connect a project before starting this thread.</p>}
          <form aria-busy={projectConnecting} onSubmit={event => { event.preventDefault(); void connectProject(); }}>
            <label className="field">
              Project name{' '}
              <input
                ref={projectConnectName}
                required
                maxLength={100}
                placeholder="My project"
                readOnly={projectConnecting}
                value={projectName}
                aria-describedby="connect-project-name-hint"
                onChange={event => setProjectName(event.target.value)}
              />
            </label>
            <small id="connect-project-name-hint" className="field-hint">Shown in the project list</small>
            <label className="field">
              Local folder{' '}
              <input
                ref={projectConnectPath}
                required
                maxLength={4096}
                readOnly={projectConnecting}
                value={projectPath}
                placeholder={projectPathPlaceholder}
                aria-invalid={Boolean(projectConnectError) || projectPathError}
                aria-describedby={projectConnectError || projectPathError ? 'connect-project-path-hint connect-project-path-error' : 'connect-project-path-hint'}
                onBlur={() => setProjectPathTouched(true)}
                onChange={event => { setProjectPath(event.target.value); setProjectConnectError(''); }}
              />
            </label>
            <p id="connect-project-path-hint" className="field-hint">Full path to the folder</p>
            {projectConnectFormError && <p role="alert" className="error-text">{projectConnectFormError}</p>}
            {projectPathError ? (
              <p role="alert" id="connect-project-path-error" className="error-text">Enter an absolute folder path. It must start with / (or a drive letter on Windows).</p>
            ) : projectConnectError && (
              <p role="alert" id="connect-project-path-error" className="error-text">{`Couldn't connect that folder: ${projectConnectError}`}</p>
            )}
            <footer className="dialog-actions">
              <button type="button" className="quiet" disabled={projectConnecting} onClick={closeProjectConnect}>Cancel</button>
              <button className="primary" disabled={projectConnecting || !projectName.trim() || !projectPath.trim()}>
                {projectConnecting ? 'Connecting…' : 'Connect project'}
              </button>
            </footer>
          </form>
        </Dialog>
      )}
      {settingsOpen && (
        <SettingsWindow
          environmentSettings={<EnvironmentSettings />}
          initialSection={settingsSection}
          keybindings={keybindingsForPlatform}
          snapshot={snapshot}
          modelError={modelError}
          refresh={refresh}
          loadModels={loadModels}
          close={() => setSettingsOpen(false)}
          addResource={() => {
            setSettingsOpen(false);
            // A new chat is made when the folder is added, so Cancel leaves nothing behind.
            let owner: Promise<string> | undefined;
            openResourcePicker(() => owner ??= ensureThread(async id => {
              if (thread) return;
              const pending = await journalReadRecord<string>('draft:new');
              if (pending?.value) {
                await journalWrite(`draft:${id}`, pending.value);
                await journalCompareAndSwap('draft:new', pending.generation, '');
              }
            }).catch(cause => { owner = undefined; throw cause; }));
          }}
        />
      )}
      {groupDialog && (
        <ThreadGroupDialog
          title={groupDialog.thread.group ? `Move "${displayThreadTitle(groupDialog.thread)}"` : `Add "${displayThreadTitle(groupDialog.thread)}" to a group`}
          rename={groupDialog.rename}
          groups={threadGroups(snapshot.threads)}
          current={groupDialog.thread.group?.id}
          close={() => setGroupDialog(null)}
          choose={group => { setGroupDialog(null); void setGroup(groupDialog.thread.id, { group }); }}
        />
      )}
      {renaming && (
        <Dialog title="Rename thread" initialFocusRef={renameInput} close={() => setRenaming(null)}>
          <form onSubmit={event => {
            event.preventDefault();
            setRenameError('');
            void command('thread.rename', { title: title.trim() }, renaming)
              .then(async () => { await refresh(); setRenaming(null); })
              .catch(cause => setRenameError(messageOf(cause)));
          }}>
            <label className="field">
              Thread name{' '}
              <input
                ref={el => {
                  renameInput.current = el;
                  if (el && !renameSelected.current) { renameSelected.current = true; el.select(); }
                }}
                autoFocus
                required
                value={title}
                maxLength={140}
                onChange={event => setTitle(event.target.value)}
              />
            </label>
            {renameError && <p role="alert" className="error-text">{renameError}</p>}
            <footer className="dialog-actions">
              <button type="button" className="quiet" onClick={() => setRenaming(null)}>Cancel</button>
              <button className="primary" disabled={!title.trim()}>Save name</button>
            </footer>
          </form>
        </Dialog>
      )}
    </>
  );

  if (chat?.beside) return <section ref={chatRoot} className="chat-beside" data-thread-id={chat.threadId} aria-label={conversationTitle}>{chatView}{dialogs}</section>;

  return (
    <WorkspaceNotificationContext.Provider value={notifications}>
      <WorkspaceProvider value={workspaceContext}>
        <div
          ref={projectConnectScope}
          className={`app-shell ${layout.rightPanelOpen ? 'has-right-panel' : ''}`}
          inert={desktop?.closing || undefined}
          style={shellStyle}
          data-sidebar-collapsed={layout.sidebarCollapsed}
          data-chat-width={preferences.chatWidth}
          data-contrast={preferences.contrast}
          data-word-wrap={preferences.wordWrap}
          data-panel-animations={preferences.panelAnimations}
        >
          <a
            href="#app-main-workarea"
            className="skip-link"
            onClick={event => {
              event.preventDefault();
              const target = document.getElementById('app-main-workarea');
              target?.scrollIntoView();
              target?.focus({ preventScroll: true });
            }}
          >
            Skip to main content
          </a>
          {sidebarOpen && <button ref={sidebarScrim} className="sidebar-scrim" aria-label="Close navigation" onClick={() => setSidebarOpen(false)} />}
          {!chat && <ShellSidebar
            elementRef={sidebar}
            searchRef={searchRef}
            mobile={mobile}
            open={sidebarOpen}
            layout={layout}
            preferences={preferencesForPlatform}
            positionalShortcuts
            {...sidebarThreads}
            modelName={id => models.find(model => model.id === id)?.name}
            askSide={id => void askSide(id).catch(cause => reportError(messageOf(cause)))}
            groups={{
              pick: item => setGroupDialog({ thread: item }),
              set: (item, group) => void setGroup(item.id, { group }),
              rename: (group, member) => setGroupDialog({ thread: member, rename: group }),
              dissolve: member => void setGroup(member.id, { group: null, everyone: true }),
              create: (group, projectId) => void startNewThread(projectId, undefined, group).catch(cause => reportError(messageOf(cause))),
            }}
            onRowOrder={ids => { sidebarRows.current = ids; }}
            selectedId={thread?.id}
            loaded={loaded}
            creating={composerBusy || threadCreating}
            search={search}
            setSearch={setSearch}
            close={() => setSidebarOpen(false)}
            toggleCollapsed={event => {
              prepareSidebarToggle(event);
              setLayout(value => ({ ...value, sidebarCollapsed: !value.sidebarCollapsed }));
            }}
            setFolded={(key, folded) => setLayout(value => ({ ...value, folded: { ...value.folded, [key]: folded } }))}
            select={id => archivedIds.has(id) ? void bringBack(id).then(() => select(id)).catch(cause => reportError(messageOf(cause))) : select(id)}
            create={projectId => void startNewThread(projectId).catch(cause => reportError(messageOf(cause)))}
            settings={() => { setSettingsSection('general'); setSettingsOpen(true); }}
            rename={item => {
              renameSelected.current = false;
              setTitle(displayThreadTitle(item));
              setRenameError('');
              setRenaming(item.id);
            }}
            settle={(item, settled) => void settle(item, settled)}
            remove={item => { setDeleteError(''); setDeleting(item); }}
            openBeside={mobile ? undefined : id => openBeside(id)}
            besideFull={besideIds.length >= MAX_BESIDE ? BESIDE_FULL : undefined}
            chatDrag={mobile ? undefined : chatDrag}
            popOut={mobile ? undefined : id => void popOut(id).catch(cause => reportError(messageOf(cause)))}
            presentation={async (item, patch) => {
              if (patch.pinned === false && preferences.unpinConfirmation && !window.confirm('Unpin this thread?')) return false;
              try {
                await command('thread.presentation', patch, item.id);
                void refresh().catch(cause => reportError(messageOf(cause)));
                return true;
              } catch (cause) {
                reportError(messageOf(cause));
                return false;
              }
            }}
          />}
          {!chat && !mobile && !layout.sidebarCollapsed && (
            <ResizeHandle
              label="Resize sidebar"
              value={layout.sidebarWidth}
              minimum={232}
              maximum={380}
              side="left"
              change={sidebarWidth => setLayout(value => ({ ...value, sidebarWidth }))}
            />
          )}
          <div className="workspace-layout-workarea" ref={workareaErrorsRef} role="main" id="app-main-workarea" tabIndex={-1} aria-label="Conversation workspace">
            {!chat && (layout.sidebarCollapsed || mobile) && (
              <button
                type="button"
                className="icon-button sidebar-recovery"
                aria-label={mobile ? 'Open navigation' : 'Expand sidebar'}
                title={mobile ? 'Open navigation' : `Expand sidebar (${shortcutKeys(keybindingsForPlatform.toggleSidebar)})`}
                aria-keyshortcuts={ariaKeyShortcuts(['toggle-sidebar'], keybindingsForPlatform)}
                aria-expanded={mobile ? sidebarOpen : false}
                aria-controls="threads-nav"
                onClick={event => {
                  prepareSidebarToggle(event);
                  setLayout(value => ({ ...value, sidebarCollapsed: false }));
                  if (mobile) setSidebarOpen(true);
                  requestAnimationFrame(() => searchRef.current?.focus());
                }}
              >
                {mobile ? <Menu size={18} /> : <PanelLeftOpen size={17} />}
              </button>
            )}
            {dock && <DockZones
              zone={dock.zone}
              beside={!mobile && besideIds.length < MAX_BESIDE}
              over={event => { const zone = zoneAt(event.clientX, event.clientY); setDock(value => value?.zone === zone ? value : { zone }); }}
              drop={event => { const zone = zoneAt(event.clientX, event.clientY); if (draggedChat.current && zone) dropRow(draggedChat.current, zone); }}
            />}
            {!parentNotifications && <WorkspaceNotifications store={notifications} />}
            <div className="personal-workarea">
              <DeferredUnmount
                open={Object.values(dirtyWidgets).some(id => id !== thread?.id)}
                render={(leaving, onExitEnd) => (
                  <div className="workspace-error retained-widget-notice" {...(leaving ? { 'data-leaving': true, 'aria-hidden': true, inert: true, onAnimationEnd: onExitEnd } : {})}>
                    <span>Another thread has unsaved edits.</span>
                    <button className="quiet" onClick={() => void discardHiddenWidgets()}>Discard them</button>
                  </div>
                )}
              />
              <DeferredUnmount
                open={Boolean(widgetDiscardError)}
                render={(leaving, onExitEnd) => (
                  <div className="workspace-error" role="status" {...(leaving ? { 'data-leaving': true, 'aria-hidden': true, inert: true, onAnimationEnd: onExitEnd } : {})}>
                    {widgetDiscardError}
                    <button className="icon-button" aria-label="Dismiss error" onClick={() => setWidgetDiscardError('')}><X size={15} /></button>
                  </div>
                )}
              />
              <div className="shell-workarea" ref={setPanelOwner} data-tool-layout={panelBounds.stacked ? 'stacked' : 'side'}>
                  <div
                    className="chat-columns"
                    data-split={besideIds.length > 0}
                    onFocusCapture={event => setUsedChat(besideIds.find(id => event.target.closest('.chat-beside')?.getAttribute('data-thread-id') === id) ?? null)}
                  >
                    <div ref={findScope} style={{ display: 'contents' }}>{chatView}</div>
                    {besideIds.map(id => (
                      <App
                        key={id}
                        chat={{
                          threadId: id,
                          beside: {
                            close: () => { setBeside(ids => ids.filter(item => item !== id)); chatField()?.focus({ preventScroll: true }); },
                            popOut: () => void popOut(id).catch(cause => reportError(messageOf(cause))),
                            onUnsaved: besideReporter(id),
                            drag: chatDrag,
                            openFile: file => openFileReference(file, snapshot.threads.find(item => item.id === id)),
                          },
                        }}
                      />
                    ))}
                  </div>
                {(layout.rightPanelOpen || panelLeaving || Boolean(desktop?.state.dockedBrowser)) && (
                  <div className="workspace-tools">
                    {(layout.rightPanelOpen || panelLeaving) && (
                      <WorkspacePanel
                        regionRef={panelRegionRef}
                        fileReveal={fileReveal}
                        onFileRevealHandled={handleFileReveal}
                        excerptComposer={excerptComposerFor(panelThread)}
                        refresh={refresh}
                        snapshot={snapshot}
                        preferredResourceId={focusedResource}
                        threadId={panelThread?.id}
                        preferences={preferences}
                        layout={layout}
                        leaving={panelLeaving && !layout.rightPanelOpen}
                        onLeave={() => setPanelLeaving(false)}
                        setWidth={rightPanelWidth => setLayout(value => ({ ...value, rightPanelWidth }))}
                        resizeBounds={panelBounds}
                        onConnect={() => openProjectConnect({ threadId: panelThread?.id, projectId: panelThread?.projectId })}
                        onOpenBrowser={desktop?.context.surface.kind === 'main' ? () => { void openManualBrowser('').catch(cause => reportError(messageOf(cause))); } : undefined}
                      />
                    )}
                    <DesktopBrowserDock />
                  </div>
                )}
                {/* After the panel: of overlapping title bar areas, Windows follows the last one in the page. */}
                {panelToggle}
              </div>
            </div>
          </div>
          <Toaster dock={dockNode} />
          <TooltipLayer key={layout.sidebarCollapsed ? 'sidebar-collapsed' : 'sidebar-open'} />
          {dialogs}
        </div>
      </WorkspaceProvider>
    </WorkspaceNotificationContext.Provider>
  );
}
