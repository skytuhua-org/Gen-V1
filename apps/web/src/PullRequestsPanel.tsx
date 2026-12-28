import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ExternalLink,
  GitPullRequest,
  Link2,
  Loader2,
  MessageSquarePlus,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { z } from 'zod';
import { ActionMenu, type ActionMenuItem } from '../../../packages/ui-shell/ActionMenu';
import { Select } from '../../../packages/ui-shell/Select';
import { projectPullRequestListResponseSchema } from '../../../packages/contracts/workspace';
import {
  createdPullRequestResultSchema,
  workspaceActionPayloadSchemas,
} from '../../../packages/contracts/workspace-action-outcomes';
import type { GitStatus } from '../../../packages/workspace/tools.ts';
import { ApiError } from './api.ts';
import { useCiFailureReport, useCiFixEnabled } from './CiFailurePanel';
import { useComposerInsert } from './composer-insert.ts';
import { ConnectFolderNotice } from './ConnectFolderNotice';
import { useDesktopCloseGuard } from './desktop-context.tsx';
import { projectGet, projectPost, useProjectRequest } from './diff-panel-utils';
import { GitHubSignIn } from './GitHubSignIn.tsx';
import {
  journalCompareAndSwap,
  journalFlush,
  journalGeneration,
  journalRead,
  journalSubscribe,
  journalWrite,
} from './journal.ts';
import { PanelEmptyState, useDelayedLoading } from './PanelEmptyState';
import { CreateDraftPullRequestForm, LinkPullRequestForm, ReviewPullRequestModal } from './PullRequestForms';
import { PullRequestSummary } from './PullRequestSummary';
import {
  checkRows,
  emptyPRJournal,
  prActionSchema,
  prJournalSchema,
  prMessage,
  titleCase,
  validateLinkNumber,
  type PRDetails,
  type PRJournal,
  type PRPending,
} from './pull-request-utils';
import type { SecretScanResult } from './secret-scan-api.ts';
import { SecretCheckSheet, type SecretCheckScan } from './SecretCheckSheet.tsx';
import type { TimeFormat } from './time-format';
import type { ReviewRequest } from './WorkspaceSurfaceBody';

export function PullRequestsBody({
  base,
  projectId,
  query,
  active,
  threadId,
  chatTitle,
  journalKey,
  reviewRequest,
  onReviewHandled,
  onConnect,
  connectable = true,
  timeFormat,
}: {
  base: string;
  projectId?: string;
  query: URLSearchParams;
  active: boolean;
  threadId?: string;
  /** The chat a request goes to, when it is not the chat on screen. */
  chatTitle?: string;
  journalKey: string;
  reviewRequest?: ReviewRequest;
  onReviewHandled?: (id: number) => void;
  onConnect?: () => void;
  connectable?: boolean;
  timeFormat: TimeFormat;
}) {
  const listQuery = new URLSearchParams(query);
  listQuery.set('linked', '1');
  const { value, error, errorCode, load, setError } = useProjectRequest(
    base + '/pull-requests?' + listQuery,
    active,
    projectPullRequestListResponseSchema,
  );
  const git = useProjectRequest<GitStatus>(base + '/git?' + query, active);
  const showLoading = useDelayedLoading(!value && !error && !git.error);
  const [secretScanRefusal, setSecretScanRefusal] = useState<{
    scan: SecretCheckScan;
    payload: Record<string, unknown>;
  } | null>(null);
  const composerInsert = useComposerInsert(threadId);
  const [saved, setSaved] = useState<PRJournal>(emptyPRJournal);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState<PRDetails | null>(null);
  const [detailError, setDetailError] = useState('');
  const [detailReload, setDetailReload] = useState(0);
  const [recovery, setRecovery] = useState(0);
  const [linkError, setLinkError] = useState('');
  const [linkConfirmed, setLinkConfirmed] = useState<number | null>(null);
  const [reviewMenuOpen, setReviewMenuOpen] = useState(false);
  const [reviewEvent, setReviewEvent] = useState<'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES' | null>(null);
  const [reviewError, setReviewError] = useState('');
  const [showDraftForm, setShowDraftForm] = useState(false);
  const [requested, setRequested] = useState<number | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const latest = useRef(saved);
  const hydrated = useRef(false);
  const mounted = useRef(true);
  const pendingAction = useRef(false);
  const refreshRequested = useRef(false);
  const reasonId = useId();
  const owner = JSON.stringify([base, threadId ?? null]);

  const accept = useCallback(
    (raw: unknown) => {
      const result = prJournalSchema.safeParse(raw);
      if (
        !result.success ||
        (result.data.pending &&
          (result.data.pending.owner !== owner || result.data.pending.command.threadId !== threadId))
      ) {
        hydrated.current = false;
        setReady(false);
        setError(
          'The saved pull request draft could not be read in this workspace. Keep this panel open and retry before editing.',
        );
        return false;
      }
      latest.current = result.data;
      setSaved(result.data);
      return true;
    },
    [setError, owner, threadId],
  );

  useEffect(() => {
    let current = true;
    mounted.current = true;
    const unsubscribe = journalSubscribe(journalKey, accept);
    void journalRead(journalKey)
      .then(raw => {
        if (!current) return;
        const valid = accept(raw ?? emptyPRJournal);
        hydrated.current = valid;
        setReady(valid);
      })
      .catch(reason => {
        if (current) setError('Pull request draft recovery failed: ' + prMessage(reason));
      });
    return () => {
      current = false;
      mounted.current = false;
      hydrated.current = false;
      unsubscribe();
    };
  }, [journalKey, accept, setError, recovery]);

  const update = (patch: Partial<PRJournal>) => {
    if (!hydrated.current) return;
    const parsed = prJournalSchema.safeParse({ ...latest.current, ...patch });
    if (!parsed.success) {
      setError('The draft contains an unsupported value or text that is too long.');
      return;
    }
    const next = parsed.data;
    latest.current = next;
    setSaved(next);
    void journalWrite(journalKey, next).catch(reason => {
      if (mounted.current) setError(prMessage(reason));
    });
  };

  useDesktopCloseGuard('pr-editor:' + journalKey, async () => {
    if (!hydrated.current) throw Error('Recover the pull request draft before moving this panel.');
    if (pendingAction.current) throw Error('Wait for the pull request action to finish before moving this panel.');
    await journalFlush();
    if (pendingAction.current) throw Error('Wait for the pull request action to finish before moving this panel.');
  });

  useEffect(() => {
    if (!active || !ready || !reviewRequest || !value || value.repo.toLowerCase() !== reviewRequest.repo.toLowerCase()) return;
    update({ selected: reviewRequest.number });
    setRequested(reviewRequest.number);
    onReviewHandled?.(reviewRequest.id);
  }, [active, ready, reviewRequest, value, onReviewHandled]);

  const activeNumber =
    requested ?? (value?.items.find(item => item.number === saved.selected) ?? value?.items.at(-1))?.number ?? null;
  const activeItem = value?.items.find(item => item.number === activeNumber) ?? null;
  const queryKey = query.toString();

  useEffect(() => {
    setDetails(null);
    setDetailError('');
    if (!active || !ready || reviewRequest || activeNumber === null) return;
    const manualRefresh = refreshRequested.current;
    refreshRequested.current = false;
    const controller = new AbortController();
    void projectGet<PRDetails>(
      base + '/pull-requests/' + activeNumber + '?' + queryKey + (manualRefresh ? '&refresh=1' : ''),
      controller.signal,
    )
      .then(next => {
        if (!controller.signal.aborted) setDetails(next);
      })
      .catch(reason => {
        if (!controller.signal.aborted) setDetailError(prMessage(reason));
      });
    return () => controller.abort();
  }, [base, queryKey, active, ready, activeNumber, detailReload, reviewRequest]);

  useEffect(() => {
    if (linkConfirmed === null) return;
    const timer = setTimeout(() => setLinkConfirmed(null), 5000);
    return () => clearTimeout(timer);
  }, [linkConfirmed]);

  const finishPending = async (intent: PRPending, accepted: boolean) => {
    const current = latest.current;
    if (!mounted.current || current.pending?.command.id !== intent.command.id) return;
    const generation = journalGeneration(journalKey);
    const next = { ...current, pending: undefined };
    const { type, payload } = intent.command;
    if (
      accepted &&
      type === 'create-pr' &&
      current.title === payload.title &&
      current.body === (payload.body ?? '') &&
      current.baseBranch === (payload.base ?? 'main') &&
      current.push === (payload.push === true)
    ) {
      next.draft = false;
    }
    if (accepted && type === 'review-pr') {
      const key = String(payload.number);
      const comment = current.comments[key];
      if (comment && comment.head === payload.head && comment.revision === payload.revision && comment.body === payload.body) {
        next.comments = { ...current.comments, [key]: { ...comment, body: '' } };
      }
    }
    if (!(await journalCompareAndSwap(journalKey, generation, next))) {
      throw Error('The draft changed while its result was being recovered. Retry the original request.');
    }
    if (accepted && type === 'create-pr' && mounted.current) setShowDraftForm(false);
  };

  const sendPending = async (intent: PRPending) => {
    if (intent.owner !== owner || intent.command.threadId !== threadId) {
      throw Error('This request belongs to another workspace. Reopen its original panel to recover it.');
    }
    const isCurrent = () =>
      mounted.current &&
      hydrated.current &&
      latest.current.pending?.owner === owner &&
      latest.current.pending.command.id === intent.command.id;
    let created: number | null = null;
    try {
      await journalFlush();
      const receipt = await projectPost<{ commandId: string; result: unknown }>(base + '/actions', intent.command, isCurrent);
      if (receipt?.commandId !== intent.command.id) {
        throw Error('The original request was not acknowledged. Retry it before sending another.');
      }
      if (intent.command.type === 'create-pr') {
        const result = createdPullRequestResultSchema.parse(receipt.result);
        const payload = intent.command.payload;
        if (
          result.head !== payload.head ||
          result.revision !== payload.revision ||
          (payload.repo !== undefined && result.repo !== payload.repo)
        ) {
          throw Error('The created pull request did not match the original request.');
        }
        created = Number(result.url.split('/').at(-1));
      } else {
        z.object({
          operationId: z.literal(intent.command.id),
          operation: z.literal('review-pr'),
          state: z.literal('confirmed'),
        }).parse(receipt.result);
      }
      if (!isCurrent()) return;
      await finishPending(intent, true);
    } catch (reason) {
      if (!isCurrent()) return;
      const detailsObj = reason instanceof ApiError ? (reason.details as { state?: unknown; operationId?: unknown } | undefined) : undefined;
      if (detailsObj?.state === 'not-applied' && detailsObj.operationId === intent.command.id) {
        await finishPending(intent, false);
      }
      throw reason;
    }
    if (created !== null) {
      try {
        await action('link-pr', { number: created });
        if (mounted.current) setRequested(created);
      } catch (reason) {
        update({ link: String(created) });
        if (mounted.current) setLinkOpen(true);
        throw Error(`Pull request #${created} was created, but it could not be linked to this thread. ${prMessage(reason)}`);
      }
    }
  };

  const action = async (type: string, payload: Record<string, unknown> = {}) => {
    if (latest.current.pending) throw Error('Recover the previous pull request action before starting another.');
    if (type !== 'create-pr' && type !== 'review-pr') {
      return projectPost<unknown>(base + '/actions', { id: crypto.randomUUID(), type, payload, ...(threadId ? { threadId } : {}) });
    }
    const command = prActionSchema.parse({
      id: crypto.randomUUID(),
      type,
      payload: { ...payload, repo: value?.repo },
      ...(threadId ? { threadId } : {}),
    });
    workspaceActionPayloadSchemas[type].parse(command.payload);
    const intent = { owner, command };
    if (!(await journalCompareAndSwap(journalKey, journalGeneration(journalKey), { ...latest.current, pending: intent }))) {
      throw Error('The saved draft changed before this request started. Review it and try again.');
    }
    await sendPending(intent);
  };

  const runCreatePr = async (payload: Record<string, unknown>) => {
    try {
      await action('create-pr', payload);
      await refresh();
    } catch (cause) {
      const detailsObj = (cause as { details?: { scanId?: string | null; result?: SecretScanResult } })?.details;
      const code = (cause as { code?: string })?.code;
      if ((code === 'SECRET_DETECTED' || code === 'SECRET_SCAN_FAILED') && detailsObj?.result && payload.push === true) {
        setSecretScanRefusal({ scan: { scanId: detailsObj.scanId ?? null, result: detailsObj.result }, payload });
        return;
      }
      throw cause;
    }
  };

  const perform = async (work: () => Promise<void>) => {
    if (pendingAction.current) return;
    pendingAction.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (reason) {
      if (mounted.current) setError(prMessage(reason));
    } finally {
      pendingAction.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const refresh = async () => {
    refreshRequested.current = true;
    await Promise.all([load(), git.load()]);
    if (mounted.current) setDetailReload(n => n + 1);
  };

  const verify = async (expected: { head: string; revision: string }) => {
    const current = await projectGet<GitStatus>(base + '/git?' + query);
    if (!mounted.current) throw Error('This panel moved before the action started. Review it in its current window.');
    if (current.gitWrite !== true) throw Error('GitHub writes require an application-managed writable working copy.');
    if (current.head !== expected.head || current.revision !== expected.revision) {
      throw Error('The reviewed working copy changed. Refresh and review the current revision.');
    }
    return current;
  };

  const currentDetails = !reviewRequest && details?.item.number === activeNumber ? details : null;
  const canWrite = git.value?.gitWrite === true;
  const ciFix = useCiFixEnabled(active);
  const ciFailures = useCiFailureReport(base, query, currentDetails?.item.number ?? null);
  const review = currentDetails
    ? saved.comments[String(currentDetails.item.number)] ?? {
        head: currentDetails.item.headRefOid,
        revision: currentDetails.revision,
        body: '',
      }
    : null;
  const reviewMatches =
    !!currentDetails &&
    !!review &&
    review.head === currentDetails.item.headRefOid &&
    review.head === currentDetails.head &&
    review.revision === currentDetails.revision;
  const prStale = !!currentDetails && currentDetails.head !== currentDetails.item.headRefOid;
  const checks = currentDetails ? checkRows(currentDetails.item.statusCheckRollup) : [];
  const observation = currentDetails?.checkObservation;
  const observationStale = !!observation && (observation.stale || observation.headOid !== currentDetails?.item.headRefOid);

  const select = (number: number) => {
    if (!hydrated.current) return;
    if (reviewRequest) onReviewHandled?.(reviewRequest.id);
    setShowDraftForm(false);
    setLinkOpen(false);
    setRequested(null);
    const same = activeNumber === number;
    update({ selected: number });
    if (same) setDetailReload(n => n + 1);
  };

  if (errorCode === 'PROJECT_NOT_CONNECTED' || git.errorCode === 'PROJECT_NOT_CONNECTED') {
    return (
      <PanelEmptyState icon={<GitPullRequest size={22} />} message="Sign in to GitHub to see this project’s pull requests.">
        <GitHubSignIn active={active} onAuthenticated={refresh} timeFormat={timeFormat} />
        <ConnectFolderNotice onConnect={onConnect} connectable={connectable} />
      </PanelEmptyState>
    );
  }
  if (errorCode === 'GITHUB_REMOTE_REQUIRED') return <PanelEmptyState icon={<GitPullRequest size={22} />} message={error} />;
  if (errorCode === 'GITHUB_AUTH_REQUIRED' || git.errorCode === 'GITHUB_AUTH_REQUIRED') {
    return (
      <PanelEmptyState icon={<GitPullRequest size={22} />} message="Sign in to GitHub to see this project’s pull requests.">
        <GitHubSignIn active={active} onAuthenticated={refresh} timeFormat={timeFormat} />
      </PanelEmptyState>
    );
  }

  const hasPr = activeNumber !== null;
  const shown = currentDetails?.item ?? activeItem;
  const showingDraft = Boolean(showDraftForm || saved.draft);
  const showingLink = Boolean(linkOpen && !showingDraft);
  const cleanWorkingCopy = Boolean(git.value && git.value.files.length === 0);
  const linkDisabled = busy || !ready || !saved.link || Boolean(saved.pending);
  const linkReason = saved.pending
    ? 'Confirm the previous request before linking.'
    : busy || !ready
      ? 'Pull requests are still loading.'
      : !saved.link
        ? 'Enter a pull request number to link.'
        : undefined;
  const reviewDisabled = busy || !ready || !canWrite || !currentDetails?.canReview || !reviewMatches || Boolean(saved.pending);
  const openReview = (event: NonNullable<typeof reviewEvent>) => { setReviewError(''); setReviewEvent(event); };
  const reviewMenuItems: ActionMenuItem[] = [
    { id: 'comment', label: 'Comment', disabled: reviewDisabled, onSelect: () => openReview('COMMENT') },
    { id: 'approve', label: 'Approve', disabled: reviewDisabled, onSelect: () => openReview('APPROVE') },
    { id: 'request-changes', label: 'Request changes', disabled: reviewDisabled, onSelect: () => openReview('REQUEST_CHANGES') },
    ...(canWrite ? [{ id: 'new-draft', label: 'New draft PR', disabled: busy || !ready || Boolean(saved.pending), onSelect: () => { setLinkOpen(false); setShowDraftForm(true); } }] : []),
    { id: 'link-pr', label: 'Link existing PR', disabled: busy || !ready || Boolean(saved.pending), onSelect: () => { setShowDraftForm(false); setLinkOpen(true); } },
  ];
  const closeSubView = () => {
    setShowDraftForm(false);
    setLinkOpen(false);
    setLinkError('');
    setError('');
    if (saved.draft) update({ draft: false });
  };

  return (
    <div className="live-pull-requests">
      <div className="panel-toolbar">
        <span className="panel-toolbar-main">
          {showingDraft || showingLink ? (
            <>
              <button type="button" className="icon-button" aria-label="Back" title="Back" onClick={closeSubView}>
                <ArrowLeft size={14} aria-hidden="true" />
              </button>
              <span className="panel-toolbar-title">{showingDraft ? 'New draft PR' : 'Link pull request'}</span>
            </>
          ) : value && hasPr ? (
            <>
              {value.items.length > 1 ? (
                <Select aria-label="Pull request" value={String(activeNumber)} onValueChange={next => select(Number(next))} options={value.items.map(item => ({ value: String(item.number), label: `#${item.number} ${item.title}` }))} />
              ) : (
                <span className="panel-toolbar-title pr-toolbar-number" title={value.repo}>#{activeNumber}</span>
              )}
              {shown && <span className="pr-state" data-state={shown.state.toLowerCase()}>{titleCase(shown.state)}</span>}
            </>
          ) : (
            <span className="review-branch" title={value?.repo}>{value?.repo ?? ''}</span>
          )}
        </span>
        <span className="panel-toolbar-actions">
          {value && hasPr && !showingDraft && !showingLink && (
            <>
              <a className="icon-button" href={`https://github.com/${value.repo}/pull/${activeNumber}`} target="_blank" rel="noreferrer" aria-label={`Open #${activeNumber} on GitHub`} title={`Open #${activeNumber} on GitHub`}>
                <ExternalLink size={14} aria-hidden="true" />
              </a>
              <ActionMenu iconOnly label="Review" title="Review and actions" icon={<MessageSquarePlus size={14} aria-hidden="true" />} open={reviewMenuOpen} onOpenChange={setReviewMenuOpen} items={reviewMenuItems} />
            </>
          )}
          {value && !hasPr && !showingDraft && !showingLink && (
            <>
              {canWrite && (
                <button type="button" className="icon-button" disabled={busy || !ready || Boolean(saved.pending)} aria-label="New draft PR" title="New draft PR" onClick={() => setShowDraftForm(true)}>
                  <Plus size={14} aria-hidden="true" />
                </button>
              )}
              <button type="button" className="icon-button" disabled={busy || !ready || Boolean(saved.pending)} aria-label="Link existing pull request" title="Link existing pull request" onClick={() => setLinkOpen(true)}>
                <Link2 size={14} aria-hidden="true" />
              </button>
            </>
          )}
          <button type="button" className="icon-button" disabled={busy} aria-label="Refresh pull request" title="Refresh" onClick={() => void refresh()}>
            <RefreshCw size={14} aria-hidden="true" />
          </button>
        </span>
      </div>

      {reviewRequest && value && value.repo.toLowerCase() !== reviewRequest.repo.toLowerCase() && (
        <p role="status" className="error-text pr-banner">The requested pull request belongs to a different repository.</p>
      )}
      {!ready && (
        <p className="panel-note pr-banner">
          Restoring your draft…{' '}
          <button type="button" className="quiet" onClick={() => setRecovery(n => n + 1)}>Retry</button>
        </p>
      )}
      {saved.pending && (
        <div className="changes-error-banner" role="status">
          <p className="panel-note">The last request has no answer yet. Check it before sending another.</p>
          <button type="button" className="secondary" disabled={busy || !ready} onClick={() => void perform(async () => { await sendPending(saved.pending!); await refresh(); })}>
            Retry original PR action
          </button>
        </div>
      )}
      {(error || git.error) && value && (
        <div className="changes-error-banner" role="alert">
          <p className="error-text">{error || git.error}</p>
          <button type="button" className="quiet" onClick={() => void refresh()}>Retry</button>
        </div>
      )}
      {!value && !error && !git.error && (
        <PanelEmptyState role="status" icon={showLoading ? <Loader2 size={20} className="spinning" /> : undefined} message={showLoading ? 'Loading pull request…' : ''} />
      )}
      {(error || git.error) && !value && (
        <PanelEmptyState role="alert" icon={<AlertCircle size={22} />} message={error || git.error} action={<button type="button" className="secondary" onClick={() => void refresh()}>Retry</button>} />
      )}
      {value && !hasPr && !showingDraft && !showingLink && (
        <PanelEmptyState
          className="pr-empty-state"
          icon={<GitPullRequest size={22} />}
          message="No pull request for this thread yet."
          action={
            canWrite ? (
              <button type="button" className="primary" disabled={busy || !ready || Boolean(saved.pending)} onClick={() => setShowDraftForm(true)}>Create draft PR</button>
            ) : (
              <button type="button" className="secondary" disabled={busy || !ready || Boolean(saved.pending)} onClick={() => setLinkOpen(true)}>Link pull request</button>
            )
          }
        />
      )}
      {value && showingLink && (
        <LinkPullRequestForm
          saved={saved}
          ready={ready}
          linkDisabled={linkDisabled}
          linkReason={linkReason}
          reasonId={reasonId}
          linkError={linkError}
          linkConfirmed={linkConfirmed}
          onUpdateLink={value => update({ link: value })}
          onSetLinkError={setLinkError}
          onCancel={closeSubView}
          onSubmit={() => {
            if (!hydrated.current || !latest.current.link) return;
            const n = validateLinkNumber(latest.current.link);
            if (n === null) { setLinkError('Enter a pull request number, for example 12.'); return; }
            setLinkError('');
            const captured = latest.current;
            const generation = journalGeneration(journalKey);
            void perform(async () => {
              await action('link-pr', { number: n });
              await journalCompareAndSwap(journalKey, generation, { ...captured, link: '' });
              await load();
              if (mounted.current) { setRequested(n); setLinkConfirmed(n); setLinkOpen(false); }
            });
          }}
        />
      )}
      {showingDraft && (
        <CreateDraftPullRequestForm
          saved={saved}
          gitValue={git.value}
          ready={ready}
          canWrite={canWrite}
          busy={busy}
          cleanWorkingCopy={cleanWorkingCopy}
          autoFocusTitle={showDraftForm}
          onUpdate={update}
          onCancel={closeSubView}
          onSubmit={() => {
            if (!ready || !canWrite || !git.value || saved.pending) return;
            const captured = latest.current;
            const basis = { head: git.value.head, revision: git.value.revision };
            void perform(async () => {
              const status = await verify(basis);
              if (status.files.length) throw Error('Commit current changes before creating the pull request.');
              await runCreatePr({ title: captured.title, body: captured.body, base: captured.baseBranch, push: captured.push, head: basis.head, revision: basis.revision });
            });
          }}
        />
      )}
      {value && hasPr && !showingDraft && !showingLink && (
        <PullRequestSummary
          title={shown?.title}
          repo={value.repo}
          linkConfirmed={linkConfirmed}
          detailError={detailError}
          onRetryDetail={() => setDetailReload(n => n + 1)}
          currentDetails={currentDetails}
          checks={checks}
          observation={observation}
          observationStale={observationStale}
          prStale={prStale}
          review={review}
          reviewMatches={reviewMatches}
          canWrite={canWrite}
          busy={busy}
          ciFix={ciFix}
          ciFailures={ciFailures}
          threadId={threadId}
          chatTitle={chatTitle}
          timeFormat={timeFormat}
          onMoveReviewToLatest={() => {
            if (!currentDetails || !review) return;
            update({ comments: { ...saved.comments, [currentDetails.item.number]: { ...review, head: currentDetails.item.headRefOid, revision: currentDetails.revision } } });
          }}
        />
      )}
      <ReviewPullRequestModal
        reviewEvent={reviewEvent}
        currentDetails={currentDetails}
        review={review}
        busy={busy}
        ready={ready}
        canWrite={canWrite}
        reviewMatches={reviewMatches}
        hasPending={Boolean(saved.pending)}
        error={reviewError}
        onClose={() => { if (!busy) setReviewEvent(null); }}
        onChangeBody={body => {
          if (!currentDetails || !review) return;
          update({ comments: { ...latest.current.comments, [currentDetails.item.number]: { ...review, body } } });
        }}
        onSubmit={() => {
          if (!ready || !canWrite || !currentDetails?.canReview || !review || !reviewMatches || !reviewEvent || saved.pending) return;
          const comment = { ...review };
          const ev = reviewEvent;
          void perform(async () => {
            setReviewError('');
            try {
              await verify(comment);
              await action('review-pr', { number: currentDetails.item.number, event: ev, body: comment.body, head: comment.head, revision: comment.revision });
            } catch (reason) {
              if (mounted.current) setReviewError(prMessage(reason));
              throw reason;
            }
            setReviewEvent(null);
            await refresh();
          });
        }}
      />
      {secretScanRefusal && projectId && (
        <SecretCheckSheet
          open={true}
          onClose={() => setSecretScanRefusal(null)}
          projectId={projectId}
          threadId={threadId ?? ''}
          scope="push"
          action="push"
          initialScan={secretScanRefusal.scan}
          preflightInput={{ head: String(secretScanRefusal.payload.head ?? '') }}
          onRetry={async (secretApprovalId, checked) => {
            await action('create-pr', { ...secretScanRefusal.payload, ...checked, ...(secretApprovalId ? { secretApprovalId } : {}) });
            await refresh();
          }}
          onAskAgent={composerInsert && threadId ? text => composerInsert.insert(text) : undefined}
          chatTitle={chatTitle}
        />
      )}
    </div>
  );
}
