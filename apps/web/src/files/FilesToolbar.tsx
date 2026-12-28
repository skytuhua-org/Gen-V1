import { useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Copy,
  Download,
  MoreHorizontal,
  RefreshCw,
  Search,
  SquareTerminal,
} from 'lucide-react';
import { ActionMenu, type ActionMenuItem } from '../../../../packages/ui-shell/ActionMenu';
import { toast } from '../../../../packages/ui-shell/Toast';
import { displayFilePath, type FilesEntry } from './files-entry';
import { fileMenuItems, type FileMenuAction } from './FileContextMenu';

export interface FilesToolbarAction {
  id: string;
  label: string;
  icon?: ReactNode;
  checked?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export function FilesToolbar({
  source,
  path,
  parts,
  selected,
  selector,
  filter,
  onFilterChange,
  filterId,
  onDirectory,
  onBackFromFile,
  onRefresh,
  terminalProof,
  terminalPending,
  onOpenTerminal,
  previewControls,
  headerActions,
  download,
  copyTarget,
  contentCopy,
  extraMenuItems,
  desktopActions,
  moreAnchorRef,
}: {
  source: 'project' | 'granted';
  path: string;
  parts: string[];
  selected: FilesEntry | null;
  selector?: ReactNode;
  filter: string;
  onFilterChange: (value: string) => void;
  filterId: string;
  onDirectory: (next: string) => void;
  onBackFromFile: () => void;
  onRefresh: () => void;
  terminalProof?: string;
  terminalPending?: boolean;
  onOpenTerminal?: () => void;
  previewControls?: ReactNode;
  headerActions?: ReactNode;
  download?: string;
  copyTarget?: { text: string; label: string };
  contentCopy?: { text: string; label: string };
  extraMenuItems?: FilesToolbarAction[];
  desktopActions?: { run: (entry: FilesEntry, action: FileMenuAction) => Promise<void> };
  moreAnchorRef?: React.RefObject<HTMLButtonElement | null>;
}) {
  const [menuOpen, setMenuOpen] = useState(false);

  const copyText = (target: { text: string; label: string }) => {
    void navigator.clipboard
      .writeText(target.text)
      .then(() => toast('Copied.', { tone: 'success' }))
      .catch(() => toast('Copy failed. Try again.', { tone: 'error' }));
  };

  if (selected) {
    const items: ActionMenuItem[] = [
      ...(extraMenuItems ?? []).map(item => ({
        id: item.id,
        label: item.label,
        icon: item.icon,
        checked: item.checked,
        disabled: item.disabled,
        onSelect: item.onSelect,
      })),
      ...(copyTarget
        ? [
            {
              id: 'copy-path',
              label: copyTarget.label,
              icon: <Copy size={14} aria-hidden="true" />,
              onSelect: () => copyText(copyTarget),
            },
          ]
        : []),
      ...(contentCopy
        ? [
            {
              id: 'copy-content',
              label: contentCopy.label,
              icon: <Copy size={14} aria-hidden="true" />,
              onSelect: () => copyText(contentCopy),
            },
          ]
        : []),
      ...(download
        ? [
            {
              id: 'download',
              label: 'Download',
              icon: <Download size={14} aria-hidden="true" />,
              onSelect: () => {
                const link = document.createElement('a');
                link.href = download;
                link.download = selected.name;
                document.body.append(link);
                link.click();
                link.remove();
              },
            },
          ]
        : []),
      ...(desktopActions
        ? fileMenuItems(selected).map(item => ({
            id: item.id,
            label: item.label,
            icon: item.icon,
            title: item.title,
            disabled: item.disabled,
            onSelect: () => {
              void desktopActions.run(selected, item.id);
            },
          }))
        : []),
      {
        id: 'refresh-file',
        label: 'Refresh',
        icon: <RefreshCw size={14} aria-hidden="true" />,
        onSelect: onRefresh,
      },
    ];

    return (
      <div className="files-toolbar panel-toolbar" data-mode="file">
        <span className="panel-toolbar-main">
          <button
            type="button"
            className="icon-button"
            aria-label="Back to files"
            title="Back to files"
            onClick={onBackFromFile}
          >
            <ArrowLeft size={14} aria-hidden="true" />
          </button>
          <span className="files-toolbar-path" title={displayFilePath(selected.path)}>
            {displayFilePath(selected.path)}
          </span>
        </span>
        <span className="panel-toolbar-actions">
          {previewControls}
          {headerActions}
          {items.length > 0 && (
            <ActionMenu
              iconOnly
              anchorRef={moreAnchorRef}
              label="File actions"
              title="File actions"
              icon={<MoreHorizontal size={15} aria-hidden="true" />}
              open={menuOpen}
              onOpenChange={setMenuOpen}
              items={items}
            />
          )}
        </span>
      </div>
    );
  }

  return (
    <div className="files-toolbar panel-toolbar" data-mode="browse">
      <span className="panel-toolbar-main files-browse-main">
        {selector}
        {path && (
          <>
            <button
              type="button"
              className="icon-button"
              aria-label="Parent directory"
              title={`Up from ${displayFilePath(path)}`}
              onClick={() => onDirectory(parts.slice(0, -1).join('/'))}
            >
              <ArrowLeft size={14} aria-hidden="true" />
            </button>
            <span className="files-toolbar-folder" title={displayFilePath(path)}>
              {displayFilePath(parts.at(-1) ?? path)}
            </span>
          </>
        )}
        <span className="files-search-field">
          <Search size={13} aria-hidden="true" />
          <input
            id={filterId}
            type="search"
            value={filter}
            onChange={event => onFilterChange(event.target.value)}
            placeholder="Filter this folder"
            aria-label="Filter this folder"
            spellCheck={false}
          />
        </span>
      </span>
      <span className="panel-toolbar-actions">
        {onOpenTerminal && terminalProof && (
          <button
            type="button"
            className="icon-button"
            disabled={terminalPending}
            aria-busy={terminalPending || undefined}
            aria-label="Open terminal here"
            title="Open terminal here"
            onClick={onOpenTerminal}
          >
            <SquareTerminal size={14} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label={source === 'project' ? 'Refresh' : 'Refresh granted files'}
          title="Refresh files"
          onClick={onRefresh}
        >
          <RefreshCw size={14} aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}
