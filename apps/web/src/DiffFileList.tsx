import type { RefObject } from 'react';
import { ChevronRight, Minus, Plus, Trash2 } from 'lucide-react';
import type { GitFile, GitStatus } from '../../../packages/workspace/tools.ts';
import { splitDiffLines } from './diff-line-kind';
import { fileDiffText, isUnmerged, isUnstaged, porcelainStatus } from './diff-panel-utils';

export function DiffFileList({
  value,
  files,
  selectedPath,
  leaving,
  canWrite,
  pending,
  runActive,
  rowRefs,
  isFileExpanded,
  onToggleFile,
  onApplyPaths,
  onDiscard,
}: {
  value: GitStatus;
  files: GitFile[];
  selectedPath: string | null;
  leaving: string;
  canWrite: boolean;
  pending: boolean;
  runActive?: boolean;
  rowRefs: RefObject<Map<string, HTMLLIElement>>;
  isFileExpanded: (path: string, index: number) => boolean;
  onToggleFile: (path: string, index: number) => void;
  onApplyPaths: (type: string, paths: string[]) => void;
  onDiscard: (file: GitFile) => void;
}) {
  return (
    <ul className="diff-file-list" aria-label="Changed files">
      {files.map((file, index) => {
        const isSelected = selectedPath === file.path;
        const expanded = isFileExpanded(file.path, index);
        const diffText = expanded ? fileDiffText(value, file) : '';
        const lines = diffText.trim() ? splitDiffLines(diffText).filter(line => line.kind !== 'header') : [];
        const unstaged = isUnstaged(file);
        const conflict = isUnmerged(file);
        return (
          <li
            key={file.path}
            ref={node => {
              if (node) rowRefs.current.set(file.path, node);
              else rowRefs.current.delete(file.path);
            }}
            className="diff-file-item"
            data-selected={isSelected || undefined}
            data-expanded={expanded || undefined}
            data-leaving={leaving === file.path || undefined}
          >
            <div className="diff-file-row">
              <button
                type="button"
                className="diff-file-toggle"
                aria-expanded={expanded}
                aria-current={isSelected ? 'true' : undefined}
                title={`${file.oldPath ? file.oldPath + ' → ' : ''}${file.path}`}
                onClick={() => onToggleFile(file.path, index)}
              >
                <ChevronRight size={13} className="diff-file-chevron" aria-hidden="true" />
                <span className="changes-file-path">
                  {file.oldPath ? file.oldPath + ' → ' : ''}
                  {file.path}
                </span>
                {file.staged && !conflict && <span className="changes-staged-badge">Staged</span>}
                <small className="live-change-status" data-conflict={conflict || undefined} title={`${file.index}${file.worktree}`}>
                  {conflict ? 'Conflict' : file.binary ? 'Binary' : porcelainStatus(file.index, file.worktree)}
                </small>
                {!file.binary && (file.added != null || file.removed != null) && (
                  <small className="live-change-count">
                    {file.added != null ? <span className="changes-added">+{file.added}</span> : null}
                    {file.added != null && file.removed != null ? ' ' : null}
                    {file.removed != null ? <span className="changes-removed">−{file.removed}</span> : null}
                  </small>
                )}
              </button>
              {canWrite && (
                <span className="diff-file-actions">
                  {unstaged ? (
                    <button
                      type="button"
                      className="icon-button diff-row-action"
                      disabled={pending}
                      aria-label={`Stage ${file.path}`}
                      title={conflict ? 'Mark as resolved' : 'Stage file'}
                      onClick={event => {
                        event.stopPropagation();
                        onApplyPaths('stage', [file.path]);
                      }}
                    >
                      <Plus size={13} aria-hidden="true" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="icon-button diff-row-action"
                      disabled={pending}
                      aria-label={`Unstage ${file.path}`}
                      title="Unstage file"
                      onClick={event => {
                        event.stopPropagation();
                        onApplyPaths('unstage', [file.path]);
                      }}
                    >
                      <Minus size={13} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-button diff-row-action"
                    disabled={pending || runActive === true}
                    aria-label={`Discard ${file.path}`}
                    title={runActive ? 'Stop the run to discard files.' : 'Discard changes'}
                    onClick={event => {
                      event.stopPropagation();
                      onDiscard(file);
                    }}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </span>
              )}
            </div>
            {expanded && (
              <div className="diff-file-body">
                {file.staged && unstaged && !conflict && <p className="diff-file-note">Showing unstaged edits</p>}
                {file.binary ? (
                  <p className="diff-file-note">Binary file — no text diff available.</p>
                ) : file.untracked ? (
                  <p className="diff-file-note">New untracked file. Stage it to include it in the commit.</p>
                ) : lines.some(line => line.text) ? (
                  <pre className="live-diff unified-diff" aria-label={`Diff for ${file.path}`}>
                    {lines.map(({ text, kind }, lineIndex) => (
                      <span key={lineIndex} data-kind={kind === 'context' ? undefined : kind}>
                        {text || ' '}
                        {'\n'}
                      </span>
                    ))}
                  </pre>
                ) : (
                  <p className="diff-file-note">{file.oldPath ? 'Renamed. The text did not change.' : 'No text diff available for this file.'}</p>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
