import { CiCheckLogDisclosure, CiFixSection, type useCiFailureReport } from './CiFailurePanel';
import { formatLocalClock, formatLocalDateTime, localDayKey, type TimeFormat } from './time-format';
import { checkSummary, type CheckRow, type PRDetails } from './pull-request-utils';

export function PullRequestSummary({
  title,
  repo,
  linkConfirmed,
  detailError,
  onRetryDetail,
  currentDetails,
  checks,
  observation,
  observationStale,
  prStale,
  review,
  reviewMatches,
  canWrite,
  busy,
  ciFix,
  ciFailures,
  threadId,
  chatTitle,
  timeFormat,
  onMoveReviewToLatest,
}: {
  title?: string;
  repo: string;
  linkConfirmed: number | null;
  detailError: string;
  onRetryDetail: () => void;
  currentDetails: PRDetails | null;
  checks: CheckRow[];
  observation: PRDetails['checkObservation'];
  observationStale: boolean;
  prStale: boolean;
  review: { head: string; revision: string; body: string } | null;
  reviewMatches: boolean;
  canWrite: boolean;
  busy: boolean;
  ciFix: boolean;
  ciFailures: ReturnType<typeof useCiFailureReport>;
  threadId?: string;
  chatTitle?: string;
  timeFormat: TimeFormat;
  onMoveReviewToLatest: () => void;
}) {
  return (
    <section className="pr-body pr-review">
      {title && <h3 className="pr-summary-title">{title}</h3>}
      {repo && <p className="pr-meta-line">{repo}</p>}
      {linkConfirmed !== null && <p className="pr-meta-line" role="status">{`Linked pull request #${linkConfirmed}.`}</p>}
      {detailError && (
        <div className="changes-error-banner" role="alert">
          <p className="error-text">{detailError}</p>
          <button type="button" className="quiet" onClick={onRetryDetail}>
            Retry
          </button>
        </div>
      )}
      {!currentDetails && !detailError && <p className="pr-meta-line" role="status">Loading checks…</p>}
      {currentDetails && (
        <div className="pr-checks" aria-label="Checks">
          <div className="pr-checks-head">
            <strong>Checks</strong>
            {checks.length > 0 && <small>{checkSummary(checks)}</small>}
            {ciFix && (
              <CiFixSection
                hasFailed={checks.some(check => check.state === 'fail')}
                threadId={threadId}
                chatTitle={chatTitle}
                prStale={prStale}
                staleText={
                  checks.length > 0
                    ? 'These checks ran on the pull request’s latest version. Your local copy is on a different version, so your files may not match what was checked.'
                    : 'Your local copy is on a different version of this pull request.'
                }
                failures={ciFailures}
              />
            )}
          </div>
          {observation && (
            <p className="pr-meta-line" title={`Commit ${observation.headOid}`}>
              Checked{' '}
              {localDayKey(observation.observedAt) === localDayKey(Date.now())
                ? formatLocalClock(observation.observedAt, timeFormat)
                : formatLocalDateTime(observation.observedAt, timeFormat, undefined, { dateStyle: 'medium', timeStyle: 'short' })}
              {observationStale ? `, may be out of date. Next try ${formatLocalClock(observation.nextEligibleAt, timeFormat)}.` : ''}
            </p>
          )}
          {prStale && (
            <p
              className="pr-checks-stale"
              title={`Pull request: ${currentDetails.item.headRefOid}\nYour copy: ${currentDetails.head}`}
            >
              {checks.length > 0
                ? 'These checks ran on the pull request’s latest version. Your local copy is on a different version, so your files may not match what was checked.'
                : 'Your local copy is on a different version of this pull request.'}
            </p>
          )}
          {checks.length > 0 ? (
            <ul className="pr-check-list">
              {checks.map((check, index) => (
                <li key={index} data-state={check.state}>
                  <span>{check.name}</span>
                  <small>{check.label}</small>
                  {ciFix && (
                    <CiCheckLogDisclosure
                      checkName={check.name}
                      checkState={check.state}
                      detailsUrl={check.detailsUrl}
                      repo={repo}
                      failures={ciFailures}
                    />
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="pr-meta-line">No checks have reported for this pull request’s latest version yet.</p>
          )}
          {prStale ? (
            <p className="pr-compose-note">
              To send a review, switch your local copy to this pull request’s latest version, then refresh.
            </p>
          ) : !currentDetails.canReview ? (
            <p className="pr-compose-note">
              To send a review, open an editable local copy at this pull request’s latest version.
            </p>
          ) : review && !reviewMatches ? (
            <p className="pr-compose-note">
              Your draft comment was started on an earlier version.{' '}
              <button type="button" className="quiet" disabled={!canWrite || busy} onClick={onMoveReviewToLatest}>
                Move to latest
              </button>
            </p>
          ) : (
            !canWrite && (
              <p className="pr-compose-note">This copy is read-only, so reviews can’t be sent from here.</p>
            )
          )}
        </div>
      )}
    </section>
  );
}
