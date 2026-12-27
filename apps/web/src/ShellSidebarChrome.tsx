import type { MouseEvent, ReactNode, RefObject } from 'react';
import { PanelLeftClose, Search, SquarePen, X } from 'lucide-react';
import type { ThreadNavigationRow as Thread } from '../../../packages/contracts/shell-read-models';
import type { UiPreferences } from '../../../packages/contracts/preferences';
import type { ShellLayout } from './shell-layout';
import { ariaKeyShortcuts, shortcutKeys } from './keyboard-bindings';
import { GenMark } from './GenMark';

/** Brand, search, collapse and new-thread chrome for the sidebar. */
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
  filter,
  liveStatus,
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
  filter?: ReactNode;
  liveStatus: string;
  navigableThreads: Thread[];
  focusThreadRow: (index: number) => void;
  select: (id: string) => void;
  closeThreadMenus: () => void;
}) {
  return (
    <>
      <div className="brand-row">
        <span className="brand-mark">
          <GenMark />
        </span>
        <strong>Gen V1</strong>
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
          <Search size={15} aria-hidden="true" />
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
        {filter}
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
      <div className="sr-only" role="status" aria-atomic="true">
        {liveStatus}
      </div>
    </>
  );
}
