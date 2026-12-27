import type { RefObject } from 'react';
import { ArrowDownToLine, ArrowUpFromLine } from 'lucide-react';
import { Modal } from '../../../packages/ui-shell/Modal';
import type { ProjectContext } from '../../../packages/contracts/workspace.ts';
import type { GitFile } from '../../../packages/workspace/tools.ts';
import { isUnstaged } from './diff-panel-utils';
import { GitHubSignIn } from './GitHubSignIn.tsx';
import { plainErrorText } from './PanelEmptyState';
import { pullBlockedReason, type useGitSync } from './RemoteSync.tsx';
import type { TimeFormat } from './time-format';

export function DiffSyncBar({
  gitSync,
  justCommitted,
  active,
  timeFormat,
  pushNote,
  onPush,
}: {
  gitSync: ReturnType<typeof useGitSync>;
  justCommitted: boolean;
  active: boolean;
  timeFormat: TimeFormat;
  pushNote: string;
  onPush: () => void;
}) {
  const sync = gitSync.sync;
  const showAhead = Boolean(
    sync && !sync.blockers.includes('READ_ONLY') && (sync.state === 'ahead' || sync.state === 'diverged' || sync.state === 'no-upstream'),
  );
  const showBehind = Boolean(
    sync && !sync.blockers.includes('READ_ONLY') && (sync.state === 'behind' || sync.state === 'diverged'),
  );
  const pullable = Boolean(sync && sync.state === 'behind' && !sync.blockers.length);
  const pullReason = sync ? pullBlockedReason(sync.blockers) : '';
  return (
    <div className="changes-sync-bar" role="status">
      <span className="changes-sync-summary">
        {sync?.state === 'ahead'
          ? `${sync.ahead ?? 0} ahead`
          : sync?.state === 'behind'
            ? `${sync.behind ?? 0} behind`
            : sync?.state === 'diverged'
              ? `${sync.ahead ?? 0} ahead · ${sync.behind ?? 0} behind`
              : sync?.state === 'no-upstream'
                ? 'Not pushed yet'
                : justCommitted
                  ? 'Committed.'
                  : 'Up to date.'}
      </span>
      <span className="changes-sync-actions">
        {showAhead && (
          <button type="button" className="secondary" onClick={onPush}>
            <ArrowUpFromLine size={13} aria-hidden="true" />
            Push
          </button>
        )}
        {sync?.remote && (
          <button
            type="button"
            className="quiet"
            disabled={gitSync.busy !== null}
            title="Check GitHub for new commits"
            onClick={() => void gitSync.action('fetch')}
          >
            {gitSync.busy === 'fetch' ? 'Fetching…' : 'Fetch'}
          </button>
        )}
        {showBehind && (
          <button
            type="button"
            className="secondary"
            disabled={gitSync.busy !== null || !pullable}
            title={pullable ? undefined : pullReason}
            onClick={() => void gitSync.action('pull')}
          >
            <ArrowDownToLine size={13} aria-hidden="true" />
            {gitSync.busy === 'pull' ? 'Pulling…' : sync?.behind ? `Pull ${sync.behind}` : 'Pull'}
          </button>
        )}
      </span>
      {pushNote && <p className="panel-note">{pushNote}</p>}
      {gitSync.error && <p className="error-text">{plainErrorText(gitSync.error, 'Could not sync with GitHub.')}</p>}
      {gitSync.errorCode === 'GITHUB_AUTH_REQUIRED' && (
        <GitHubSignIn active={active} onAuthenticated={gitSync.load} timeFormat={timeFormat} />
      )}
    </div>
  );
}

export function DiffDiscardModal({
  discarding,
  head,
  checkpointsAvailable,
  discardPending,
  discardError,
  cancelRef,
  onClose,
  onConfirm,
}: {
  discarding: GitFile | null;
  head: string;
  checkpointsAvailable?: boolean;
  discardPending: boolean;
  discardError: string;
  cancelRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onConfirm: (file: GitFile) => void;
}) {
  const describe = (file: GitFile) => {
    if (file.oldPath) {
      return {
        body: `Undo the rename: restore ${file.oldPath} and move ${file.path} to the Recycle Bin.`,
        confirm: 'Move to Recycle Bin',
      };
    }
    if (file.untracked || file.index === 'A') {
      return { body: 'Move this new file to the Recycle Bin.', confirm: 'Move to Recycle Bin' };
    }
    return {
      body: `Restore this file to the last commit (${head.slice(0, 7)}). ${
        checkpointsAvailable
          ? 'A checkpoint of the current file is saved first; restore it from Restore a checkpoint. A file that cannot be saved there goes to the Recycle Bin.' +
            (file.staged && isUnstaged(file) ? ' Its staged version is not kept.' : '')
          : "Your edits to it can't be undone."
      }`,
      confirm: 'Discard changes',
    };
  };
  return (
    <Modal open={discarding !== null} title="Discard changes" className="discard-dialog" initialFocusRef={cancelRef} onClose={onClose}>
      {discarding && (
        <>
          <code className="discard-path">{discarding.path}</code>
          <p>{describe(discarding).body}</p>
          {discardError && <p role="alert" className="error-text">{discardError}</p>}
          <div className="dialog-actions" aria-busy={discardPending || undefined}>
            <button type="button" ref={cancelRef} disabled={discardPending} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="live-discard" disabled={discardPending} onClick={() => onConfirm(discarding)}>
              {discardPending ? 'Discarding…' : describe(discarding).confirm}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

export function DiffUndoModal({
  open,
  loading,
  info,
  error,
  hasDraftMessage,
  pending,
  onClose,
  onConfirm,
}: {
  open: boolean;
  loading: boolean;
  info: ProjectContext['undo'] | null;
  error: string;
  hasDraftMessage: boolean;
  pending: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal open={open} title="Undo last commit?" onClose={onClose}>
      <div className="project-undo-confirm">
        {loading && <p role="status">Checking last commit…</p>}
        {!loading && info && (
          info.eligible ? (
            <>
              <p className="project-undo-subject">
                <span>{info.subject}</span>
                {info.head && ' '}
                {info.head && <code>{info.head.slice(0, 8)}</code>}
              </p>
              <p>
                This moves the current branch back one commit. Its changes return to staging and its message is
                restored as a draft. Your files won&apos;t be discarded.
                {hasDraftMessage ? ' This replaces the current commit message draft.' : ''}
              </p>
            </>
          ) : (
            <p>{info.reason || 'The last commit cannot be undone right now.'}</p>
          )
        )}
        {error && <p role="alert" className="error-text">{error}</p>}
        <div className="dialog-actions">
          <button type="button" disabled={pending} onClick={onClose}>Cancel</button>
          {info?.eligible && (
            <button type="button" className="primary" aria-busy={pending || undefined} disabled={pending} onClick={onConfirm}>
              {pending ? 'Undoing…' : 'Undo last commit'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
