import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  AlertCircle,
  ChevronRight,
  File,
  Folder,
  FolderOpen,
  Search,
  SquareTerminal,
} from 'lucide-react';
import { PanelEmptyState, useDelayedLoading } from '../PanelEmptyState';
import { FilesSkeleton } from './FilesSkeleton';
import { formatExactBytes, formatFileSize } from './file-size';
import { displayFilePath, type FilesEntry } from './files-entry';
import { FileContextMenu, type FileMenuAction } from './FileContextMenu';
import { FilesToolbar, type FilesToolbarAction } from './FilesToolbar';
import type { FilesRead } from './useFilesRead';
import './files.css';

export { displayFilePath, type FilesEntry } from './files-entry';
export interface TerminalLaunch {
  pending: boolean;
  error: string | null;
  open: (path: string, proof: string) => void;
  onRetry: () => void;
}

export function FilesView({
  source,
  path,
  folder,
  selected,
  preview,
  selector,
  download,
  headerActions,
  dirtyPath,
  onPreviewKeyDown,
  copyTarget,
  contentCopy,
  extraMenuItems,
  previewFocusNonce,
  limitNote,
  terminalLaunch,
  fileActions,
  revealVersion,
  onDirectory,
  onSelect,
  onBackFromFile,
  onRefresh,
  onRetryFolder,
  onRetryFile,
  moreAnchorRef,
}: {
  source: 'project' | 'granted';
  rootLabel?: string;
  path: string;
  folder: FilesRead<{ entries: FilesEntry[]; terminalDirectoryProof?: string }>;
  selected: FilesEntry | null;
  preview: FilesRead<unknown> & { body: ReactNode; controls?: ReactNode };
  selector?: ReactNode;
  download?: string;
  headerActions?: ReactNode;
  dirtyPath?: string;
  onPreviewKeyDown?: React.KeyboardEventHandler<HTMLElement>;
  copyTarget?: { text: string; label: string };
  contentCopy?: { text: string; label: string };
  extraMenuItems?: FilesToolbarAction[];
  previewFocusNonce?: number;
  limitNote?: string;
  fileActions?: {
    run: (entry: FilesEntry, action: FileMenuAction) => Promise<void>;
  };
  terminalLaunch?: TerminalLaunch;
  revealVersion?: number;
  onDirectory: (path: string) => void;
  onSelect: (entry: FilesEntry) => void;
  onBackFromFile?: () => void;
  onRefresh: () => void;
  onRetryFolder: () => void;
  onRetryFile: () => void;
  moreAnchorRef?: React.RefObject<HTMLButtonElement | null>;
}) {
  const previewContentElement = useRef<HTMLDivElement>(null);
  const previewFocusRequested = useRef(false);
  const lastFocusNonce = useRef(previewFocusNonce);
  useLayoutEffect(() => {
    if (previewFocusNonce !== undefined && previewFocusNonce !== lastFocusNonce.current) {
      lastFocusNonce.current = previewFocusNonce;
      previewFocusRequested.current = true;
    }
    if (previewFocusRequested.current && selected) {
      previewContentElement.current?.focus({ preventScroll: true });
      previewFocusRequested.current = false;
    }
  });

  const [filter, setFilter] = useState('');
  const [rowMenu, setRowMenu] = useState<{
    entry: FilesEntry;
    point: { x: number; y: number } | null;
  } | null>(null);
  const listId = useId();
  const filterId = useId();
  const menuAnchor = useRef<HTMLButtonElement | null>(null);
  const actions = source === 'project' ? fileActions : undefined;
  const showFolderSkeleton = useDelayedLoading(!folder.value && folder.pending);
  const showPreviewSkeleton = useDelayedLoading(!preview.value && preview.pending);

  const openRowMenu = (
    event: React.MouseEvent<HTMLButtonElement> | React.KeyboardEvent<HTMLButtonElement>,
    entry: FilesEntry,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    menuAnchor.current = event.currentTarget;
    setRowMenu({
      entry,
      point:
        event.type === 'contextmenu'
          ? { x: (event as React.MouseEvent).clientX, y: (event as React.MouseEvent).clientY }
          : null,
    });
  };

  const entries = folder.value?.entries ?? [];
  const visible = entries.filter(entry =>
    entry.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  const directory = (next: string) => {
    setFilter('');
    setRowMenu(null);
    onDirectory(next);
  };

  const handleBackFromFile = () => {
    if (onBackFromFile) onBackFromFile();
    else onDirectory(path);
  };

  useEffect(() => {
    if (revealVersion) {
      setFilter('');
      previewFocusRequested.current = true;
    }
  }, [revealVersion]);

  const parts = path.split('/').filter(Boolean);

  return (
    <div
      className={`files-surface ${source === 'project' ? 'live-files' : 'granted-files'}`}
      data-has-selection={selected ? 'true' : 'false'}
    >
      <FilesToolbar
        source={source}
        path={path}
        parts={parts}
        selected={selected}
        selector={selector}
        filter={filter}
        onFilterChange={setFilter}
        filterId={filterId}
        onDirectory={directory}
        onBackFromFile={handleBackFromFile}
        onRefresh={onRefresh}
        terminalProof={folder.value?.terminalDirectoryProof}
        terminalPending={terminalLaunch?.pending}
        onOpenTerminal={
          terminalLaunch && folder.value?.terminalDirectoryProof
            ? () => terminalLaunch.open(path, folder.value!.terminalDirectoryProof!)
            : undefined
        }
        previewControls={preview.controls}
        headerActions={headerActions}
        download={download}
        copyTarget={copyTarget}
        contentCopy={contentCopy}
        extraMenuItems={extraMenuItems}
        desktopActions={actions}
        moreAnchorRef={moreAnchorRef}
      />

      {terminalLaunch?.pending && (
        <p className="files-banner" role="status">Opening terminal…</p>
      )}
      {terminalLaunch?.error && (
        <div className="files-banner files-error" role="alert">
          <p>{terminalLaunch.error}</p>
          <button type="button" className="quiet" onClick={terminalLaunch.onRetry}>Retry</button>
          <button type="button" className="quiet" onClick={onRefresh}>Refresh</button>
        </div>
      )}

      <div className="files-content" data-selected={selected ? 'true' : 'false'}>
        <nav
          className="files-directory"
          id={listId}
          aria-label={source === 'project' ? 'Project files' : 'Granted files'}
          aria-busy={folder.pending}
        >
          {folder.error && !folder.value ? (
            <PanelEmptyState
              role="alert"
              icon={<AlertCircle size={22} />}
              message={folder.error}
              action={
                <button type="button" className="secondary" onClick={onRetryFolder}>
                  Retry
                </button>
              }
            />
          ) : (
            <div className="files-list" tabIndex={0} aria-label="Folder entries">
              {folder.error && folder.value && (
                <div className="files-banner files-error" role="alert">
                  <p>{folder.error}</p>
                  <button type="button" className="quiet" onClick={onRetryFolder}>Retry</button>
                </div>
              )}
              {showFolderSkeleton && <FilesSkeleton />}
              {visible.length > 0 && (
                <ul>
                  {visible.map(entry => (
                    <li key={entry.path}>
                      <button
                        type="button"
                        title={displayFilePath(entry.path)}
                        aria-current={selected?.path === entry.path ? 'true' : undefined}
                        aria-haspopup={actions ? 'menu' : undefined}
                        data-menu-open={rowMenu?.entry.path === entry.path || undefined}
                        onContextMenu={actions ? event => openRowMenu(event, entry) : undefined}
                        onKeyDown={
                          actions
                            ? event => {
                                if (
                                  event.key === 'ContextMenu' ||
                                  (event.key === 'F10' && event.shiftKey)
                                ) {
                                  openRowMenu(event, entry);
                                }
                              }
                            : undefined
                        }
                        onClick={() => {
                          if (entry.kind === 'directory') directory(entry.path);
                          else {
                            previewFocusRequested.current = true;
                            onSelect(entry);
                          }
                        }}
                      >
                        {entry.kind === 'directory' ? (
                          <Folder size={14} className="files-entry-icon" aria-hidden="true" />
                        ) : (
                          <File size={14} className="files-entry-icon" aria-hidden="true" />
                        )}
                        <span className="files-entry-name">{displayFilePath(entry.name)}</span>
                        {entry.path === dirtyPath && (
                          <span
                            className="files-dirty-dot"
                            title="Unsaved changes"
                            aria-label="Unsaved changes"
                          />
                        )}
                        {entry.kind === 'directory' ? (
                          <ChevronRight size={12} className="files-entry-chevron" aria-hidden="true" />
                        ) : entry.bytes !== undefined ? (
                          <small title={formatExactBytes(entry.bytes)}>
                            {formatFileSize(entry.bytes)}
                          </small>
                        ) : null}
                        <span className="sr-only">{entry.kind === 'directory' ? 'folder' : 'file'}</span>
                      </button>
                      {terminalLaunch && entry.terminalDirectoryProof && (
                        <button
                          type="button"
                          className="files-entry-action"
                          title={`Open terminal here: ${displayFilePath(entry.name)}`}
                          aria-label={`Open terminal here: ${displayFilePath(entry.name)}`}
                          disabled={terminalLaunch.pending}
                          aria-busy={terminalLaunch.pending}
                          onClick={() =>
                            terminalLaunch.open(entry.path, entry.terminalDirectoryProof!)
                          }
                        >
                          <SquareTerminal size={13} aria-hidden="true" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {folder.value && !folder.pending && !folder.error && visible.length === 0 && (
                <PanelEmptyState
                  className="files-folder-empty"
                  icon={filter.trim() ? <Search size={22} /> : <FolderOpen size={22} />}
                  message={filter.trim() ? 'Nothing in this folder matches.' : 'This folder is empty.'}
                  action={
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => (filter.trim() ? setFilter('') : onRefresh())}
                    >
                      {filter.trim() ? 'Clear search' : 'Refresh'}
                    </button>
                  }
                />
              )}
              {limitNote && <p className="files-message files-limit">{limitNote}</p>}
            </div>
          )}
        </nav>

        {selected && (
          <section
            className="files-preview"
            aria-label="File content"
            aria-busy={preview.pending}
            onKeyDown={onPreviewKeyDown}
          >
            <div
              className="files-preview-content"
              ref={previewContentElement}
              tabIndex={0}
              aria-label="File preview"
            >
              {preview.error && !preview.value ? (
                <PanelEmptyState
                  role="alert"
                  icon={<AlertCircle size={22} />}
                  message={preview.error}
                  action={
                    preview.errorCode === 'RESOURCE_LIMIT' ? undefined : (
                      <button type="button" className="secondary" onClick={onRetryFile}>
                        Retry
                      </button>
                    )
                  }
                />
              ) : (
                <>
                  {preview.error && Boolean(preview.value) && (
                    <div className="files-banner files-error" role="alert">
                      <p>{preview.error}</p>
                      <button type="button" className="quiet" onClick={onRetryFile}>Retry</button>
                    </div>
                  )}
                  {showPreviewSkeleton && <FilesSkeleton />}
                  {preview.body}
                </>
              )}
            </div>
          </section>
        )}
      </div>

      {actions && rowMenu && (
        <FileContextMenu
          entry={rowMenu.entry}
          anchor={menuAnchor}
          getAnchorRect={
            rowMenu.point
              ? () => ({
                  left: rowMenu.point!.x,
                  right: rowMenu.point!.x,
                  top: rowMenu.point!.y,
                  bottom: rowMenu.point!.y,
                })
              : undefined
          }
          open
          onClose={() => setRowMenu(null)}
          run={action => {
            void actions.run(rowMenu.entry, action);
          }}
        />
      )}
    </div>
  );
}
