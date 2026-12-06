import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject, type ReactNode, type MouseEvent } from 'react';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  BarChart3,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Download,
  ExternalLink,
  FolderInput,  FileDown,
  FolderPlus,
  GitBranch,
  GitPullRequest,
  ListFilter,
  MoreHorizontal,
  PanelLeftClose,
  PanelRight,
  Pencil,
  Pin,
  BellOff,
  Search,
  Settings2,
  SquarePen,
  X,
} from 'lucide-react';
import {displayThreadTitle} from './thread-title';
import {threadSearchTitleParts} from './thread-search';
import {sidebarSectionSchema,threadNavigationRevision,type ThreadNavigationRow as Thread} from '../../../packages/contracts/shell-read-models';
import type { UiPreferences } from '../../../packages/contracts/preferences';
import type { ShellLayout } from './shell-layout';
import { ariaKeyShortcuts, shortcutKeys } from './keyboard-bindings';
import { MotionRegion } from './task-motion';
import { useUpdateControl } from './UpdateControl';
import { useWorkspace } from './workspace-context';
import { useDesktop } from './desktop-context';
import './sidebar-context.css';
import {ThreadHoverCard} from './thread-hover/ThreadHoverCard';
import {createThreadHoverCache} from './thread-hover/data';
import type {ThreadHoverScope} from './thread-hover/facts';
import {GenMark} from './GenMark';
import {loadPersonalThreadHover,type ThreadHoverPRTarget} from './thread-hover/host';
import { projectColor, threadDragPayload } from './project-colors';
import { ActionMenu } from '../../../packages/ui-shell/ActionMenu';
import { toast } from '../../../packages/ui-shell/Toast';
import { useThreadMove } from './sidebar-thread-move';
import { useThreadReorder, type SidebarSection } from './sidebar-reorder';
import { SectionHeader, SectionNameField, useSidebarSections } from './SidebarSections';
import type { SidebarSectionV1 } from '../../../packages/contracts/sidebar-sections';
import { Modal } from '../../../packages/ui-shell/Modal';import { downloadThreadMarkdown } from './thread-export-api';
import { REORDER_PAUSED, sectionOf } from './sidebar-reorder';
import './sidebar-thread-move.css';

const threadAge = (value: string, now: number) => {
  const date = Date.parse(value);
  if (!Number.isFinite(date)) return 'Unknown';
  const minutes = Math.max(0, Math.floor((now - date) / 60000));
  return minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
};

export const threadStatus = (thread: Thread) =>
  thread.status === 'working'
    ? 'Working'
    : thread.status === 'awaiting_input'
      ? 'Your input'
      : thread.status === 'ready'
        ? 'Ready'
        : thread.status.charAt(0).toUpperCase() + thread.status.slice(1);

export const threadRowLabel = (thread: Thread) =>
  `${displayThreadTitle(thread)} ${threadStatus(thread)}${thread.presentation?.unread ? ' Unread' : ''}${thread.presentation?.pinned ? ' Pinned' : ''}`;

export type SidebarGroups = { pinned: Thread[]; working: Thread[]; settled: Thread[]; remaining: Thread[] };

export const sidebarThreadGroups = (
  matching: Thread[],
  filter: 'all' | 'working' | 'waiting',
  showWorkingSection: boolean,
): SidebarGroups => {
  const visibleMatching = matching.filter(
    item =>
      filter === 'all' ||
      (filter === 'working' && (Boolean(item.runId) || item.status === 'working')) ||
      (filter === 'waiting' && item.status === 'awaiting_input'),
  );
  const pinned = visibleMatching.filter(item => item.presentation?.pinned && !item.presentation?.settled);
  const working = showWorkingSection
    ? visibleMatching.filter(
        item => !pinned.includes(item) && !item.presentation?.settled && (Boolean(item.runId) || item.status === 'working' || item.status === 'awaiting_input'),
      )
    : [];
  const settled = visibleMatching.filter(item => !pinned.includes(item) && !working.includes(item) && item.presentation?.settled);
  const remaining = visibleMatching.filter(item => !pinned.includes(item) && !working.includes(item) && !settled.includes(item));
  return { pinned, working, settled, remaining };
};

export function projectMonogram(name?: string | null): string {
  const cleaned = (name ?? '').trim();
  if (!cleaned) return 'CV';
  const parts = cleaned.split(/[\s._/-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  const word = (parts[0] ?? '').replace(/[^A-Za-z0-9]/g, '');
  if (!word) return 'CV';
  return word.slice(0, 2).toUpperCase();
}

export function orderSidebarProjects(remaining: Thread[], projectGrouping: boolean, projectOrder: UiPreferences['projectOrder']) {
  if (!projectGrouping) return remaining;
  const groups = new Map<string, { rows: Thread[]; earliest: string; latest: string; order: number }>();
  for (const item of remaining) {
    const key = item.projectId ?? item.projectName ?? 'Conversations';
    const order = item.presentation?.order ?? 0;
    const group = groups.get(key);
    if (!group) groups.set(key, { rows: [item], earliest: item.createdAt, latest: item.updatedAt, order });
    else {
      group.rows.push(item);
      if (item.createdAt < group.earliest) group.earliest = item.createdAt;
      if (item.updatedAt > group.latest) group.latest = item.updatedAt;
      if (order < group.order) group.order = order;
    }
  }
  return [...groups.values()].sort((a, b) => projectOrder === 'created'
    ? a.earliest.localeCompare(b.earliest)
    : projectOrder === 'manual' ? a.order - b.order : b.latest.localeCompare(a.latest)
  ).flatMap(group => group.rows);
}

export function ShellSidebar({
  elementRef,
  searchRef,
  mobile,
  open,
  layout,
  preferences,
  matching,
  selectedId,
  loaded,
  creating,
  search,
  setSearch,
  close,
  toggleCollapsed,
  setFolded,
  onRowOrder,
  select,
  create,
  settings,
  presentation,
  rename,
  archive,
  details = {},
  hoverBlocked = false,
  onOpenThreadPR,
  navigation,
  onOpenPullRequests,
  onOpenUsage,
  onPlaceThread,
  detachThread,
  onConnectProject,
  ensureManualOrder,
  pageControls,
  sections,
  sectionCommand,
}: {
  elementRef: RefObject<HTMLElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
  mobile: boolean;
  open: boolean;
  layout: ShellLayout;
  preferences: UiPreferences;
  matching: Thread[];
  pageControls?: ReactNode;
  selectedId?: string;
  loaded: boolean;
  creating: boolean;
  search: string;
  navigation?: ReactNode;
  onOpenPullRequests?: () => void;
  onOpenUsage?: () => void;
  onPlaceThread?: (thread: Thread) => void;
  onConnectProject?: () => void;
  detachNavigation?: () => void;
  detachThread?: (thread: Thread) => void;
  details?: Record<string, { branch?: string; provider?: string }>;
  hoverBlocked?: boolean;
  onOpenThreadPR?: (target:ThreadHoverPRTarget,scope:ThreadHoverScope)=>void;
  setSearch: (value: string) => void;
  close: () => void;
  toggleCollapsed: (event: MouseEvent<HTMLButtonElement>) => void;
  setFolded: (key: string, folded: boolean) => void;
  /** Reports the visible thread rows in render order (pinned -> working -> flat -> settled, fold/cap aware) for the keyboard switcher. */
  onRowOrder?: (ids: string[]) => void;
  select: (id: string) => void;
  create: () => void;
  settings: () => void;
  presentation: (thread: Thread, value: NonNullable<Thread['presentation']>) => Promise<boolean>;
  rename: (thread: Thread) => void;
  archive: (id: string) => void;
  /** Switch sidebar ordering to manual so a drag reorder becomes visible; resolves true when it changed. */
  ensureManualOrder?: () => Promise<boolean>;
  /** User sidebar sections; undefined when the host flag is off (baseline sidebar). */
  sections?: SidebarSectionV1[];
  sectionCommand?: (type: string, payload: Record<string, unknown>) => Promise<unknown>;
}) {
  const workspace = useWorkspace();
  const desktop = useDesktop();
  const canExportThreads = desktop?.context.surface.kind !== 'navigation';
  const [hoverCache]=useState(createThreadHoverCache<ThreadHoverPRTarget>);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [sectionMenuId, setSectionMenuId] = useState<string | null>(null);
  const [moveMenuId, setMoveMenuId] = useState<string | null>(null);
  const [editingSection, setEditingSection] = useState<string | 'new' | null>(null);
  const newSectionSource = useRef<string | undefined>(undefined);
  const sectionSavePending = useRef(false);
  const [keyboardSectionFocus, setKeyboardSectionFocus] = useState<{ id: string; source: HTMLButtonElement; list: SidebarSection } | null>(null);
  const [sectionNameError, setSectionNameError] = useState('');
  const [deletingSection, setDeletingSection] = useState<SidebarSectionV1 | null>(null);
  const [removingSection, setRemovingSection] = useState<string | null>(null);
  const [appMenuOpen,setAppMenuOpen]=useState(false),update=useUpdateControl();
  const menuFocusInside = useRef(false);
  const [filter, setFilter] = useState<'all' | 'working' | 'waiting'>('all');
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [reorderNotice, setReorderNotice] = useState<string | undefined>();
  const reorderNoticeFrame = useRef<number>(0);
  const announceReorder = (message: string) => {
    cancelAnimationFrame(reorderNoticeFrame.current);
    setReorderNotice('');
    reorderNoticeFrame.current = requestAnimationFrame(() => setReorderNotice(message));
  };
  useEffect(() => {
    setReorderNotice(undefined);
    return () => cancelAnimationFrame(reorderNoticeFrame.current);
  }, [search, filter]);
  const [showAllSettled, setShowAllSettled] = useState(false);
  const [activeThreadIndex, setActiveThreadIndex] = useState<number | null>(null);
  const [focusedThreadId, setFocusedThreadId] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const navRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setActiveThreadIndex(null);
  }, [search, filter, showAllSettled, layout.folded]);
  const threadMove = useThreadMove(elementRef, matching,
    !mobile && !layout.sidebarCollapsed,
    JSON.stringify([search, filter, showAllSettled, layout.folded, preferences.projectGrouping, preferences.showWorkingSection]));

  useEffect(() => {
    let timer: number | undefined;
    const syncClock = () => {
      window.clearInterval(timer);
      if (document.hidden) return;
      setNow(Date.now());
      timer = window.setInterval(() => setNow(Date.now()), 60_000);
    };
    syncClock();
    document.addEventListener('visibilitychange', syncClock);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', syncClock);
    };
  }, []);

  const visibleMatching = matching.filter(
    item =>
      filter === 'all' ||
      (filter === 'working' && (Boolean(item.runId) || item.status === 'working')) ||
      (filter === 'waiting' && item.status === 'awaiting_input'),
  );

  useEffect(() => {
    if ((mobile && !open) || (!mobile && layout.sidebarCollapsed)) { setMenuId(null); setFilterMenuOpen(false); }
  }, [mobile, open, layout.sidebarCollapsed]);

  useEffect(() => {
    if (!menuId) { menuFocusInside.current = false; return; }
    const document = elementRef.current?.ownerDocument ?? window.document;
    const update = () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest('.ui-control-popup[role="menu"]')) menuFocusInside.current = true;
    };
    update();
    document.addEventListener('focusin', update);
    return () => document.removeEventListener('focusin', update);
  }, [menuId, elementRef]);

  const { pinned, working, settled, remaining } = sidebarThreadGroups(matching, filter, preferences.showWorkingSection);
  const sectionRows = useSidebarSections(sections, remaining, preferences.showWorkingSection);
  const inSection = new Set([...sectionRows.values()].flat().map(item => item.id));
  const flatRemaining = remaining.filter(item => !inSection.has(item.id));
  const sectionIds = sections ? new Set(sections.map(section => section.id)) : undefined;


  const orderedRemaining = orderSidebarProjects(flatRemaining, preferences.projectGrouping, preferences.projectOrder);
  const settledFolded = layout.folded['settled'] ?? false;
  const visibleSettled = showAllSettled ? settled : settled.slice(0, 6);
  const sectionNavigable = (sections ?? []).flatMap(section => {
    const key: SidebarSection = `section:${section.id}`;
    return layout.folded[key] ? [] : (sectionRows.get(section.id) ?? []);
  });
  const navigableThreads = [
    ...(layout.folded.pinned ? [] : pinned),
    ...(layout.folded.working ? [] : working),
    ...sectionNavigable,
    ...orderedRemaining,
    ...(settledFolded ? [] : visibleSettled),
  ];
  const navigableIndexes = new Map(navigableThreads.map((item, index) => [item.id, index]));
  const fallbackThreadIndex = selectedId ? navigableIndexes.get(selectedId) ?? 0 : 0;
  const rovingThreadIndex = navigableThreads.length ? Math.min(activeThreadIndex ?? fallbackThreadIndex, navigableThreads.length - 1) : 0;
  const focusThreadRow = (index: number) => {
    const item = navigableThreads[index];
    if (!item) return;
    setActiveThreadIndex(index);
    const element = navRef.current?.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(item.id)}"] .thread-item`);
    element?.focus();
    element?.scrollIntoView({ block: 'nearest' });
  };
  useLayoutEffect(() => {
    if (!keyboardSectionFocus) return;
    const { id, source, list } = keyboardSectionFocus;
    const document = source.ownerDocument, active = document.activeElement;
    if (!matching.some(item => item.id === id) || (active !== source && (active !== document.body || source.isConnected))) {
      setKeyboardSectionFocus(null);
      return;
    }
    const index = navigableIndexes.get(id);
    const destination = navRef.current?.querySelector(`[data-thread-list="${CSS.escape(list)}"] [data-thread-id="${CSS.escape(id)}"]`);
    if (index === undefined || !destination) return;
    focusThreadRow(index);
    setKeyboardSectionFocus(null);
  });
  // The switcher's positional slots follow exactly the row order the sidebar renders.
  const rowOrderKey = navigableThreads.map(item => item.id).join(',');
  const onRowOrderRef = useRef(onRowOrder); onRowOrderRef.current = onRowOrder;
  useLayoutEffect(() => {
    onRowOrderRef.current?.(navigableThreads.map(item => item.id));
    // rowOrderKey captures every input to the reported order; layout effects
    // publish it before the next keyboard input can observe a stale filter/fold.
  }, [rowOrderKey, settledFolded]);
  const locked = search.trim().length > 0 || filter !== 'all';
  const searchStatus = loaded && !visibleMatching.length
    ? (search ? (filter === 'all' ? 'No matching threads.' : `No matching ${filter} threads.`) : filter === 'working' ? 'No working threads right now.' : filter === 'waiting' ? 'No threads waiting for your input.' : 'Your threads will appear here.')
    : search.trim() ? `${visibleMatching.length} matching ${visibleMatching.length === 1 ? 'thread' : 'threads'}`
    : filter === 'all' ? 'Showing all threads' : `Showing ${filter} threads`;
  const reorderPauseId = useId();
  const rowShortcuts = ariaKeyShortcuts([
    ...(onPlaceThread ? ['thread-place' as const] : []),
    ...(locked ? [] : ['thread-reorder-up', 'thread-reorder-down'] as const),
    ...(!locked && sectionIds ? ['thread-move-section-up', 'thread-move-section-down'] as const : []),
  ]);

  // Removed rows keep a data-leaving ghost mounted at their old slot until
  // ui-item-out finishes — the same cache/ghost contract as resource-chip.
  const renderedRows = useRef(new Map<string, { row: Thread; section: SidebarSection; index: number }>());
  const [leavingRows, setLeavingRows] = useState<ReadonlySet<string>>(() => new Set());
  const finishLeaving = (id: string) => {
    renderedRows.current.delete(id);
    setLeavingRows(previous => {
      if (!previous.has(id)) return previous;
      const next = new Set(previous);
      next.delete(id);
      return next;
    });
  };
  const rowCache = renderedRows.current;
  pinned.forEach((item, index) => rowCache.set(item.id, { row: item, section: 'pinned', index }));
  working.forEach((item, index) => rowCache.set(item.id, { row: item, section: 'working', index }));
  for (const [sectionId, rows] of sectionRows) {
    rows.forEach((item, index) => rowCache.set(item.id, { row: item, section: `section:${sectionId}`, index }));
  }
  orderedRemaining.forEach((item, index) => rowCache.set(item.id, { row: item, section: 'flat', index }));
  visibleSettled.forEach((item, index) => rowCache.set(item.id, { row: item, section: 'settled', index }));
  const present = new Set(matching.map(item => item.id));
  const gone = [...rowCache.keys()].filter(id => !present.has(id) && !leavingRows.has(id));
  const restored = [...leavingRows].filter(id => present.has(id));
  if (gone.length || restored.length) {
    // A wholesale list swap (project switch, snapshot restore) is not a row
    // removal — drop the cache silently instead of replaying mass exits.
    const swap = gone.length === rowCache.size && gone.length > 4;
    if (swap) for (const id of gone) rowCache.delete(id);
    setLeavingRows(previous => {
      const next = new Set(previous);
      if (!swap) for (const id of gone) next.add(id);
      for (const id of restored) next.delete(id);
      return next;
    });
  }
  useEffect(() => {
    if (!leavingRows.size) return;
    // Ghost rows clear on animationend; this only covers motion-disabled runs
    // where no animation event ever fires.
    const timers = [...leavingRows].map(id => window.setTimeout(() => finishLeaving(id), 400));
    return () => timers.forEach(timer => clearTimeout(timer));
  }, [leavingRows]);
  const reorder = useThreadReorder(navRef, {
    // Ordering needs every settled row; only rendering stops at six.
    lists: () => ({ pinned, working, ...(sections ? Object.fromEntries(sections.map(section => [`section:${section.id}`, sectionRows.get(section.id) ?? []])) : {}), flat: orderedRemaining, settled }),
    sectionIds: sectionIds ? () => sectionIds : undefined,
    expand: list => { if (list.startsWith('section:')) setFolded(list, false); },
    locked: () => locked,
    showWorking: preferences.showWorkingSection,
    // Grouped runs are contiguous, so a drop can only land inside the row's own project.
    groupKey: preferences.projectGrouping ? (item: Thread) => item.projectId ?? item.projectName ?? 'Conversations' : undefined,
    presentation,
    ensureManualOrder: preferences.projectOrder === 'manual' ? undefined : ensureManualOrder,
    prepareMove: (id, order, viaPointer) => threadMove.prepare(id, order, viaPointer),
    toast,
    onReorderOutcome: outcome => {
      let message: string;
      switch (outcome.kind) {
        case 'moved':
          message = `Moved “${displayThreadTitle(outcome.item)}” to position ${outcome.position} of ${outcome.total}`;
          break;
        case 'section-moved': {
          const sectionName = sections?.find(section => `section:${section.id}` === outcome.list)?.name;
          message = sectionMoveNotice(outcome.item, sectionName);
          setKeyboardSectionFocus({ id: outcome.item.id, source: outcome.source, list: outcome.list });
          break;
        }
        case 'boundary':
          message = outcome.direction < 0 ? 'Already at the top' : 'Already at the bottom';
          break;
        case 'grouping':
          message = `Cannot move ${outcome.item.title} outside its section`;
          break;
        case 'failed':
          message = `Could not move ${outcome.item.title}`;
          break;
        case 'cancelled':
          message = 'Reorder cancelled';
          break;
        case 'locked':
          message = REORDER_PAUSED;
          break;
      }
      announceReorder(message);
    },
  });

  const runSection = async (type: string, payload: Record<string, unknown>): Promise<unknown> => {
    try { return await sectionCommand?.(type, payload); }
    catch (cause) { const message = cause instanceof Error ? cause.message : 'Section change could not save.'; toast(message, { tone: 'error' }); return Promise.reject(cause); }
  };
  const startNewSection = (item?: Thread) => {
    if (sectionSavePending.current) return;
    newSectionSource.current = item?.id;
    setEditingSection('new');
    setSectionNameError('');
  };
  const submitSectionName = async (name: string, sectionId?: string) => {
    if (sectionSavePending.current) return;
    const trimmed = name.trim();
    if (!trimmed) { setSectionNameError('Enter a name'); return; }
    if (sections?.some(section => section.id !== sectionId && section.name.toLowerCase() === trimmed.toLowerCase())) { setSectionNameError(`A section named \u201C${trimmed}\u201D already exists`); return; }
    sectionSavePending.current = true;
    try {
      if (sectionId) await runSection('sidebar.section.rename', { sectionId, name: trimmed });
      else {
        const sourceId = newSectionSource.current;
        const result = await runSection('sidebar.section.create', { name: trimmed });
        if (sourceId) {
          const section = sidebarSectionSchema.safeParse(result);
          const item = matchingRef.current.find(row => row.id === sourceId);
          if (item && section.success) await moveToSection(item, section.data);
          else toast('Section created, but the thread could not move.', { tone: 'error' });
        }
      }
      setEditingSection(null);
      setSectionNameError('');
    } catch { setSectionNameError('Section name could not save.'); }
    finally { sectionSavePending.current = false; }
  };
  const moveSection = async (section: SidebarSectionV1, delta: -1 | 1) => {
    if (!sections) return;
    const ordered = [...sections].sort((a, b) => a.order - b.order);
    const from = ordered.findIndex(item => item.id === section.id), to = from + delta;
    if (to < 0 || to >= ordered.length) return;
    const others = ordered.filter(item => item.id !== section.id);
    const b = to > 0 ? others[to - 1]!.order : null, a = to < others.length ? others[to]!.order : null;
    const order = b === null ? (a ?? 0) - 1 : a === null ? b + 1 : (a - b > 1e-9 ? (a + b) / 2 : null);
    if (order !== null) { await runSection('sidebar.section.move', { sectionId: section.id, order }).catch(() => {}); return; }
    // No gap: dense rewrite, one command per section, matching thread rebalance.
    for (const [index, item] of [...others.slice(0, to), section, ...others.slice(to)].entries()) {
      if (item.order !== index + 1) await runSection('sidebar.section.move', { sectionId: item.id, order: index + 1 }).catch(() => {});
    }
  };
  const deleteSection = async (section: SidebarSectionV1, confirmed: boolean) => {
    const members = sectionRows.get(section.id) ?? [];
    if (members.length && !confirmed) { setDeletingSection(section); return; }
    setDeletingSection(null);
    setRemovingSection(section.id);
    await new Promise(resolve => setTimeout(resolve, 150));
    try {
      await runSection('sidebar.section.delete', { sectionId: section.id });
      setRemovingSection(null);
      toast('Section deleted', { action: { label: 'Undo', onClick: () => void runSection('sidebar.section.restore', { section }).catch(() => {}) } });
    } catch { /* toasted */ }
  };
  const sectionMoveNotice = (item: Thread, sectionName?: string) => `Moved “${displayThreadTitle(item)}” to ${sectionName ?? 'your thread list'}`;
  const moveToSection = async (item: Thread, section: SidebarSectionV1 | null) => {
    try {
      if (await presentation(item, section ? { pinned: false, settled: false, sectionId: section.id } : { pinned: false, sectionId: null })) {
        announceReorder(sectionMoveNotice(item, section?.name));
      }
    } catch (cause) { toast(cause instanceof Error ? cause.message : 'Thread could not move.', { tone: 'error' }); }
  };


  const restoreMovedRowFocus = (item: Thread, settledNext: boolean) => {
    const document = elementRef.current?.ownerDocument ?? window.document;
    const root = elementRef.current ?? document;
    const target = () => settledNext && settledFolded
      ? root.querySelector<HTMLElement>('.thread-group-settled h2 button')
      : root.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(item.id)}"] .thread-item`);
    const focus = () => {
      const element = target();
      if (!element?.isConnected) return false;
      element.focus();
      return document.activeElement === element;
    };
    const win = document.defaultView;
    win?.requestAnimationFrame(() => { if (!focus()) win.requestAnimationFrame(focus); });
  };

  const matchingRef = useRef(matching); matchingRef.current = matching;
  const exportBusy = useRef(false);
  const exportThread = (item: Thread) => {
    if (exportBusy.current) return;
    exportBusy.current = true;
    const current = () => matchingRef.current.some(row => row.id === item.id);
    void downloadThreadMarkdown({id: item.id, title: item.title}, current).then(result => {
      if (!current()) return;
      if (result.status === 'cancelled') toast('Export cancelled.');
      else toast(result.status === 'saved' ? `Exported "${item.title}" to ${result.filename}` : `Downloaded "${item.title}" as Markdown`);
    }).catch(cause => { if (current()) toast(cause instanceof Error ? cause.message : 'The thread could not be exported.', {tone: 'error'}); })
      .finally(() => { exportBusy.current = false; });
  };

  const renderMenu = (item: Thread) => {
    const reorderRows = ({ pinned, working, ...(sections ? Object.fromEntries(sections.map(section => [`section:${section.id}`, sectionRows.get(section.id) ?? []])) : {}), flat: orderedRemaining, settled } as Record<string, Thread[]>)[sectionOf(item, preferences.showWorkingSection)] ?? [];
    const reorderIndex = reorderRows.findIndex(row => row.id === item.id);
    const reorderDisabledTitle = search.trim()
      ? 'Reordering is paused while searching'
      : filter !== 'all' ? REORDER_PAUSED : undefined;
    return <span className="sidebar-thread-menu-button" {...threadMove.menuEvents}>
      <ActionMenu label={`Options for ${displayThreadTitle(item)}`} icon={<MoreHorizontal size={14} aria-hidden="true" />} iconOnly
        open={menuId === item.id} onOpenChange={open => setMenuId(open ? item.id : null)} menuClassName="sidebar-thread-options"
        triggerTabIndex={focusedThreadId === item.id ? 0 : -1}
        items={[
          ...(onPlaceThread ? [{id: 'place', label: 'Place in workspace', icon: <PanelRight size={13} aria-hidden="true" />, shortcut: shortcutKeys('Alt+Enter'), onSelect: () => onPlaceThread(item)}] : []),
          ...(detachThread ? [{id: 'detach', label: 'Detach thread', icon: <ExternalLink size={13} />, onSelect: () => detachThread(item)}] : []),
          {id: 'rename', label: 'Rename thread', icon: <Pencil size={13} aria-hidden="true" />, onSelect: () => rename(item)},
          {id: 'move-up', label: 'Move up', icon: <ArrowUp size={13} aria-hidden="true" />, shortcut: 'Alt+↑', disabled: locked || reorderIndex <= 0,
            title: locked ? reorderDisabledTitle : undefined, onSelect: () => { reorder.move(item, -1); }},
          {id: 'move-down', label: 'Move down', icon: <ArrowDown size={13} aria-hidden="true" />, shortcut: 'Alt+↓', disabled: locked || reorderIndex < 0 || reorderIndex === reorderRows.length - 1,
            title: locked ? reorderDisabledTitle : undefined, onSelect: () => { reorder.move(item, 1); }},
          {id: 'pin', label: item.presentation?.pinned ? 'Unpin thread' : 'Pin thread', icon: <Pin size={13} />,
            onSelect: () => presentation(item, {pinned: !item.presentation?.pinned})},
          {id: 'mute-completions', label: 'Mute completion alerts', icon: <BellOff size={13} />, checked: item.presentation?.completionAlertsMuted === true,
            title: 'Silence future completion banners and sounds. Failures and requests still follow notification settings.',
            onSelect: async () => { const next = !(item.presentation?.completionAlertsMuted === true); try { if (await presentation(item, {completionAlertsMuted: next})) toast(next ? `Future completion alerts muted for “${displayThreadTitle(item)}”. Failures and requests still follow notification settings.` : `Completion alerts unmuted for “${displayThreadTitle(item)}”. Earlier completions will not replay.`, {durationMs: 6000}); } catch { toast('Could not save completion alert preference. Try again.', {tone: 'error'}); } }},
          {id: 'unread', label: item.presentation?.unread ? 'Mark as read' : 'Mark as unread', icon: <Circle size={13} />,
            onSelect: () => presentation(item, {unread: !item.presentation?.unread})},
          ...(canExportThreads ? [{id: 'export', label: 'Export as Markdown…', icon: <FileDown size={13} />, onSelect: () => exportThread(item)}] : []),
          {id: 'settle', label: item.presentation?.settled ? 'Return to inbox' : 'Settle thread', icon: <Check size={13} />,
            onSelect: async () => { const next = !item.presentation?.settled, restoreFocus = menuFocusInside.current; try { if (await presentation(item, {settled: next})) { toast(next ? `"${displayThreadTitle(item)}" settled. Find it under Settled` : `"${displayThreadTitle(item)}" returned to your threads`); if (restoreFocus) restoreMovedRowFocus(item, next); } } catch (cause) { toast(cause instanceof Error ? cause.message : 'Thread presentation could not save.', {tone: 'error'}); } }},
          {id: 'archive', label: 'Archive thread', icon: <Archive size={13} />, disabled: Boolean(item.runId),
            title: item.runId ? 'Stop the task before archiving.' : undefined, onSelect: () => archive(item.id)},
        ]}/>
      {sections && sections.length > 0 && (
        <ActionMenu label={`Move ${item.title} to a section`} icon={<FolderInput size={13} aria-hidden="true" />} iconOnly
          open={moveMenuId === item.id} onOpenChange={open => setMoveMenuId(open ? item.id : null)}
          items={[
            ...sections.map(section => ({ id: `to-${section.id}`, label: section.name, disabled: item.presentation?.sectionId === section.id, onSelect: () => void moveToSection(item, section) })),
            { id: 'new-section', label: 'New section\u2026', onSelect: () => startNewSection(item) },
            ...(item.presentation?.sectionId ? [{ id: 'remove-section', label: 'Remove from section', onSelect: () => void moveToSection(item, null) }] : []),
          ]}/>
      )}
    </span>;
  };

  const row = (item: Thread, compactSettled = false, leavingGhost = false) => {
    const branch = details[item.id]?.branch;
    const isWorking = Boolean(item.runId) || item.status === 'working';
    const showStatus = Boolean(item.runId) || item.status !== 'ready';
    const copy=item.kind==='side'||item.kind==='delegate'?null:item.workspaceId??null;
    const scope:ThreadHoverScope={authority:{kind:'local'},threadId:item.id,projectId:item.projectId??null,workingCopyId:copy,revision:item.threadRevision??threadNavigationRevision(item)};


    return (
      <div
        key={leavingGhost ? `leaving-${item.id}` : item.id}
        data-thread-id={item.id}
        data-leaving={leavingGhost || undefined}
        aria-hidden={leavingGhost || undefined}
        inert={leavingGhost || undefined}
        onAnimationEnd={leavingGhost ? event => { if (event.target === event.currentTarget) finishLeaving(item.id); } : undefined}
        data-reorder-locked={locked || undefined}
        title={locked ? REORDER_PAUSED : undefined}
        className={`sidebar-thread-row ${compactSettled ? 'sidebar-settled-row' : ''} ${item.id === selectedId ? 'active' : ''} ${item.kind === 'delegate' ? 'sidebar-delegate' : ''} ${reorder.dragging?.id === item.id ? 'sidebar-drag-source' : ''}`}
        style={{ '--project-color': projectColor({ kind: 'local' }, item.projectId, preferences.projectColors) } as CSSProperties}
        onFocus={() => setFocusedThreadId(item.id)}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusedThreadId(null); }}
      >
        <ThreadHoverCard facts={{scope,title:displayThreadTitle(item),project:item.projectName?{name:item.projectName,monogram:projectMonogram(item.projectName)}:undefined,model:item.modelId??undefined,reasoning:item.thinkingLevel??undefined,activity:threadStatus(item),lastActivity:{label:threadAge(item.updatedAt, now),at:item.updatedAt},parent:item.parentThreadId?{threadId:item.parentThreadId,title:displayThreadTitle(matching.find(parent=>parent.id===item.parentThreadId), '')||undefined}:undefined}}
          cache={hoverCache} loadFacts={copy&&scope.projectId?loadPersonalThreadHover:undefined} projectColors={preferences.projectColors} onOpenPR={onOpenThreadPR} preferredSide="right"
          blocked={hoverBlocked||Boolean(menuId)||Boolean(reorder.dragging)||(!mobile&&layout.sidebarCollapsed)||(mobile&&!open)}>{trigger=><button {...trigger}
          type="button"
          className="thread-item"
          data-escape-scope="true"
          draggable={!locked}
          onDragStart={event => {
            if (locked) { event.preventDefault(); return; }
            event.dataTransfer.effectAllowed = 'copyMove';
            event.dataTransfer.setData('application/x-gen-thread', threadDragPayload(item));
            reorder.begin(item);
          }}
          onDragEnd={reorder.end}
          aria-keyshortcuts={rowShortcuts}
          aria-describedby={[locked ? reorderPauseId : '', compactSettled ? '' : `thread-project-${item.id}`].filter(Boolean).join(' ') || undefined}
          onKeyDown={event => {
            if (onPlaceThread && event.altKey && event.key === 'Enter') {
              event.preventDefault();
              onPlaceThread(item);
              return;
            }
            if (!document.querySelector('dialog[open]')) {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                if (!reorder.cancel()) searchRef.current?.focus();
                return;
              }
              if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End')) {
                const index = navigableIndexes.get(item.id);
                if (index !== undefined) {
                  const next = event.key === 'Home' ? 0 : event.key === 'End' ? navigableThreads.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1);
                  if (next >= 0 && next < navigableThreads.length) {
                    event.preventDefault();
                    focusThreadRow(next);
                  }
                }
                return;
              }
            }
            if (reorder.key(item, event)) return;
            trigger.onKeyDown?.(event);
          }}
          aria-label={threadRowLabel(item)}
          aria-current={item.id === selectedId ? 'page' : undefined}
          tabIndex={navigableIndexes.get(item.id) === rovingThreadIndex ? 0 : -1}
          onFocus={event => {
            const index = navigableIndexes.get(item.id);
            if (index !== undefined) setActiveThreadIndex(index);
            trigger.onFocus?.(event);
          }}
          onClick={() => {
            select(item.id);
            setMenuId(null);
          }}
        >
          {compactSettled ? (
            <span className="thread-settled-line">
              <span className="thread-project-monogram" style={{ color: projectColor({ kind: 'local' }, item.projectId, preferences.projectColors) }} aria-hidden="true">
                {projectMonogram(item.projectName)}
              </span>
              <span className="thread-item-title">
                {item.presentation?.unread && <span className="unread-dot" aria-hidden="true" />}
                {item.presentation?.completionAlertsMuted === true && <span className="thread-completion-muted-icon" title="Completion alerts muted"><BellOff size={12} aria-hidden="true" /><span className="sr-only">Completion alerts muted</span></span>}
                <span className="thread-item-title-text">{threadSearchTitleParts(displayThreadTitle(item), search).map((part, index) => part.marked ? <mark key={index} className="thread-search-hit">{part.text}</mark> : part.text)}</span>
              </span>
              <span className="thread-item-meta" data-thread-state={item.runId ? 'working' : item.status}>
                {isWorking && <span className="thread-run-badge" aria-hidden="true" />}
                <time dateTime={item.updatedAt}>{threadAge(item.updatedAt, now)}</time>
              </span>
            </span>
          ) : (
            <>
              <span className="thread-item-context">
                <span className="thread-project-badge" style={{ '--project-color': projectColor({ kind: 'local' }, item.projectId, preferences.projectColors) } as CSSProperties} aria-hidden="true">
                  {projectMonogram(item.projectName || 'Personal')}
                </span>
                <span className="thread-project-label" id={`thread-project-${item.id}`}>{item.projectName || 'Personal'}</span>
                <span className="thread-item-meta" data-thread-state={item.runId ? 'working' : item.status}>
                  {showStatus && (
                    <span className="thread-item-status" title={item.runId ? 'Working' : threadStatus(item)}>
                      {isWorking ? (
                        <span className="thread-run-badge" aria-hidden="true" />
                      ) : item.status === 'awaiting_input' ? (
                        <span className="pending-dot" aria-hidden="true" />
                      ) : <span className="thread-item-status-label">{threadStatus(item)}</span>}
                    </span>
                  )}
                  <time dateTime={item.updatedAt}>{threadAge(item.updatedAt, now)}</time>
                </span>
              </span>
              <span className="thread-item-title">
                {item.presentation?.unread && <span className="unread-dot" aria-hidden="true" />}
                <span className="thread-item-title-text">{threadSearchTitleParts(displayThreadTitle(item), search).map((part, index) => part.marked ? <mark key={index} className="thread-search-hit">{part.text}</mark> : part.text)}</span>
                {item.presentation?.completionAlertsMuted === true && <span className="thread-completion-muted-icon" title="Completion alerts muted"><BellOff size={12} aria-hidden="true" /><span className="sr-only">Completion alerts muted</span></span>}
                {item.presentation?.pinned && <span className="thread-pin-badge"><Pin size={11} aria-hidden="true" /></span>}
              </span>
              {(branch || item.kind === 'delegate') && (
                <span className="thread-item-submeta">
                  {branch && (
                    <span className="thread-branch-meta">
                      <GitBranch size={11} aria-hidden="true" />
                      <span>{branch}</span>
                    </span>
                  )}
                  {item.kind === 'delegate' && <span className="thread-item-kind">Subagent</span>}
                </span>
              )}
            </>
          )}
          <span className="sr-only thread-item-state">{threadStatus(item)}</span>
        </button>}</ThreadHoverCard>
        <span className="sidebar-thread-actions">
          <button type="button" className="sidebar-row-action" aria-label={`Archive ${displayThreadTitle(item)}`}
            title={item.runId ? 'Stop the task before archiving.' : 'Archive'}
            disabled={Boolean(item.runId)}
            tabIndex={focusedThreadId === item.id ? 0 : -1}
            onClick={() => archive(item.id)}>
            <Archive size={13} aria-hidden="true" />
          </button>
          {renderMenu(item)}
        </span>
      </div>
    );
  };

  // Real rows plus leaving ghosts spliced back near their rendered index.
  const mergedRows = (items: Thread[], section: SidebarSection, compact = false) => {
    const children: ReactNode[] = items.map(item => row(item, compact));
    for (const id of leavingRows) {
      const entry = renderedRows.current.get(id);
      if (entry && entry.section === section && !present.has(id)) {
        children.splice(Math.min(entry.index, children.length), 0, row(entry.row, compact, true));
      }
    }
    return children;
  };

  const group = (key: 'pinned' | 'working', label: string, items: Thread[], opts: { list?: SidebarSection; keepVisible?: boolean; empty?: ReactNode } = {}) => {
    const children = mergedRows(items, key);
    if (!items.length && !children.length && !opts.keepVisible) return null;
    const folded = layout.folded[key] ?? false;
    return (
      <section key={key} className={`thread-group thread-group-${key}`} data-thread-list={opts.list}>
        <h2>
          <button
            type="button"
            aria-expanded={!folded}
            onClick={() => {
              setMenuId(null);
              setFolded(key, !folded);
            }}
          >
            <ChevronRight size={11} />
            <span>{label}</span>
            <small>{items.length}</small>
          </button>
        </h2>
        <MotionRegion open={!folded} animate={preferences.panelAnimations && preferences.motionDuration > 0} className="thread-group-content">
          {children}
          {!items.length && !children.length ? opts.empty ?? null : null}
        </MotionRegion>
      </section>
    );
  };

  const flatRows = mergedRows(orderedRemaining, 'flat');
  const settledRows = mergedRows(visibleSettled, 'settled', true);

  return (
    <aside
      ref={elementRef}
      inert={(mobile && !open) || (!mobile && layout.sidebarCollapsed)}
      className={`sidebar ${open ? 'sidebar-open' : ''}`}
      aria-label="Thread navigation"
      data-dragging={reorder.dragging ? 'true' : undefined}
    >
      <div className="brand-row">
        <span className="brand-mark">
          <GenMark />
        </span>
        <strong>Gen V1</strong>
        <span className="sidebar-app-actions">
          <ActionMenu label="App controls" icon={<Settings2 size={16}/>} iconOnly open={appMenuOpen} onOpenChange={setAppMenuOpen} items={[
            {id:'settings',label:'Settings',accessibleLabel:'Settings',shortcut:shortcutKeys(preferences.keybindings.openSettings),onSelect:settings},
            {id:'pull-requests',label:'Pull requests',icon:<GitPullRequest size={15}/>,onSelect:onOpenPullRequests??(()=>workspace.setActiveTab('linked-pull-requests'))},
            {id:'usage',label:'Usage',icon:<BarChart3 size={15}/>,onSelect:onOpenUsage??(()=>workspace.setActiveTab('usage'))},
            {id:'updates',label:update.ready?'Restart to update':'Check for updates',icon:<Download size={15}/>,title:update.message,disabled:update.disabled,onSelect:()=>void update.run()},
          ]}/>
          {update.available&&<span className="sidebar-update-dot" role="status" aria-label="Update available"/>}
        </span>
        <button
          type="button"
          className="icon-button sidebar-close"
          aria-label={mobile ? 'Close navigation' : 'Collapse sidebar'}
          title={mobile ? 'Close navigation' : `Collapse sidebar (${shortcutKeys(preferences.keybindings.toggleSidebar)})`}
          aria-keyshortcuts={ariaKeyShortcuts(['toggle-sidebar'], preferences.keybindings)}
          aria-expanded={mobile ? open : !layout.sidebarCollapsed}
          aria-controls="threads-nav"
          onClick={mobile ? close : toggleCollapsed}
        >
          <PanelLeftClose size={16} />
        </button>
      </div>
      <div className="navigation-actions">
        <div className="search-field">
          <Search size={13} />
          <input
            ref={searchRef}
            data-escape-scope="true"
            aria-label="Search threads"
            title={`Search threads (${shortcutKeys(preferences.keybindings.search)})`}
            aria-keyshortcuts={ariaKeyShortcuts(['search'], preferences.keybindings)}
            placeholder="Search"
            value={search}
            onChange={event => setSearch(event.target.value)}
            onKeyDown={event => {
              if (document.querySelector('dialog[open]')) return;
              if (!event.altKey && !event.ctrlKey && !event.metaKey && event.key === 'Enter') {
                const first = navigableThreads[0];
                if (first) {
                  event.preventDefault();
                  select(first.id);
                  setMenuId(null);
                }
                return;
              }
              if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                if (!navigableThreads.length) return;
                event.preventDefault();
                focusThreadRow(event.key === 'ArrowDown' ? 0 : navigableThreads.length - 1);
                return;
              }
              if (event.key !== 'Escape') return;
              event.stopPropagation();
              if (search) setSearch('');
              else if (mobile) close();
              else event.currentTarget.blur();
            }}
          />
          {search.length > 0 && (
            <button
              type="button"
              className="icon-button sidebar-search-clear"
              aria-label="Clear search"
              onClick={() => { setSearch(''); searchRef.current?.focus(); }}
            >
              <X size={12} />
            </button>
          )}
        </div>
        <ActionMenu
          label="Filter threads"
          title={`Filter threads: currently ${filter}`}
          icon={<ListFilter size={15} aria-hidden="true" />}
          iconOnly
          open={filterMenuOpen}
          onOpenChange={setFilterMenuOpen}
          triggerClassName={`icon-button sidebar-action-btn sidebar-filter ${filter !== 'all' ? 'selected' : ''}`}
          menuClassName="sidebar-filter-menu"
          menuWidth={160}
          items={([
            ['all', 'All threads'],
            ['working', 'Working'],
            ['waiting', 'Waiting for input'],
          ] as const).map(([id, label]) => ({
            id,
            label,
            radio: true,
            checkStart: true,
            checked: filter === id,
            onSelect: () => setFilter(id),
          }))}
        />
        {onConnectProject && (
          <button
            type="button"
            className="icon-button sidebar-action-btn"
            aria-label="Connect project"
            title="Connect project"
            onClick={onConnectProject}
          >
            <FolderPlus size={15} />
          </button>
        )}
        <button
          type="button"
          className="icon-button sidebar-action-btn new-thread"
          aria-label="New thread"
          title={`New thread (${shortcutKeys(preferences.keybindings.newThread)})`}
          aria-keyshortcuts={ariaKeyShortcuts(['new-thread'], preferences.keybindings)}
          onClick={create}
          disabled={!loaded || creating}
        >
          <SquarePen size={15} />
        </button>
      </div>
      {locked && <span id={reorderPauseId} className="sr-only">{REORDER_PAUSED}</span>}
      {/* Persistent live region: announcements must update an existing
          element — mounting a status region is missed by some screen readers. */}
      <div className="sr-only" role="status" aria-atomic="true">
        {reorderNotice ?? searchStatus}
      </div>
      <div className="sidebar-search-meta" aria-hidden="true">{locked ? `${searchStatus} · Reordering paused` : searchStatus}</div>
      {filter !== 'all' && (
        <div className="sidebar-filter-chip">
          <span>Showing {filter} threads</span>
          <button type="button" className="icon-button" aria-label="Clear thread filter" title="Show all threads" onClick={() => setFilter('all')}><X size={12} /></button>
        </div>
      )}
      <nav id="threads-nav" className="thread-list" aria-label="Threads" tabIndex={navigableThreads.length === 0 ? 0 : undefined} ref={navRef}>
        {group('pinned', 'Pinned', pinned, {
          list: 'pinned',
          keepVisible: !locked,
          empty: <div className="sidebar-pinned-empty" role="note">Pin a thread from its ⋯ menu, or drag it here.</div>,
        })}
        {group('working', 'Working', working, { list: 'working' })}
        {sections && sections.map((section, index) => {
          const list: SidebarSection = `section:${section.id}`;
          const rows = sectionRows.get(section.id) ?? [];
          if (locked && !rows.length) return null;
          const children = mergedRows(rows, list);
          const folded = layout.folded[list] ?? false;
          return (
            <section key={section.id} className="thread-group thread-group-section" data-thread-list={list} data-removing={removingSection === section.id ? '' : undefined} data-drop-target={reorder.dropTargetList === list ? '' : undefined}>
              <div className="sidebar-section-inner">
              <SectionHeader
                section={section} count={rows.length} expanded={!folded}
                menuOpen={sectionMenuId === section.id} onMenuOpenChange={next => setSectionMenuId(next ? section.id : null)}
                onToggle={() => setFolded(list, !folded)}
                onRename={() => { setEditingSection(section.id); setSectionNameError(''); }}
                onMove={delta => void moveSection(section, delta)}
                onDelete={() => void deleteSection(section, false)}
                canMoveUp={!locked && index > 0} canMoveDown={!locked && index < sections.length - 1}
                editing={editingSection === section.id} nameError={sectionNameError}
                onSubmitName={name => void submitSectionName(name, section.id)}
                onCancelName={() => { setEditingSection(null); setSectionNameError(''); }}
              />
              <MotionRegion open={!folded} animate={preferences.panelAnimations && preferences.motionDuration > 0} className="thread-group-content">
                {children}
                {!children.length && !locked && <div className="sidebar-pinned-empty">Drag threads here.</div>}
              </MotionRegion>
              </div>
            </section>
          );
        })}
        {sections && !locked && (
          editingSection === 'new'
            ? <SectionNameField initial="New section" error={sectionNameError} onCommit={name => void submitSectionName(name)} onCancel={() => { setEditingSection(null); setSectionNameError(''); }} />
            : <button type="button" className="sidebar-new-section" onClick={() => startNewSection()}><FolderPlus size={13} aria-hidden="true" /> New section</button>
        )}
        {flatRows.length > 0 && <div className="thread-flat-list" data-thread-list="flat">{flatRows}</div>}
        {reorder.indicatorTop != null && <div className="sidebar-drop-indicator" style={{ top: reorder.indicatorTop }} aria-hidden="true" />}
        {(settled.length > 0 || settledRows.length > 0) && (
          <section className="thread-group thread-group-settled" data-thread-list="settled">
            <h2>
              <button
                type="button"
                aria-expanded={!settledFolded}
                onClick={() => {
                  setMenuId(null);
                  setFolded('settled', !settledFolded);
                }}
              >
                <span>Settled</span>
                <small>{settled.length}</small>
                <ChevronDown size={12} className={`settled-chevron ${settledFolded ? 'is-folded' : ''}`} />
              </button>
            </h2>
            <MotionRegion
              open={!settledFolded}
              animate={preferences.panelAnimations && preferences.motionDuration > 0}
              className="thread-group-content"
            >
              {settledRows}
              {settled.length > 6 && (
                <button
                  type="button"
                  className="sidebar-settled-more"
                  onClick={() => setShowAllSettled(value => !value)}
                >
                  <ChevronDown size={11} className={showAllSettled ? 'is-expanded' : ''} />
                  <span>{showAllSettled ? 'Show fewer' : `Show ${settled.length - 6} more`}</span>
                </button>
              )}
            </MotionRegion>
          </section>
        )}
        {loaded && !visibleMatching.length && (
          <div className="sidebar-empty">
            <span>{search ? 'No matching threads.' : filter === 'working' ? 'No working threads right now.' : filter === 'waiting' ? 'No threads waiting for your input.' : 'Your threads will appear here.'}</span>
            {(search.trim().length > 0 || filter !== 'all') && (
              <span className="sidebar-empty-actions">
                {search.trim().length > 0 && <button type="button" onClick={() => { setSearch(''); searchRef.current?.focus(); }}>Clear search</button>}
                {filter !== 'all' && <button type="button" onClick={() => { setFilter('all'); searchRef.current?.focus(); }}>Clear filter</button>}
              </span>
            )}
          </div>
        )}
        {pageControls}
      </nav>
      {navigation}
      {deletingSection && (
        <Modal open title={`Delete “${deletingSection.name}”?`} onClose={() => setDeletingSection(null)}>
          <p>{`Its ${(sectionRows.get(deletingSection.id) ?? []).length} threads move back to your thread list. No threads are deleted.`}</p>
          <div className="decision-actions">
            <button type="button" className="quiet" onClick={() => setDeletingSection(null)}>Cancel</button>
            <button type="button" className="danger" onClick={() => void deleteSection(deletingSection, true)}>Delete section</button>
          </div>
        </Modal>
      )}
    </aside>
  );
}
