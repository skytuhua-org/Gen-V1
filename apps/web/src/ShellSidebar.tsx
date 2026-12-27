import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import {
  AppWindow,
  Archive,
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
  Ungroup,
} from 'lucide-react';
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
import { groupStatus, sidebarSections, visibleChildren, type SidebarDetail, type SidebarEntry } from './sidebar-rows';
import './sidebar-context.css';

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
type ShelfKey = 'pinned' | 'older' | 'archived';
const NO_DETAILS: ReadonlyMap<string, SidebarDetail> = new Map();
const groupKey = (group: ThreadGroup) => `group:${group.id}`;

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
  archive,
  restore,
  askSide,
  openBeside,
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
  /** Archived chats that match the search. */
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
  archive: (id: string) => void;
  restore?: (id: string) => void;
  askSide?: (id: string) => void;
  openBeside?: (id: string) => void;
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

  const searching = search.trim().length > 0;
  const { pinned, recent, older, children } = sidebarSections(filtered, searching ? -Infinity : now, selectedId);
  // A search shows every match; the saved folds come back when it ends.
  const isOpen = (key: string, start: boolean) => searching || !(layout.folded[key] ?? !start);
  const pinnedOpen = isOpen('pinned', true), olderOpen = isOpen('older', false), archivedOpen = isOpen('archived', false);
  const groupOpen = (entry: GroupEntry, shelf?: ShelfKey) => isOpen(groupKey(entry.group), shelf !== 'older');
  const holdsOpenChat = (item: Thread) => item.id === selectedId || Boolean(children.get(item.id)?.some(child => child.id === selectedId));
  const withChildren = (item: Thread) => [item, ...visibleChildren(item, children.get(item.id), selectedId)];
  const shownRows = (entry: SidebarEntry, shelf?: ShelfKey) =>
    (entry.group ? entry.members.filter(item => groupOpen(entry, shelf) || holdsOpenChat(item)) : [entry.thread]).flatMap(withChildren);
  const navigableThreads = [
    ...(pinnedOpen ? pinned.flatMap(entry => shownRows(entry, 'pinned')) : []),
    ...recent.flatMap(entry => shownRows(entry)),
    ...(olderOpen ? older.flatMap(entry => shownRows(entry, 'older')) : []),
    ...(archivedOpen ? filteredArchive : []),
  ];
  const openRow = (id: string) => filteredArchive.some(item => item.id === id) ? restore?.(id) : select(id);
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
    onRowOrderRef.current?.(navigableThreads.flatMap(item => filteredArchive.includes(item) ? [] : [item.id]));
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

  // Pinning moves the row to another group, which remounts it and drops its focus.
  const movedRow = useRef<string | null>(null);
  const pinnedKey = pinned.map(entry => entry.group ? entry.group.id : entry.thread.id).join(',');
  useLayoutEffect(() => {
    const id = movedRow.current;
    movedRow.current = null;
    if (!id || (document.activeElement && document.activeElement !== document.body)) return;
    const row = navRef.current?.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(id)}"] .thread-item`);
    (row ?? navRef.current?.querySelector<HTMLElement>('h2 button'))?.focus({ preventScroll: true });
  }, [pinnedKey]);

  const renderMenu = (item: Thread) => (
    <span className="sidebar-thread-menu-button">
      <ActionMenu
        label={`Options for ${displayThreadTitle(item)}`}
        icon={<MoreHorizontal size={14} aria-hidden="true" />}
        iconOnly
        open={menuId === item.id}
        onOpenChange={open => setMenuId(open ? item.id : null)}
        menuClassName="sidebar-thread-options"
        triggerTabIndex={focusedThreadId === item.id ? 0 : -1}
        items={[
          ...(openBeside && item.id !== selectedId ? [{ id: 'beside', label: 'Open beside', icon: <Columns2 size={13} aria-hidden="true" />, onSelect: () => openBeside(item.id) }] : []),
          ...(askSide && !item.sideParentId && !item.parentThreadId ? [{ id: 'side', label: 'Ask a side question', icon: <MessageCircle size={13} aria-hidden="true" />, onSelect: () => askSide(item.id) }] : []),
          ...(popOut ? [{ id: 'window', label: 'Open in new window', icon: <AppWindow size={13} aria-hidden="true" />, onSelect: () => popOut(item.id) }] : []),
          ...(groups && !item.sideParentId && !item.parentThreadId ? [
            { id: 'group', label: item.group ? 'Move to group…' : 'Add to group…', icon: <FolderPlus size={13} aria-hidden="true" />, onSelect: () => groups.pick(item) },
            ...(item.group ? [{ id: 'ungroup', label: `Remove from ${item.group.name}`, icon: <FolderMinus size={13} aria-hidden="true" />, onSelect: () => groups.set(item, null) }] : []),
          ] : []),
          { id: 'rename', label: 'Rename', icon: <Pencil size={13} aria-hidden="true" />, onSelect: () => rename(item) },
          {
            id: 'pin',
            label: item.presentation?.pinned ? 'Unpin' : 'Pin',
            icon: <Pin size={13} aria-hidden="true" />,
            onSelect: async () => {
              const next = !item.presentation?.pinned;
              movedRow.current = item.id;
              if (await presentation(item, { pinned: next })) announceTransition(`"${announcementTitle(item)}" ${next ? 'pinned' : 'unpinned'}`);
              else movedRow.current = null;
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
          { id: 'export', label: 'Export as Markdown', icon: <FileDown size={13} aria-hidden="true" />, onSelect: () => exportThread(item) },
          {
            id: 'archive',
            label: 'Archive',
            icon: <Archive size={13} aria-hidden="true" />,
            disabled: Boolean(item.runId),
            title: item.runId ? 'Stop the task before archiving.' : undefined,
            onSelect: () => archive(item.id),
          },
        ]}
      />
    </span>
  );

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

  const row = (item: Thread, kind?: 'child' | 'archived') => {
    const index = navigableIndexes.get(item.id);
    return <SidebarThreadRow
      key={item.id}
      item={item}
      detail={details.get(item.id)}
      helpers={children.get(item.id)?.length}
      child={kind === 'child'}
      archived={kind === 'archived'}
      selected={item.id === selectedId}
      modelName={item.modelId ? modelName?.(item.modelId) : undefined}
      search={search}
      now={now}
      preferences={preferences}
      shortcut={positionalShortcuts && kind !== 'archived' && index !== undefined && index < 9 ? ariaKeyShortcuts([`thread-sidebar-${index + 1}`], preferences.keybindings) : ''}
      tabIndex={index === rovingThreadIndex ? 0 : -1}
      focused={focusedThreadId === item.id}
      onFocus={() => { setFocusedThreadId(item.id); if (index !== undefined) setActiveThreadIndex(index); }}
      onBlur={() => setFocusedThreadId(null)}
      onKeyDown={onRowKeyDown(item)}
      onOpen={() => { openRow(item.id); setMenuId(null); }}
      onMenu={() => { if (kind !== 'archived') setMenuId(item.id); }}
      archive={() => kind === 'archived' ? restore?.(item.id) : archive(item.id)}
      menu={kind === 'archived' ? undefined : renderMenu(item)}
      drag={groups && !kind && !mobile ? { start: () => setDragged(item), end: () => { setDragged(null); setDropTarget(null); } } : undefined}
    />;
  };
  const rows = (item: Thread) => [row(item), ...visibleChildren(item, children.get(item.id), selectedId).map(child => row(child, 'child'))];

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
    const { group, members } = entry, open = groupOpen(entry, shelfKey), key = groupKey(group), status = open ? undefined : groupStatus(members);
    const newest = members.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]!;
    const homes = [...new Map(members.map(item => [item.projectId ?? null, item])).values()];
    const createIn = (item: Thread) => groups?.create(group, item.projectId ?? null);
    return (
      <section key={key} className="thread-group" data-group={group.id} data-drop={dropTarget === group.id || undefined} aria-label={`Group ${group.name}`} {...dropOn(group)}>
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
              items={[
                ...homes.map(item => ({
                  id: `new:${item.projectId ?? ''}`,
                  label: homes.length > 1 ? `New chat in ${item.projectName ?? 'no project'}` : 'New chat in group',
                  icon: homes.length > 1 ? <ProjectIcon project={item} preferences={preferences} /> : <SquarePen size={13} aria-hidden="true" />,
                  onSelect: () => createIn(item),
                })),
                { id: 'rename', label: 'Rename group', icon: <Pencil size={13} aria-hidden="true" />, onSelect: () => groups.rename(group, newest) },
                { id: 'dissolve', label: 'Ungroup chats', icon: <Ungroup size={13} aria-hidden="true" />, onSelect: () => groups.dissolve(newest) },
              ]}
            /></span>
          </span>}
        </div>
        {!open && members.filter(holdsOpenChat).flatMap(rows)}
        <MotionRegion open={open} animate={animateFold} className="thread-group-content">{open && members.flatMap(rows)}</MotionRegion>
      </section>
    );
  };
  const entries = (list: SidebarEntry[], shelfKey?: ShelfKey) => list.flatMap(entry => entry.group ? [groupBlock(entry, shelfKey)] : rows(entry.thread));
  const size = (list: SidebarEntry[]) => list.reduce((total, entry) => total + (entry.group ? entry.members.length : 1), 0);
  const shelf = (key: ShelfKey, label: string, count: number, open: boolean, content: () => ReactNode) => (
    <section className="thread-shelf" data-shelf={key}>
      <h2>
        <button type="button" aria-expanded={open} onClick={() => { setMenuId(null); setFolded(key, open); }}>
          <span>{label}</span>
          <small>{count}</small>
          <ChevronRight size={12} aria-hidden="true" />
        </button>
      </h2>
      <MotionRegion open={open} animate={animateFold} className="thread-shelf-content">{(open || key !== 'archived') && content()}</MotionRegion>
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
        select={openRow}
        closeThreadMenus={() => setMenuId(null)}
      />
      {filterName && <div className="sidebar-filter-note"><span>Only {filterName}</span><button type="button" onClick={() => setProjectFilter(undefined)}>Show all</button></div>}
      <nav id="threads-nav" className="thread-list" aria-label="Threads" tabIndex={navigableThreads.length === 0 ? 0 : undefined} ref={navRef} data-drop={dropTarget === '' || undefined} {...dropOn(null)}>
        {pinned.length > 0 && shelf('pinned', 'Pinned', size(pinned), pinnedOpen, () => entries(pinned, 'pinned'))}
        {entries(recent)}
        {(older.length > 0 || filteredArchive.length > 0) && <div className="thread-shelves-end">
          {older.length > 0 && shelf('older', 'Older', size(older), olderOpen, () => entries(older, 'older'))}
          {filteredArchive.length > 0 && shelf('archived', 'Archived', filteredArchive.length, archivedOpen, () => filteredArchive.map(item => row(item, 'archived')))}
        </div>}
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
