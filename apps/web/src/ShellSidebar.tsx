import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type RefObject } from 'react';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Circle,
  FileDown,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Settings,
} from 'lucide-react';
import { displayThreadTitle } from './thread-title';
import { threadSearchTitleParts } from './thread-search';
import type { ThreadNavigationRow as Thread } from '../../../packages/contracts/shell-read-models';
import type { UiPreferences } from '../../../packages/contracts/preferences';
import type { ShellLayout } from './shell-layout';
import { ariaKeyShortcuts } from './keyboard-bindings';
import { shortcutKeys } from './keyboard-bindings';
import { MotionRegion } from './task-motion';
import { projectColor } from './project-colors';
import { ActionMenu } from '../../../packages/ui-shell/ActionMenu';
import { toast } from '../../../packages/ui-shell/Toast';
import { downloadThreadMarkdown } from './thread-export-api';
import { useUpdateControl } from './UpdateControl';
import { ShellSidebarChrome } from './ShellSidebarChrome';
import './sidebar-context.css';

const PROJECT_VISIBLE_LIMIT = 6;

const threadAge = (value: string, now: number) => {
  const date = Date.parse(value);
  if (!Number.isFinite(date)) return 'Unknown';
  const minutes = Math.max(0, Math.floor((now - date) / 60000));
  return minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
};

export const threadStatus = (thread: Thread) =>
  thread.runId || thread.status === 'working'
    ? 'Working'
    : thread.status === 'awaiting_input'
      ? 'Your input'
      : thread.status === 'failed'
        ? 'Failed'
        : thread.status === 'ready'
          ? 'Ready'
          : thread.status.charAt(0).toUpperCase() + thread.status.slice(1);

export const threadRowLabel = (thread: Thread) =>
  `${displayThreadTitle(thread)} ${threadStatus(thread)}${thread.presentation?.unread ? ' Unread' : ''}${thread.presentation?.pinned ? ' Pinned' : ''}`;

const announcementTitle = (thread: Thread) => {
  const title = displayThreadTitle(thread);
  return title.length > 60 ? `${title.slice(0, 57)}…` : title;
};

export type ProjectBucket = {
  key: string;
  label: string;
  projectId: string | undefined;
  rows: Thread[];
};

const projectSectionKey = (item: Thread) =>
  item.projectId ? `project:id:${item.projectId}` : item.projectName ? `project:name:${item.projectName}` : 'project:personal';

export function projectMonogram(name?: string | null): string {
  const cleaned = (name ?? '').trim();
  if (!cleaned) return 'CV';
  const parts = cleaned.split(/[\s._/-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  const word = (parts[0] ?? '').replace(/[^A-Za-z0-9]/g, '');
  if (!word) return 'CV';
  return word.slice(0, 2).toUpperCase();
}

export function groupSidebarThreads(matching: Thread[], projectOrder: UiPreferences['projectOrder'] = 'recent'): {
  pinned: Thread[];
  projects: ProjectBucket[];
} {
  const pinned = matching.filter(item => Boolean(item.presentation?.pinned));
  const groups = new Map<string, { bucket: ProjectBucket; earliest: string; latest: string }>();
  for (const item of matching) {
    if (item.presentation?.pinned) continue;
    const key = projectSectionKey(item);
    const group = groups.get(key);
    if (!group) {
      groups.set(key, {
        bucket: { key, label: item.projectName || 'Personal', projectId: item.projectId ?? undefined, rows: [item] },
        earliest: item.createdAt,
        latest: item.updatedAt,
      });
    } else {
      group.bucket.rows.push(item);
      if (item.createdAt < group.earliest) group.earliest = item.createdAt;
      if (item.updatedAt > group.latest) group.latest = item.updatedAt;
    }
  }
  const projects = [...groups.values()]
    .sort((a, b) => projectOrder === 'created' ? a.earliest.localeCompare(b.earliest) : b.latest.localeCompare(a.latest))
    .map(entry => ({
      ...entry.bucket,
      rows: entry.bucket.rows.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    }));
  return { pinned, projects };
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
  positionalShortcuts = false,
}: {
  elementRef: RefObject<HTMLElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
  mobile: boolean;
  open: boolean;
  layout: ShellLayout;
  preferences: UiPreferences;
  matching: Thread[];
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
  /** An omitted project means the current one; null means no project. */
  create: (projectId?: string | null) => void;
  settings: () => void;
  presentation: (thread: Thread, value: NonNullable<Thread['presentation']>) => Promise<boolean>;
  rename: (thread: Thread) => void;
  archive: (id: string) => void;
  positionalShortcuts?: boolean;
}) {
  const update = useUpdateControl();
  const [menuId, setMenuId] = useState<string | null>(null);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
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
  }, [search, expandedProjects, layout.folded]);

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

  const { pinned, projects } = groupSidebarThreads(matching, preferences.projectOrder);
  const searching = search.trim().length > 0;
  const visibleRowsFor = (bucket: ProjectBucket) =>
    searching || expandedProjects[bucket.key] ? bucket.rows : bucket.rows.slice(0, PROJECT_VISIBLE_LIMIT);

  const navigableThreads = [
    ...(layout.folded.pinned ? [] : pinned),
    ...projects.filter(bucket => !(layout.folded[bucket.key] ?? false)).flatMap(visibleRowsFor),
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
    onRowOrderRef.current?.(navigableThreads.map(item => item.id));
  }, [rowOrderKey]);

  const searchStatus = loaded && !matching.length
    ? (searching ? 'No matching threads.' : 'Your threads will appear here.')
    : searching ? `${matching.length} matching ${matching.length === 1 ? 'thread' : 'threads'}`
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
  const pinnedKey = pinned.map(item => item.id).join(',');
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

  const renderStatusOrAge = (item: Thread) => {
    const isWorking = Boolean(item.runId) || item.status === 'working';
    if (isWorking) return <span className="thread-run-badge" title="Working" aria-hidden="true" />;
    if (item.status === 'awaiting_input') return <span className="pending-dot" title="Needs you" aria-hidden="true" />;
    if (item.status === 'failed') return <span className="thread-failed-dot" title="Failed" aria-hidden="true" />;
    if (item.presentation?.unread) return <span className="unread-dot" title="Unread" aria-hidden="true" />;
    return <time dateTime={item.updatedAt}>{threadAge(item.updatedAt, now)}</time>;
  };

  const row = (item: Thread) => {
    const positionalIndex = navigableIndexes.get(item.id);
    const positionalShortcut = positionalShortcuts && positionalIndex !== undefined && positionalIndex < 9
      ? ariaKeyShortcuts([`thread-sidebar-${positionalIndex + 1}`], preferences.keybindings)
      : '';
    return (
      <div
        key={item.id}
        data-thread-id={item.id}
        className={`sidebar-thread-row sidebar-single-line-row ${item.id === selectedId ? 'active' : ''}`}
        style={{ '--project-color': projectColor({ kind: 'local' }, item.projectId, preferences.projectColors) } as CSSProperties}
        onFocus={() => setFocusedThreadId(item.id)}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusedThreadId(null); }}
      >
        <button
          type="button"
          className="thread-item"
          data-escape-scope="true"
          aria-keyshortcuts={positionalShortcut || undefined}
          aria-label={threadRowLabel(item)}
          aria-current={item.id === selectedId ? 'page' : undefined}
          tabIndex={navigableIndexes.get(item.id) === rovingThreadIndex ? 0 : -1}
          onFocus={() => {
            const index = navigableIndexes.get(item.id);
            if (index !== undefined) setActiveThreadIndex(index);
          }}
          onKeyDown={event => {
            if (document.querySelector('dialog[open]')) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              searchRef.current?.focus();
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
            }
          }}
          onClick={() => {
            select(item.id);
            setMenuId(null);
          }}
        >
          <span className="thread-item-title">
            <span className="thread-item-title-text">
              {threadSearchTitleParts(displayThreadTitle(item), search).map((part, index) =>
                part.marked ? <mark key={index} className="thread-search-hit">{part.text}</mark> : part.text)}
            </span>
          </span>
          <span className="thread-item-meta" data-thread-state={item.runId ? 'working' : item.status}>
            {renderStatusOrAge(item)}
          </span>
          <span className="sr-only thread-item-state">{threadStatus(item)}</span>
        </button>
        <span className="sidebar-thread-actions">
          <button
            type="button"
            className="sidebar-row-action"
            aria-label={`Archive ${displayThreadTitle(item)}`}
            title={item.runId ? 'Stop the task before archiving.' : 'Archive'}
            disabled={Boolean(item.runId)}
            tabIndex={focusedThreadId === item.id ? 0 : -1}
            onClick={() => archive(item.id)}
          >
            <Archive size={13} aria-hidden="true" />
          </button>
          {renderMenu(item)}
        </span>
      </div>
    );
  };

  const animateFold = preferences.panelAnimations && preferences.motionDuration > 0;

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
        create={() => create()}
        liveStatus={liveStatus}
        navigableThreads={navigableThreads}
        focusThreadRow={focusThreadRow}
        select={select}
        closeThreadMenus={() => setMenuId(null)}
      />
      <nav id="threads-nav" className="thread-list" aria-label="Threads" tabIndex={navigableThreads.length === 0 ? 0 : undefined} ref={navRef}>
        {pinned.length > 0 && (
          <section className="thread-group thread-group-pinned">
            <h2>
              <button
                type="button"
                aria-expanded={!(layout.folded.pinned ?? false)}
                onClick={() => { setMenuId(null); setFolded('pinned', !(layout.folded.pinned ?? false)); }}
              >
                <ChevronRight size={11} aria-hidden="true" />
                <span>Pinned</span>
                <small>{pinned.length}</small>
              </button>
            </h2>
            <MotionRegion open={!(layout.folded.pinned ?? false)} animate={animateFold} className="thread-group-content">
              {pinned.map(row)}
            </MotionRegion>
          </section>
        )}
        {projects.map(bucket => {
          const folded = layout.folded[bucket.key] ?? false;
          const visible = visibleRowsFor(bucket);
          const expanded = Boolean(expandedProjects[bucket.key]);
          const hiddenCount = bucket.rows.length - PROJECT_VISIBLE_LIMIT;
          return (
            <section key={bucket.key} className="thread-group thread-group-project">
              <h2 className="thread-group-heading">
                <button
                  type="button"
                  aria-expanded={!folded}
                  onClick={() => { setMenuId(null); setFolded(bucket.key, !folded); }}
                >
                  <ChevronRight size={11} aria-hidden="true" />
                  <span className="thread-group-project-label">{bucket.label}</span>
                  <small>{bucket.rows.length}</small>
                </button>
                <button
                  type="button"
                  className="icon-button thread-group-new"
                  aria-label={`New thread in ${bucket.label}`}
                  title={`New thread in ${bucket.label}`}
                  disabled={!loaded || creating}
                  onClick={() => create(bucket.projectId ?? null)}
                >
                  <Plus size={13} aria-hidden="true" />
                </button>
              </h2>
              <MotionRegion open={!folded} animate={animateFold} className="thread-group-content">
                {visible.map(row)}
                {!searching && hiddenCount > 0 && (
                  <button
                    type="button"
                    className="sidebar-show-more"
                    onClick={() => setExpandedProjects(current => ({ ...current, [bucket.key]: !expanded }))}
                  >
                    <ChevronDown size={11} className={expanded ? 'is-expanded' : ''} aria-hidden="true" />
                    <span>{expanded ? 'Show fewer' : `Show ${hiddenCount} more`}</span>
                  </button>
                )}
              </MotionRegion>
            </section>
          );
        })}
        {loaded && !matching.length && (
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
          <kbd className="sidebar-settings-shortcut" aria-hidden="true">{shortcutKeys(preferences.keybindings.openSettings)}</kbd>
        </button>
      </div>
    </aside>
  );
}
