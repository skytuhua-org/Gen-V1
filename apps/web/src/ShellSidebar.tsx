import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import {
  AppWindow,
  Check,
  ChevronRight,
  Circle,
  Columns2,
  FileDown,
  FolderMinus,
  FolderPlus,
  ListFilter,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Pin,
  Settings,
  SquarePen,
  Trash2,
  Undo2,
  Ungroup,
} from 'lucide-react';
import type { ChatDrag } from './DockZones';
import { displayThreadTitle } from './thread-title';
import type { ThreadGroup } from '../../../packages/contracts';
import type { ThreadNavigationRow as Thread } from '../../../packages/contracts/shell-read-models';
import type { UiPreferences } from '../../../packages/contracts/preferences';
import type { ShellLayout } from './shell-layout';
import { ariaKeyShortcuts } from './keyboard-bindings';
import { shortcutKeys } from './keyboard-bindings';
import { MotionRegion } from './task-motion';
import { ActionMenu } from '../../../packages/ui-shell/ActionMenu';
import { toast } from '../../../packages/ui-shell/Toast';
import { downloadThreadMarkdown } from './thread-export-api';
import { useUpdateControl } from './UpdateControl';
import { ShellSidebarChrome } from './ShellSidebarChrome';
import { SidebarThreadRow, StatusIcon, ProjectIcon } from './SidebarThreadRow';
import { SidebarThreadCard } from './SidebarThreadCard';
import { groupStatus, isWorking, sidebarSections, visibleChildren, type SidebarDetail, type SidebarEntry } from './sidebar-rows';
import './sidebar-context.css';

const isChild = (thread: Thread) => Boolean(thread.sideParentId || thread.parentThreadId);

const announcementTitle = (thread: Thread) => {
  const title = displayThreadTitle(thread);
  return title.length > 60 ? `${title.slice(0, 57)}…` : title;
};

export interface SidebarGroupActions {
  /** Ask for a group for this chat. */
  pick: (thread: Thread) => void;
  set: (thread: Thread, group: ThreadGroup | null) => void;
  rename: (group: ThreadGroup, member: Thread) => void;
  dissolve: (member: Thread) => void;
  create: (group: ThreadGroup, projectId: string | null) => void;
}

type GroupEntry = Extract<SidebarEntry, { group: ThreadGroup }>;
type ShelfKey = 'pinned' | 'settled';
const SETTLED_PAGE = 25, CARD_DELAY_MS = 350;
const NO_DETAILS: ReadonlyMap<string, SidebarDetail> = new Map();
const groupKey = (group: ThreadGroup, shelf?: ShelfKey) => `${shelf === 'settled' ? 'settled' : 'group'}:${group.id}`;

export function ShellSidebar({
  elementRef,
  searchRef,
  mobile,
  open,
  layout,
  preferences,
  matching,
  details = NO_DETAILS,
  archived = [],
  projects = [],
  modelName,
  groups,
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
  settle,
  remove,
  askSide,
  openBeside,
  besideFull,
  chatDrag,
  popOut,
  positionalShortcuts = false,
}: {
  elementRef: RefObject<HTMLElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
  mobile: boolean;
  open: boolean;
  layout: ShellLayout;
  preferences: UiPreferences;
  matching: Thread[];
  details?: ReadonlyMap<string, SidebarDetail>;
  /** Chats put away before settling existed; they show as settled. */
  archived?: Thread[];
  /** One chat of each project. */
  projects?: Thread[];
  modelName?: (modelId: string) => string | undefined;
  groups?: SidebarGroupActions;
  selectedId?: string;
  loaded: boolean;
  creating: boolean;
  search: string;
  setSearch: (value: string) => void;
  close: () => void;
  toggleCollapsed: (event: MouseEvent<HTMLButtonElement>) => void;
  setFolded: (key: string, folded: boolean) => void;
  onRowOrder?: (ids: string[]) => void;
  select: (id: string) => void;
  /** Without a project the new chat starts in the current one; null means no project. */
  create: (projectId?: string | null) => void;
  settings: () => void;
  presentation: (thread: Thread, value: NonNullable<Thread['presentation']>) => Promise<boolean>;
  rename: (thread: Thread) => void;
  settle: (thread: Thread, settled: boolean) => void;
  remove: (thread: Thread) => void;
  askSide?: (id: string) => void;
  openBeside?: (id: string) => void;
  /** Why no more chats fit beside each other. */
  besideFull?: string;
  /** A row can be dragged out of the window, or onto the strip above the chat. */
  chatDrag?: ChatDrag;
  popOut?: (id: string) => void;
  positionalShortcuts?: boolean;
}) {
  const update = useUpdateControl();
  const [menuId, setMenuId] = useState<string | null>(null);
  const [activeThreadIndex, setActiveThreadIndex] = useState<number | null>(null);
  const [focusedThreadId, setFocusedThreadId] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const navRef = useRef<HTMLElement | null>(null);
  const transitionNoticeTimer = useRef<number>(0);

  const announceTransition = (text: string) => {
    window.clearTimeout(transitionNoticeTimer.current);
    setLiveStatus('');
    transitionNoticeTimer.current = window.setTimeout(() => setLiveStatus(text), 30);
  };
  useEffect(() => () => window.clearTimeout(transitionNoticeTimer.current), []);

  useEffect(() => {
    setActiveThreadIndex(null);
  }, [search, layout.folded]);
  // Enter opens the first match, so the first match is in view.
  useLayoutEffect(() => { if (navRef.current) navRef.current.scrollTop = 0; }, [search]);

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

  useEffect(() => {
    if ((mobile && !open) || (!mobile && layout.sidebarCollapsed)) setMenuId(null);
  }, [mobile, open, layout.sidebarCollapsed]);

  const [dragged, setDragged] = useState<Thread | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  // Not saved: a filter that survives a restart looks like lost chats.
  const [projectFilter, setProjectFilter] = useState<string | null | undefined>(undefined);
  const inProject = (item: Thread) => projectFilter === undefined || (item.projectId ?? null) === projectFilter;
  const filtered = matching.filter(inProject), filteredArchive = archived.filter(inProject);

  const searching = search.trim().length > 0, archivedIds = new Set(filteredArchive.map(item => item.id));
  const { pinned, active, settled, children } = sidebarSections([...filtered, ...filteredArchive], now, { archived: archivedIds, searching });
  const [settledShown, setSettledShown] = useState(SETTLED_PAGE);
  // A search shows every match; the saved folds come back when it ends.
  const isOpen = (key: string, start: boolean) => searching || !(layout.folded[key] ?? !start);
  const pinnedOpen = isOpen('pinned', true), settledOpen = isOpen('settled', false);
  const groupOpen = (entry: GroupEntry, shelf?: ShelfKey) => isOpen(groupKey(entry.group, shelf), shelf !== 'settled');
  const holdsOpenChat = (item: Thread) => item.id === selectedId || Boolean(children.get(item.id)?.some(child => child.id === selectedId));
  const withChildren = (item: Thread) => [item, ...visibleChildren(item, children.get(item.id), selectedId)];
  const shownRows = (entry: SidebarEntry, shelf?: ShelfKey) =>
    (entry.group ? entry.members.filter(item => groupOpen(entry, shelf) || holdsOpenChat(item)) : [entry.thread]).flatMap(withChildren);
  // A closed or long shelf still shows the open chat.
  const settledEntries = settled.filter((entry, index) => settledOpen && index < settledShown || (entry.group ? entry.members.some(holdsOpenChat) : holdsOpenChat(entry.thread)));
  const settledRows = (entry: SidebarEntry) => settledOpen || !entry.group ? shownRows(entry, 'settled') : entry.members.filter(holdsOpenChat).flatMap(withChildren);
  const pinnedRows = (entry: SidebarEntry) => pinnedOpen ? shownRows(entry, 'pinned') : (entry.group ? entry.members : [entry.thread]).filter(holdsOpenChat).flatMap(withChildren);
  const navigableThreads = [
    ...pinned.flatMap(pinnedRows),
    ...active.flatMap(entry => shownRows(entry)),
    ...settledEntries.flatMap(settledRows),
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

  const rowOrderKey = navigableThreads.map(item => item.id).join(',');
  const onRowOrderRef = useRef(onRowOrder);
  onRowOrderRef.current = onRowOrder;
  useLayoutEffect(() => {
    onRowOrderRef.current?.(navigableThreads.flatMap(item => archivedIds.has(item.id) ? [] : [item.id]));
  }, [rowOrderKey]);

  const found = filtered.length + filteredArchive.length;
  const searchStatus = loaded && !found
    ? (searching ? 'No matching threads.' : 'Your threads will appear here.')
    : searching ? `${found} matching ${found === 1 ? 'thread' : 'threads'}`
    : 'Showing all threads';
  const [liveStatus, setLiveStatus] = useState(searchStatus);
  useEffect(() => {
    setLiveStatus(current => current === searchStatus ? current : searchStatus);
  }, [searchStatus]);

  const matchingRef = useRef(matching);
  matchingRef.current = matching;
  const exportBusy = useRef(false);
  const exportThread = (item: Thread) => {
    if (exportBusy.current) return;
    exportBusy.current = true;
    const current = () => matchingRef.current.some(row => row.id === item.id);
    void downloadThreadMarkdown({ id: item.id, title: item.title }, current).then(result => {
      if (!current()) return;
      if (result.status === 'cancelled') toast('Export cancelled.');
      else toast(result.status === 'saved' ? `Exported "${item.title}" to ${result.filename}` : `Downloaded "${item.title}" as Markdown`);
    }).catch(cause => { if (current()) toast(cause instanceof Error ? cause.message : 'The thread could not be exported.', { tone: 'error' }); })
      .finally(() => { exportBusy.current = false; });
  };

  // A move to another section or group remounts the row, and "Show more" and a group can go away: each drops the focus.
  const focusStops = () => [...navRef.current?.querySelectorAll<HTMLElement>('.thread-item,.thread-group-heading>button,h2 button,.thread-shelf-more') ?? []];
  const focused = useRef<{ element: Element; id?: string; group?: string; index: number } | null>(null);
  const rememberFocus = (element: Element) => {
    const row = element.closest<HTMLElement>('[data-thread-id]'), heading = element.closest('.thread-group-heading');
    const holder = row ?? heading ?? element;
    focused.current = {
      element, id: row?.dataset.threadId, group: heading?.closest<HTMLElement>('[data-group]')?.dataset.group,
      index: Math.max(0, focusStops().findIndex(stop => holder.contains(stop))),
    };
  };
  useLayoutEffect(() => {
    const last = focused.current;
    if (!last || last.element.isConnected || document.activeElement && document.activeElement !== document.body) return;
    const find = (selector: string) => navRef.current?.querySelector<HTMLElement>(selector);
    const stops = focusStops();
    (last.id && find(`[data-thread-id="${CSS.escape(last.id)}"] .thread-item`)
      || last.group && find(`[data-group="${CSS.escape(last.group)}"] .thread-group-heading>button`)
      || stops[Math.min(last.index, stops.length - 1)])?.focus({ preventScroll: true });
  });
  const settleRow = (item: Thread, next: boolean) => { settle(item, next); announceTransition(`"${announcementTitle(item)}" ${next ? 'settled' : 'active again'}`); };

  const [card, setCard] = useState<{ item: Thread; anchor: HTMLElement } | null>(null);
  const cardTimer = useRef<number>(0);
  const point = (item: Thread, anchor: HTMLElement | null) => {
    window.clearTimeout(cardTimer.current);
    if (!anchor || menuId || dragged || mobile) setCard(null);
    else if (card) { if (card.item.id !== item.id) setCard({ item, anchor }); }
    else cardTimer.current = window.setTimeout(() => setCard({ item, anchor }), CARD_DELAY_MS);
  };
  useEffect(() => () => window.clearTimeout(cardTimer.current), []);
  // A search or a move can take the row away from under its card.
  useLayoutEffect(() => { if (card && !card.anchor.isConnected) setCard(null); });

  /** A chat with a helper at work stays with the active ones, so it cannot be put away either. */
  const busyChat = (item: Thread) => isWorking(item) || Boolean(children.get(item.id)?.some(isWorking));
  const renderMenu = (item: Thread, put?: ShelfKey) => { const away = archivedIds.has(item.id), busy = busyChat(item); return (
    <span className="sidebar-thread-menu-button">
      <ActionMenu
        label={`Options for ${displayThreadTitle(item)}`}
        icon={<MoreHorizontal size={14} aria-hidden="true" />}
        iconOnly
        open={menuId === item.id}
        onOpenChange={open => { point(item, null); setMenuId(open ? item.id : null); }}
        menuClassName="sidebar-thread-options"
        menuWidth={220}
        triggerTabIndex={focusedThreadId === item.id ? 0 : -1}
        items={[
          ...(openBeside && !away && item.id !== selectedId ? [{ id: 'beside', label: 'Open beside', icon: <Columns2 size={13} aria-hidden="true" />, disabled: Boolean(besideFull), title: besideFull, onSelect: () => openBeside(item.id) }] : []),
          ...(askSide && !away && !isChild(item) ? [{ id: 'side', label: 'Ask a side question', icon: <MessageCircle size={13} aria-hidden="true" />, onSelect: () => askSide(item.id) }] : []),
          ...(popOut && !away ? [{ id: 'window', label: 'Open in new window', icon: <AppWindow size={13} aria-hidden="true" />, onSelect: () => popOut(item.id) }] : []),
          ...(groups && !away && !isChild(item) ? [
            { id: 'group', label: item.group ? 'Move to group…' : 'Add to group…', icon: <FolderPlus size={13} aria-hidden="true" />, onSelect: () => groups.pick(item) },
            ...(item.group ? [{ id: 'ungroup', label: `Remove from ${item.group.name}`, icon: <FolderMinus size={13} aria-hidden="true" />, onSelect: () => groups.set(item, null) }] : []),
          ] : []),
          ...(away ? [] : [{ id: 'rename', label: 'Rename', icon: <Pencil size={13} aria-hidden="true" />, onSelect: () => rename(item) },
          {
            id: 'pin',
            label: item.presentation?.pinned ? 'Unpin' : 'Pin',
            icon: <Pin size={13} aria-hidden="true" />,
            onSelect: async () => {
              const next = !item.presentation?.pinned;
              if (await presentation(item, { pinned: next })) announceTransition(`"${announcementTitle(item)}" ${next ? 'pinned' : 'unpinned'}`);
            },
          },
          {
            id: 'unread',
            label: item.presentation?.unread ? 'Mark as read' : 'Mark as unread',
            icon: <Circle size={13} aria-hidden="true" />,
            onSelect: async () => {
              const next = !item.presentation?.unread;
              if (await presentation(item, { unread: next })) announceTransition(`"${announcementTitle(item)}" ${next ? 'marked unread' : 'marked read'}`);
            },
          },
          { id: 'export', label: 'Export as Markdown', icon: <FileDown size={13} aria-hidden="true" />, onSelect: () => exportThread(item) }]),
          ...(isChild(item) ? [] : [{
            id: 'settle',
            label: put === 'settled' ? 'Un-settle' : 'Settle',
            icon: put === 'settled' ? <Undo2 size={13} aria-hidden="true" /> : <Check size={13} aria-hidden="true" />,
            disabled: put !== 'settled' && busy,
            title: put !== 'settled' && busy ? 'Stop the agent before you settle this thread' : undefined,
            onSelect: () => settleRow(item, put !== 'settled'),
          }]),
          // A subagent goes with the chat that started it.
          ...(item.kind === 'delegate' ? [] : [{
            id: 'delete',
            label: 'Delete…',
            icon: <Trash2 size={13} aria-hidden="true" />,
            disabled: busy,
            title: busy ? 'Stop the agent before you delete this thread' : undefined,
            onSelect: () => remove(item),
          }]),
        ]}
      />
    </span>
  ); };

  const onRowKeyDown = (item: Thread) => (event: KeyboardEvent) => {
    if (document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      searchRef.current?.focus();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const index = navigableIndexes.get(item.id);
    if (index === undefined) return;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? navigableThreads.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1);
    if (next < 0 || next >= navigableThreads.length) return;
    event.preventDefault();
    focusThreadRow(next);
  };

  const row = (item: Thread, shelf?: ShelfKey, child = false) => {
    const index = navigableIndexes.get(item.id), away = archivedIds.has(item.id), put = shelf === 'settled';
    return <SidebarThreadRow
      key={item.id}
      item={item}
      detail={details.get(item.id)}
      helpers={children.get(item.id)?.length}
      child={child}
      settled={put && !child}
      busy={busyChat(item)}
      selected={item.id === selectedId}
      search={search}
      now={now}
      preferences={preferences}
      shortcut={positionalShortcuts && !away && index !== undefined && index < 9 ? ariaKeyShortcuts([`thread-sidebar-${index + 1}`], preferences.keybindings) : ''}
      tabIndex={index === rovingThreadIndex ? 0 : -1}
      focused={focusedThreadId === item.id}
      onFocus={() => { setFocusedThreadId(item.id); if (index !== undefined) setActiveThreadIndex(index); }}
      onBlur={() => setFocusedThreadId(null)}
      onKeyDown={onRowKeyDown(item)}
      onOpen={() => { select(item.id); setMenuId(null); point(item, null); }}
      onMenu={() => { point(item, null); setMenuId(item.id); }}
      onPoint={anchor => point(item, anchor)}
      settle={child ? undefined : () => { point(item, null); settleRow(item, !put); }}
      menu={renderMenu(item, shelf)}
      drag={!away && !mobile && (chatDrag || groups) ? {
        start: event => { point(item, null); if (groups && !child) setDragged(item); chatDrag?.start(item.id, event); },
        end: event => { setDragged(null); setDropTarget(null); chatDrag?.end(item.id, event); },
      } : undefined}
    />;
  };
  const rows = (item: Thread, shelf?: ShelfKey) => [row(item, shelf), ...visibleChildren(item, children.get(item.id), selectedId).map(child => row(child, shelf, true))];

  // A chat dropped on a group joins it; dropped anywhere else in the list it leaves its group.
  const dropOn = (group: ThreadGroup | null) => ({
    onDragOver: (event: DragEvent) => {
      if (!dragged) return;
      event.stopPropagation();
      const moves = dragged.group?.id !== group?.id;
      if (moves) event.preventDefault();
      setDropTarget(moves ? group?.id ?? '' : null);
    },
    onDrop: (event: DragEvent) => {
      if (!dragged) return;
      event.preventDefault();
      event.stopPropagation();
      if (dragged.group?.id !== group?.id) groups?.set(dragged, group);
      setDragged(null);
      setDropTarget(null);
    },
  });

  const animateFold = preferences.panelAnimations && preferences.motionDuration > 0;
  const groupBlock = (entry: GroupEntry, shelfKey?: ShelfKey) => {
    const { group, members } = entry, open = groupOpen(entry, shelfKey), key = groupKey(group, shelfKey), status = open ? undefined : groupStatus(members);
    const newest = members.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]!;
    const homes = [...new Map(members.map(item => [item.projectId ?? null, item])).values()];
    const createIn = (item: Thread) => groups?.create(group, item.projectId ?? null);
    return (
      <section key={key} className="thread-group" data-group={group.id} data-settled={shelfKey === 'settled' || undefined} data-drop={dropTarget === group.id || undefined} aria-label={`Group ${group.name}`} {...dropOn(group)}>
        <div className="thread-group-heading" onContextMenu={event => { if (!groups) return; event.preventDefault(); setMenuId(key); }}>
          <button type="button" aria-expanded={open} onClick={() => { setMenuId(null); setFolded(key, open); }}>
            <ChevronRight size={12} aria-hidden="true" />
            <span title={group.name}>{group.name}</span>
            {status ? <StatusIcon status={status} /> : <small className="thread-item-status">{members.length}</small>}
          </button>
          {groups && <span className="sidebar-thread-actions">
            <button type="button" className="sidebar-row-action" aria-label={`New chat in ${group.name}`} title="New chat in this group" onClick={() => homes.length > 1 ? setMenuId(key) : createIn(newest)}>
              <SquarePen size={13} aria-hidden="true" />
            </button>
            <span className="sidebar-thread-menu-button"><ActionMenu
              label={`Options for group ${group.name}`}
              icon={<MoreHorizontal size={14} aria-hidden="true" />}
              iconOnly
              open={menuId === key}
              onOpenChange={next => setMenuId(next ? key : null)}
              menuClassName="sidebar-thread-options"
              menuWidth={220}
              items={[
                ...homes.map(item => ({
                  id: `new:${item.projectId ?? ''}`,
                  label: homes.length > 1 ? `New chat in ${item.projectName ?? 'no project'}` : 'New chat in group',
                  icon: homes.length > 1 ? <ProjectIcon project={item} preferences={preferences} /> : <SquarePen size={13} aria-hidden="true" />,
                  onSelect: () => createIn(item),
                })),
                shelfKey === 'settled'
                  ? { id: 'settle', label: 'Un-settle all', icon: <Undo2 size={13} aria-hidden="true" />, onSelect: () => members.forEach(item => settle(item, false)) }
                  : { id: 'settle', label: 'Settle all', icon: <Check size={13} aria-hidden="true" />, disabled: members.some(busyChat), title: members.some(busyChat) ? 'Stop the agents in this group first' : undefined, onSelect: () => members.forEach(item => settle(item, true)) },
                { id: 'rename', label: 'Rename group', icon: <Pencil size={13} aria-hidden="true" />, onSelect: () => groups.rename(group, newest) },
                { id: 'dissolve', label: 'Ungroup chats', icon: <Ungroup size={13} aria-hidden="true" />, onSelect: () => groups.dissolve(newest) },
              ]}
            /></span>
          </span>}
        </div>
        {!open && members.filter(holdsOpenChat).flatMap(item => rows(item, shelfKey))}
        <MotionRegion open={open} animate={animateFold} className="thread-group-content">{open && members.flatMap(item => rows(item, shelfKey))}</MotionRegion>
      </section>
    );
  };
  const entries = (list: SidebarEntry[], shelfKey?: ShelfKey) => list.flatMap(entry => entry.group ? [groupBlock(entry, shelfKey)] : rows(entry.thread, shelfKey));
  const size = (list: SidebarEntry[]) => list.reduce((total, entry) => total + (entry.group ? entry.members.length : 1), 0);
  const settledTop = (entry: SidebarEntry) => (entry.group ? entry.members.filter(holdsOpenChat) : [entry.thread]).flatMap(item => rows(item, 'settled'));
  const shelf = (key: ShelfKey, label: string, count: number, open: boolean, content: () => ReactNode) => (
    <section className="thread-shelf" data-shelf={key}>
      <h2>
        <button type="button" aria-expanded={open} onClick={() => { setMenuId(null); setFolded(key, open); }}>
          <span>{label}</span>
          <small>{count}</small>
          <ChevronRight size={12} aria-hidden="true" />
        </button>
      </h2>
      <MotionRegion open={open} animate={animateFold} className="thread-shelf-content">{open && content()}</MotionRegion>
      {!open && key === 'settled' && settledEntries.flatMap(settledTop)}
      {!open && key === 'pinned' && pinned.flatMap(entry => (entry.group ? entry.members : [entry.thread]).filter(holdsOpenChat).flatMap(item => rows(item, 'pinned')))}
    </section>
  );
  const filterName = projectFilter === undefined ? undefined : projects.find(item => (item.projectId ?? null) === projectFilter)?.projectName ?? 'No project';

  return (
    <aside
      ref={elementRef}
      inert={(mobile && !open) || (!mobile && layout.sidebarCollapsed)}
      className={`sidebar ${open ? 'sidebar-open' : ''}`}
      aria-label="Thread navigation"
    >
      <ShellSidebarChrome
        mobile={mobile}
        open={open}
        layout={layout}
        preferences={preferences}
        searchRef={searchRef}
        search={search}
        setSearch={setSearch}
        close={close}
        toggleCollapsed={toggleCollapsed}
        loaded={loaded}
        creating={creating}
        create={() => create(projectFilter)}
        filter={(projects.length > 1 || filterName) && <ActionMenu
          label="Filter by project"
          title={filterName ? `Showing ${filterName}` : 'Filter by project'}
          icon={<ListFilter size={15} aria-hidden="true" />}
          iconOnly
          triggerClassName={`icon-button sidebar-action-btn ${filterName ? 'active' : ''}`}
          open={menuId === 'filter'}
          onOpenChange={next => setMenuId(next ? 'filter' : null)}
          items={[
            { id: 'all', label: 'All projects', radio: true, checked: !filterName, onSelect: () => setProjectFilter(undefined) },
            ...projects.map(item => ({
              id: item.projectId ?? 'none',
              label: item.projectName ?? 'No project',
              radio: true,
              checked: projectFilter === (item.projectId ?? null),
              icon: <ProjectIcon project={item} preferences={preferences} />,
              onSelect: () => setProjectFilter(item.projectId ?? null),
            })),
          ]}
        />}
        liveStatus={liveStatus}
        navigableThreads={navigableThreads}
        focusThreadRow={focusThreadRow}
        select={select}
        closeThreadMenus={() => setMenuId(null)}
      />
      {filterName && <div className="sidebar-filter-note"><span>Only {filterName}</span><button type="button" onClick={event => { event.currentTarget.closest('aside')?.querySelector<HTMLElement>('.navigation-actions [aria-haspopup=menu]')?.focus(); setProjectFilter(undefined); }}>Show all</button></div>}
      <nav id="threads-nav" className="thread-list" aria-label="Threads" tabIndex={navigableThreads.length === 0 ? 0 : undefined} ref={navRef} onFocus={event => rememberFocus(event.target)} onBlur={event => { if (!event.relatedTarget?.closest('dialog')) focused.current = null; }} onScroll={() => setCard(null)} data-drop={dropTarget === '' || undefined} {...dropOn(null)}>
        {pinned.length > 0 && shelf('pinned', 'Pinned', size(pinned), pinnedOpen, () => entries(pinned, 'pinned'))}
        {entries(active)}
        {settled.length > 0 && shelf('settled', 'Settled', size(settled), settledOpen, () => <>
          {entries(settledEntries, 'settled')}
          {settled.length > settledShown && <button type="button" className="thread-shelf-more" onClick={() => setSettledShown(count => count + SETTLED_PAGE)}>
            <ChevronRight size={12} aria-hidden="true" />Show {Math.min(SETTLED_PAGE, settled.length - settledShown)} more
          </button>}
        </>)}
        {loaded && !found && (
          <div className="sidebar-empty">
            <span>{searching ? 'No matching threads.' : 'Your threads will appear here.'}</span>
            {searching && (
              <span className="sidebar-empty-actions">
                <button type="button" onClick={() => { setSearch(''); searchRef.current?.focus(); }}>Clear search</button>
              </span>
            )}
          </div>
        )}
      </nav>
      {card && <SidebarThreadCard item={card.item} anchor={card.anchor} detail={details.get(card.item.id)} modelName={card.item.modelId ? modelName?.(card.item.modelId) : undefined} now={now} preferences={preferences} />}
      <div className="sidebar-footer">
        <button
          type="button"
          className="sidebar-settings-button"
          aria-label="Settings"
          title={`Settings (${shortcutKeys(preferences.keybindings.openSettings)})`}
          aria-keyshortcuts={ariaKeyShortcuts(['open-settings'], preferences.keybindings)}
          onClick={() => {
            settings();
            if (mobile) close();
          }}
        >
          <Settings size={15} aria-hidden="true" />
          <span>Settings</span>
          {update.available && <span className="sidebar-update-dot" role="status" aria-label="Update available" />}
        </button>
      </div>
    </aside>
  );
}
