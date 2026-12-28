import { Modal } from '../../../packages/ui-shell/Modal';
import type { GitStatus } from '../../../packages/workspace/tools.ts';
import { validateLinkNumber, type PRDetails, type PRJournal } from './pull-request-utils';

export function LinkPullRequestForm({
  saved,
  ready,
  linkDisabled,
  linkReason,
  reasonId,
  linkError,
  linkConfirmed,
  onUpdateLink,
  onSetLinkError,
  onCancel,
  onSubmit,
}: {
  saved: PRJournal;
  ready: boolean;
  linkDisabled: boolean;
  linkReason?: string;
  reasonId: string;
  linkError: string;
  linkConfirmed: number | null;
  onUpdateLink: (value: string) => void;
  onSetLinkError: (value: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <div className="pr-body">
      <form
        className="pr-link-form"
        onSubmit={event => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <label>
          <span>Pull request number</span>
          <input
            type="number"
            min="1"
            required
            autoFocus
            placeholder="e.g. 12"
            disabled={!ready}
            aria-invalid={linkError ? true : undefined}
            aria-describedby={[linkDisabled && linkReason ? reasonId + '-link' : null, linkError ? 'pr-link-error' : null]
              .filter(Boolean)
              .join(' ') || undefined}
            value={saved.link}
            onChange={event => {
              // A number field ignores maxLength.
              onUpdateLink(event.target.value.slice(0, 10));
              if (linkError && validateLinkNumber(event.target.value) !== null) onSetLinkError('');
            }}
            onBlur={event => {
              if (event.currentTarget.validity.badInput || (saved.link.trim() && validateLinkNumber(saved.link) === null)) {
                onSetLinkError('Enter a pull request number, for example 12.');
              }
            }}
          />
        </label>
        <div className="pr-form-actions">
          <button type="button" className="quiet" onClick={onCancel}>Cancel</button>
          <button
            type="submit"
            className="primary"
            disabled={linkDisabled}
            title={linkDisabled ? linkReason : undefined}
            aria-describedby={linkDisabled && linkReason ? reasonId + '-link' : undefined}
          >
            Link
          </button>
        </div>
        {linkDisabled && linkReason && <span id={reasonId + '-link'} className="sr-only">{linkReason}</span>}
      </form>
      {linkError && <p id="pr-link-error" className="error-text" role="alert">{linkError}</p>}
      {linkConfirmed !== null && <p className="panel-note" role="status">{`Linked pull request #${linkConfirmed}.`}</p>}
    </div>
  );
}

export function CreateDraftPullRequestForm({
  saved,
  gitValue,
  ready,
  canWrite,
  busy,
  cleanWorkingCopy,
  autoFocusTitle,
  onUpdate,
  onCancel,
  onSubmit,
}: {
  saved: PRJournal;
  gitValue: GitStatus | null;
  ready: boolean;
  canWrite: boolean;
  busy: boolean;
  cleanWorkingCopy: boolean;
  autoFocusTitle: boolean;
  onUpdate: (patch: Partial<PRJournal>) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <div className="pr-body">
      <form
        className="pr-draft-form"
        onSubmit={event => {
          event.preventDefault();
          onSubmit();
        }}
      >
        {gitValue && (
          <p className="pr-meta-line">
            {gitValue.branch} · {gitValue.head.slice(0, 10)}
            {!cleanWorkingCopy ? ' · Commit current changes first' : ''}
          </p>
        )}
        <label>
          <span>Title</span>
          <input
            required
            autoFocus={autoFocusTitle}
            maxLength={200}
            disabled={!ready}
            value={saved.title}
            onChange={event => onUpdate({ title: event.target.value })}
          />
        </label>
        <label>
          <span>Description</span>
          <textarea
            maxLength={64000}
            disabled={!ready}
            value={saved.body}
            onChange={event => onUpdate({ body: event.target.value })}
          />
        </label>
        <label>
          <span>Base branch</span>
          <input
            required
            maxLength={151}
            disabled={!ready}
            value={saved.baseBranch}
            onChange={event => onUpdate({ baseBranch: event.target.value })}
          />
        </label>
        <label className="pr-check-field">
          <input
            type="checkbox"
            checked={saved.push}
            disabled={!ready || !canWrite}
            onChange={event => onUpdate({ push: event.target.checked })}
          />
          <span>Push this branch to GitHub</span>
        </label>
        <div className="pr-form-actions">
          <button type="button" className="quiet" onClick={onCancel}>Cancel</button>
          <button
            type="submit"
            className="primary"
            aria-busy={busy || undefined}
            aria-disabled={busy || undefined}
            disabled={!ready || !canWrite || !cleanWorkingCopy || (!busy && Boolean(saved.pending))}
          >
            Create draft PR
          </button>
        </div>
      </form>
    </div>
  );
}

export function ReviewPullRequestModal({
  reviewEvent,
  currentDetails,
  review,
  busy,
  ready,
  canWrite,
  reviewMatches,
  hasPending,
  error,
  onClose,
  onChangeBody,
  onSubmit,
}: {
  reviewEvent: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES' | null;
  currentDetails: PRDetails | null;
  review: { head: string; revision: string; body: string } | null;
  busy: boolean;
  ready: boolean;
  canWrite: boolean;
  reviewMatches: boolean;
  hasPending: boolean;
  error: string;
  onClose: () => void;
  onChangeBody: (value: string) => void;
  onSubmit: () => void;
}) {
  return (
    <Modal
      open={reviewEvent !== null && Boolean(currentDetails) && Boolean(review)}
      title={
        reviewEvent === 'APPROVE'
          ? 'Approve pull request'
          : reviewEvent === 'REQUEST_CHANGES'
            ? 'Request changes'
            : 'Comment on pull request'
      }
      onClose={onClose}
    >
      {currentDetails && review && reviewEvent && (
        <form
          className="pr-review-modal-form"
          onSubmit={event => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <label>
            <span>Review comment</span>
            <textarea
              maxLength={64000}
              disabled={!ready || busy}
              value={review.body}
              onChange={event => onChangeBody(event.target.value)}
            />
          </label>
          {error && <p role="alert" className="error-text">{error}</p>}
          <div className="dialog-actions">
            <button type="button" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="primary"
              disabled={busy || !ready || !canWrite || !currentDetails.canReview || !reviewMatches || hasPending || (reviewEvent !== 'APPROVE' && !review.body.trim())}
            >
              {reviewEvent === 'APPROVE'
                ? 'Approve'
                : reviewEvent === 'REQUEST_CHANGES'
                  ? 'Request changes'
                  : 'Post comment'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
