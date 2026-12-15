import { useState, type MouseEvent, type RefObject } from 'react';
import {
  BarChart3,
  Download,
  FolderPlus,
  GitPullRequest,
  ListFilter,
  PanelLeftClose,
  Search,
  Settings2,
  SquarePen,
  X,
} from 'lucide-react';
import type { ThreadNavigationRow as Thread } from '../../../packages/contracts/shell-read-models';
import type { UiPreferences } from '../../../packages/contracts/preferences';
import type { ShellLayout } from './shell-layout';
import { ariaKeyShortcuts, shortcutKeys } from './keyboard-bindings';
import { useUpdateControl } from './UpdateControl';
import { useWorkspace } from './workspace-context';
import { GenMark } from './GenMark';
import { ActionMenu } from '../../../packages/ui-shell/ActionMenu';
import { REORDER_PAUSED } from './sidebar-reorder';

type SidebarThreadFilter = 'all' | 'working' | 'waiting';

/** Brand, update, search, filter and thread-creation chrome for the sidebar.
 * Thread-row ordering and projection stay in ShellSidebar; this boundary owns
 * only the persistent navigation controls and their keyboard/status custody. */
export function ShellSidebarChrome({
  mobile,
  open,
  layout,
  preferences,
  searchRef,
  search,
  setSearch,
  close,
  toggleCollapsed,
  loaded,
  creating,
  create,
  settings,
  onOpenPullRequests,
  onOpenBackgroundWork,
  onOpenUsage,
  onConnectProject,
  filter,
  setFilter,
  filterMenuOpen,
  setFilterMenuOpen,
  locked,
  reorderPauseId,
  reorderNotice,
  liveStatus,
  searchStatus,
  navigableThreads,
  focusThreadRow,
  select,
  closeThreadMenus,
}: {
  mobile: boolean;
  open: boolean;
  layout: ShellLayout;
  preferences: UiPreferences;
  searchRef: RefObject<HTMLInputElement | null>;
  search: string;
  setSearch: (value: string) => void;
  close: () => void;
  toggleCollapsed: (event: MouseEvent<HTMLButtonElement>) => void;
  loaded: boolean;
  creating: boolean;
  create: () => void;
  settings: () => void;
  onOpenPullRequests?: () => void;
  onOpenBackgroundWork?: () => void;
  onOpenUsage?: () => void;
  onConnectProject?: () => void;
  filter: SidebarThreadFilter;
  setFilter: (value: SidebarThreadFilter) => void;
  filterMenuOpen: boolean;
  setFilterMenuOpen: (open: boolean) => void;
  locked: boolean;
  reorderPauseId: string;
  reorderNotice?: string;
  liveStatus: string;
  searchStatus: string;
  navigableThreads: Thread[];
  focusThreadRow: (index: number) => void;
  select: (id: string) => void;
  closeThreadMenus: () => void;
}) {
  const workspace = useWorkspace();
  const [appMenuOpen, setAppMenuOpen] = useState(false);
  const update = useUpdateControl();

  return (
    <>
      <div className="brand-row">
        <span className="brand-mark">
          <GenMark />
        </span>
        <strong>Gen V1</strong>
        <span className="sidebar-app-actions">
          <ActionMenu label="App controls" icon={<Settings2 size={16}/>} iconOnly open={appMenuOpen} onOpenChange={setAppMenuOpen} items={[
            {id:'settings',label:'Settings',accessibleLabel:'Settings',shortcut:shortcutKeys(preferences.keybindings.openSettings),onSelect:settings},
            {id:'pull-requests',label:'Pull requests',icon:<GitPullRequest size={15}/>,onSelect:onOpenPullRequests??(()=>workspace.setActiveTab('linked-pull-requests'))},
            ...(onOpenBackgroundWork?[{id:'background-work',label:'Background work',onSelect:onOpenBackgroundWork}]:[]),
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
                  closeThreadMenus();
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
        {reorderNotice ?? liveStatus}
      </div>
      <div className="sidebar-search-meta" aria-hidden="true">{locked ? `${searchStatus} · Reordering paused` : searchStatus}</div>
      {filter !== 'all' && (
        <div className="sidebar-filter-chip">
          <span>Showing {filter} threads</span>
          <button type="button" className="icon-button" aria-label="Clear thread filter" title="Show all threads" onClick={() => setFilter('all')}><X size={12} /></button>
        </div>
      )}
    </>
  );
}
