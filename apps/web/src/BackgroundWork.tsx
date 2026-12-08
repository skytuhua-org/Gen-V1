import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { z } from 'zod';
import type { ModelInfo } from '../../../packages/contracts';
import { backgroundHumanStepResponseSchema, backgroundOutputPageResponseSchema, backgroundScheduleResponseSchema, backgroundViewResponseSchema, backgroundWorkItemResponseSchema } from '../../../packages/contracts/background-work.ts';
import { authenticated, command, getModels, read, subscribe } from './api';
import { SchemaFields, schemaDefaults } from './registry';
import { Select } from '../../../packages/ui-shell/Select';
import './background-work.css';

/** M10 task-owned background drawer. The presentational view is fixture-
 * testable; the container binds the real host read/command paths. Dismissing
 * a notification never completes or approves work. */

export type BackgroundViewData = z.infer<typeof backgroundViewResponseSchema>;
type Work = z.infer<typeof backgroundWorkItemResponseSchema>;
type Schedule = z.infer<typeof backgroundScheduleResponseSchema>;
type Step = z.infer<typeof backgroundHumanStepResponseSchema>;
export type OutputPage = z.infer<typeof backgroundOutputPageResponseSchema>;
const readOutputPage = (value: unknown): OutputPage => {
  const parsed = backgroundOutputPageResponseSchema.safeParse(value);
  if (!parsed.success) throw new Error('The host returned an unexpected response.');
  return parsed.data;
};
interface BackgroundWorkViewProps {
  data: BackgroundViewData | null;
  loading: boolean;
  error: string;
  models: ModelInfo[];
  defaultModelId: string | null;
  onRefresh: () => void | Promise<void>;
  onRespond: (requestId: string, revision: number, response: unknown, threadId: string) => Promise<void>;
  onDecline: (requestId: string, revision: number, threadId: string) => Promise<void>;
  onApprove: (intakeId: string, modelId: string) => Promise<void>;
  onReject: (intakeId: string) => Promise<void>;
  onPause: (wakeupId: string) => Promise<void>;
  onResume: (wakeupId: string) => Promise<void>;
  onCancel: (workId: string, threadId: string) => Promise<void>;
  onOpenThread: (threadId: string) => void;
  loadOutput: (workId: string, threadId: string, cursor: number) => Promise<OutputPage>;
}

function stateLabel(work: Work): string {
  switch (work.state) {
    case 'QUEUED': case 'WAITING_EVENT': return 'Waiting';
    case 'RUNNING': return 'Running';
    case 'WAITING_HUMAN': return 'Waiting for you';
    case 'BLOCKED': return 'Blocked';
    case 'SETTLED': return 'Completed';
    default: return 'Outcome unknown';
  }
}
function outcomeLabel(outcome: string | null): string {
  return outcome === 'SUCCEEDED' ? 'Succeeded' : outcome === 'FAILED' ? 'Failed' : outcome === 'CANCELLED' ? 'Cancelled' : '';
}
const when = (ms: number | null): string => ms === null ? '—' : new Date(ms).toLocaleString();
const elapsed = (work: Work, nowMs: number): string => {
  const start = work.startedAtMs ?? Date.parse(work.createdAt);
  const end = work.settledAtMs ?? nowMs;
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  return seconds < 60 ? `${String(seconds)}s` : `${String(Math.floor(seconds / 60))}m ${String(seconds % 60)}s`;
};
const kindLabels: Record<Work['kind'], string> = { COMMAND: 'Command', REVIEW: 'Review', MAINTENANCE: 'Maintenance', EXTERNAL_TASK: 'External task' };
const lifetimeLabels: Record<Work['lifetime'], string> = { RUN: 'Run', APPROVED_SERVICE: 'Approved service' };
const blockedReasonLabels: Record<string, string> = {
  HOLD_FORK_API: 'Review capacity is unavailable',
  HOLD_EXECUTION_PROFILE: 'No execution profile is available',
  HOLD_SOURCE_DRIFT: 'The source task changed',
  HOLD_SUPERVISOR: 'No service supervisor is available',
  HOLD_TOOLCHAIN: 'The required toolchain is unavailable',
  HOLD_WORKTREE_OWNER: 'Another worker owns the worktree',
  INTAKE_APPROVAL_REQUIRED: 'External task approval is required',
  FOLLOW_UP_UNAVAILABLE: 'The owning task cannot receive follow-up input',
};
const blockedReasonLabel = (reason: string): string => blockedReasonLabels[reason] ?? (/^[A-Z0-9_]+$/u.test(reason) ? 'Blocked by host policy' : reason);
const scheduleStateLabels: Record<Schedule['state'], string> = { PENDING: 'Pending', CLAIMED: 'Claimed', DELIVERED: 'Delivered', CANCELLED: 'Cancelled', BLOCKED: 'Blocked' };
const hostEventLabels = { 'runtime.settled': 'When a run settles', 'humanStep.answered': 'When a human step is answered' } as const;
const intervalLabel = (intervalMs: number): string => {
  for (const [unit, unitMs] of [['day', 86_400_000], ['hour', 3_600_000], ['minute', 60_000], ['second', 1_000]] as const) {
    if (intervalMs % unitMs === 0) {
      const count = intervalMs / unitMs;
      return count === 1 ? `Every ${unit}` : `Every ${String(count)} ${unit}s`;
    }
  }
  return `Every ${String(intervalMs)} milliseconds`;
};
const triggerLabel = (schedule: Schedule): string => {
  if (schedule.trigger.kind === 'AT_UTC') return `One-shot at ${when(schedule.trigger.dueAtMs)}`;
  if (schedule.trigger.kind === 'INTERVAL_UTC') return intervalLabel(schedule.trigger.intervalMs);
  return hostEventLabels[schedule.trigger.eventKind];
};
/** A pressed control disables while its action is in flight and its row can
 * unmount when the action settles; either drops focus to <body>. Return the
 * keyboard position to the acted-on unit once the update has committed.
 * Deliberately conservative: only a focus that already fell to <body> is
 * restored, so a deliberate move elsewhere is never stolen, and a hidden tab
 * (where animation frames do not run) loses the restore rather than guessing. */
const restoreFocus = (anchor: () => HTMLElement | null) => requestAnimationFrame(() => {
  if (document.activeElement === document.body) anchor()?.focus();
});

function HumanStepCard({ step, work, onRespond, onDecline, onSettled }: { step: Step; work: Work; onRespond: BackgroundWorkViewProps['onRespond']; onDecline: BackgroundWorkViewProps['onDecline']; onSettled: () => void }) {
  const [values, setValues] = useState<Record<string, unknown>>(() => (schemaDefaults(step.responseSchema) ?? {}) as Record<string, unknown>);
  const [busy, setBusy] = useState(false);
  const [cardError, setCardError] = useState('');
  const composing = useRef(false);
  const respondButton = useRef<HTMLButtonElement>(null), declineButton = useRef<HTMLButtonElement>(null);
  const restoreAfterFailure = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (busy || !restoreAfterFailure.current) return;
    const control = restoreAfterFailure.current;
    restoreAfterFailure.current = null;
    requestAnimationFrame(() => {
      if (control.isConnected) {
        control.focus();
        if (document.activeElement === control) return;
      }
      onSettled();
    });
  }, [busy, onSettled]);
  const run = async (action: () => Promise<void>, control: typeof respondButton) => {
    setBusy(true); setCardError('');
    const element = control.current;
    let failed = false;
    try { await action(); } catch (cause) { failed = true; restoreAfterFailure.current = element; setCardError(cause instanceof Error ? cause.message : 'The response could not be delivered.'); } finally {
      setBusy(false);
      if (!failed) onSettled();
    }
  };
  return <section className="background-human" aria-label={`Human step for ${work.title}`}>
    <header><span className="background-state" data-state="waiting-human">Waiting for you</span><strong>Action needed</strong><span className="background-muted">revision {String(step.questionRevision)}</span></header>
    {step.requiredAction === 'credential'
      ? <p className="background-note">This step needs a credential. Use the secure credential surface in Settings; never type secrets into a message or this card.</p>
      : <form
        onCompositionStartCapture={() => { composing.current = true; }}
        onCompositionEndCapture={() => { composing.current = false; }}
        onKeyDown={event => {
          if (event.key === 'Enter' && (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        onSubmit={event => { event.preventDefault(); void run(() => onRespond(step.requestId, step.questionRevision, values, step.owner.threadId), respondButton); }}>
        <p className="background-note">{step.requiredAction === 'approval' ? 'Answering correlates input only. Approving an operation still requires its exact approval envelope in the task.' : 'Answer the exact blocked step to resume this work.'}</p>
        <fieldset disabled={busy} aria-label={`Response for ${work.title}`}><SchemaFields schema={step.responseSchema} value={values} onChange={setValues} /></fieldset>
        {cardError && <p role="alert" className="error-text">{cardError}</p>}
        <div className="background-actions">
          <button type="button" className="quiet" aria-label={`Decline response for ${work.title}`} disabled={busy} onClick={() => void run(() => onDecline(step.requestId, step.questionRevision, step.owner.threadId), declineButton)} ref={declineButton}>Decline</button>
          <button ref={respondButton} className="primary" aria-label={`${busy ? 'Submit response' : 'Respond'} to human step for ${work.title}`} disabled={busy}>{busy ? 'Submitting…' : 'Respond'}</button>
        </div>
      </form>}
    {step.requiredAction === 'credential' && cardError && <p role="alert" className="error-text">{cardError}</p>}
  </section>;
}

function outputStateLabel(output: OutputPage, work: Work): string {
  if (output.exited) return `exited ${String(output.exitCode ?? 'unknown')}`;
  switch (work.state) {
    case 'RUNNING': return 'running';
    case 'WAITING_HUMAN': return 'waiting for your response';
    case 'BLOCKED': return 'blocked';
    case 'QUEUED': case 'WAITING_EVENT': return 'waiting to run';
    case 'SETTLED': return 'completed';
    default: return 'outcome unknown';
  }
}

function WorkCard({ work, step, props, nowMs }: { work: Work; step: Step | undefined; props: BackgroundWorkViewProps; nowMs: number }) {
  const [output, setOutput] = useState<OutputPage | null>(null);
  const [outputError, setOutputError] = useState('');
  const [outputRefreshing, setOutputRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const card = useRef<HTMLElement>(null), outputId = useId();
  const restore = () => restoreFocus(() => card.current);
  const load = async (cursor: number, refresh = false) => {
    if (refresh) setOutputRefreshing(true);
    setOutputError('');
    try { setOutput(await props.loadOutput(work.workId, work.owner.threadId, cursor)); } catch (cause) { setOutputError(cause instanceof Error ? cause.message : 'Output could not load.'); } finally {
      if (refresh) { setOutputRefreshing(false); restore(); }
    }
  };
  const cancel = async () => {
    setBusy(true); setActionError('');
    try { await props.onCancel(work.workId, work.owner.threadId); } catch (cause) { setActionError(cause instanceof Error ? cause.message : 'The work could not be cancelled.'); } finally { setBusy(false); restore(); }
  };
  return <article ref={card} tabIndex={-1} className="background-card" aria-label={work.title} data-work-id={work.workId}>
    <header>
      <span className="background-state" data-state={work.state.toLowerCase()}>{stateLabel(work)}</span>
      {work.state === 'SETTLED' && <span className="background-outcome">{outcomeLabel(work.outcome)}</span>}
      <strong>{work.title}</strong>
      <span className="background-muted">{kindLabels[work.kind]} · {lifetimeLabels[work.lifetime]}</span>
    </header>
    <dl className="background-meta">
      <div><dt>Elapsed</dt><dd>{elapsed(work, nowMs)}</dd></div>
      {work.command && <div><dt>Command</dt><dd className="background-command">{work.command.executable} {work.command.argv.join(' ')}</dd></div>}
      {work.processIdentity && <div><dt>Process</dt><dd>pid {String(work.processIdentity.pid)}{work.processIdentity.creationToken ? '' : ' (identity unproven)'}</dd></div>}
      {work.state === 'BLOCKED' && work.blockedReason && <div><dt>Blocked</dt><dd>{blockedReasonLabel(work.blockedReason)}</dd></div>}
      {work.state === 'UNKNOWN' && <div><dt>Uncertainty</dt><dd>{work.error ?? 'The outcome was not observed.'}</dd></div>}
    </dl>
    {actionError && <p role="alert" className="error-text">{actionError}</p>}
    <div className="background-actions">
      <button type="button" className="quiet" aria-label={`Open child task for ${work.title}`} onClick={() => props.onOpenThread(work.owner.threadId)}>Open child task</button>
      {['QUEUED', 'RUNNING', 'WAITING_EVENT', 'WAITING_HUMAN'].includes(work.state) && <button type="button" className="quiet" aria-label={`Cancel ${work.title}`} disabled={busy} onClick={() => void cancel()}>Cancel</button>}
      <button type="button" className="quiet" aria-label={`Output for ${work.title}`} aria-expanded={output !== null} aria-controls={output !== null ? outputId : undefined} onClick={() => output === null ? void load(0) : setOutput(null)}>Output</button>
    </div>
    {output && <div className="background-output" id={outputId} role="region" aria-label={`Output for ${work.title}`}>
      <pre tabIndex={0}>{output.output || '(no output yet)'}</pre>
      <div className="background-actions">
        <span className="background-muted" aria-live="polite" aria-atomic="true">cursor {String(output.cursor)} · {outputStateLabel(output, work)}</span>
        <button type="button" className="quiet" aria-label={`${outputRefreshing ? 'Refreshing…' : 'Refresh output'} for ${work.title}`} disabled={outputRefreshing} onClick={() => void load(0, true)}>{outputRefreshing ? 'Refreshing…' : 'Refresh output'}</button>
      </div>
    </div>}
    {outputError && <p role="alert" className="error-text">{outputError}</p>}
    {step && step.deliveryState === 'PENDING' && work.state === 'WAITING_HUMAN' && <HumanStepCard key={JSON.stringify([step.requestId, step.questionRevision, step.owner])} step={step} work={work} onRespond={props.onRespond} onDecline={props.onDecline} onSettled={restore} />}
  </article>;
}

function ScheduleRow({ schedule, props }: { schedule: Schedule; props: BackgroundWorkViewProps }) {
  const [busy, setBusy] = useState(false);
  const [rowError, setRowError] = useState('');
  const row = useRef<HTMLLIElement>(null);
  const toggle = async () => {
    setBusy(true); setRowError('');
    try { schedule.paused ? await props.onResume(schedule.wakeupId) : await props.onPause(schedule.wakeupId); } catch (cause) { setRowError(cause instanceof Error ? cause.message : 'The schedule could not change.'); } finally { setBusy(false); restoreFocus(() => row.current); }
  };
  return <li ref={row} tabIndex={-1} className="background-schedule" data-wakeup-id={schedule.wakeupId}>
    <div>
      <strong>{triggerLabel(schedule)}</strong>
      <span className="background-muted">next {when(schedule.nextDueAtMs)} · timezone {schedule.scheduleTimezone ?? 'UTC'} (display only) · last run {when(schedule.lastRunAtMs)} · skipped {String(schedule.skippedTotal)}</span>
    </div>
    <div className="background-actions">
      <span className="background-state" data-state={schedule.state.toLowerCase()}>{schedule.paused ? 'Paused' : scheduleStateLabels[schedule.state]}</span>
      <button type="button" className="quiet" aria-label={`${schedule.paused ? 'Resume' : 'Pause'} schedule: ${triggerLabel(schedule)}, next ${when(schedule.nextDueAtMs)}`} disabled={busy || schedule.state === 'CANCELLED'} onClick={() => void toggle()}>{schedule.paused ? 'Resume' : 'Pause'}</button>
    </div>
    {rowError && <p role="alert" className="error-text">{rowError}</p>}
  </li>;
}

function IntakeSection({ intake, models, defaultModelId, props }: { intake: BackgroundViewData['intake']; models: ModelInfo[]; defaultModelId: string | null; props: BackgroundWorkViewProps }) {
  const [modelByIntakeId, setModelByIntakeId] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState('');
  const [intakeError, setIntakeError] = useState('');
  const proposed = intake.records.filter(record => record.disposition === 'PROPOSED');
  const approved = intake.records.filter(record => record.disposition === 'APPROVED');
  const rejected = intake.records.filter(record => record.disposition === 'REJECTED');
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    setModelByIntakeId(current => {
      const proposedIds = new Set(intake.records.filter(record => record.disposition === 'PROPOSED').map(record => record.intakeId));
      const next = Object.fromEntries(Object.entries(current).filter(([intakeId]) => proposedIds.has(intakeId)));
      return Object.keys(next).length === Object.keys(current).length ? current : next;
    });
  }, [intake.records]);
  const act = async (intakeId: string, action: () => Promise<void>) => {
    setBusyId(intakeId); setIntakeError('');
    try { await action(); } catch (cause) { setIntakeError(cause instanceof Error ? cause.message : 'The decision could not be recorded.'); } finally {
      setBusyId('');
      restoreFocus(() => Array.from(section.current?.querySelectorAll<HTMLElement>('[data-intake-id]') ?? []).find(row => row.dataset.intakeId === intakeId) ?? section.current ?? null);
    }
  };
  return <section ref={section} tabIndex={-1} className="background-intake" aria-label="External task inbox">
    <h3>External tasks</h3>
    {!intake.status.available && <p className="background-note">Intake is unavailable: connect the authenticated GitHub connection and enable polling. No webhook listener exists.</p>}
    {intake.status.available && !intake.status.enabled && <p className="background-note">Polling is paused by configuration.</p>}
    {intake.status.config && <p className="background-muted">repository {String(intake.status.config.repositoryId)} · source {intake.status.config.sourceInstallation ?? 'authenticated GitHub'} · last poll {intake.status.lastPollAt ?? 'never'}{intake.status.lastError ? ` · ${intake.status.lastError}` : ''}</p>}
    {intakeError && <p role="alert" className="error-text">{intakeError}</p>}
    <h4>Proposed</h4>
    {proposed.length === 0 && <p className="background-muted">No proposed external work.</p>}
    <ul data-intake-list="proposed">
      {proposed.map(record => {
        const rowModelId = modelByIntakeId[record.intakeId] ?? defaultModelId ?? '';
        return <li key={record.intakeId} tabIndex={-1} className="background-intake-row" data-intake-id={record.intakeId}>
          <div><strong>{record.proposedTask.title}</strong><span className="background-muted">issue {String(record.proposedTask.issueNumber)} · {record.sourceInstallation} · {new Date(record.receivedAt).toLocaleString()}</span></div>
          <div className="background-actions">
            <div className="background-model">
              <Select aria-label={`Model for approved task: ${record.proposedTask.title}`} value={rowModelId} onValueChange={nextModelId => setModelByIntakeId(current => ({ ...current, [record.intakeId]: nextModelId }))} disabled={models.length === 0}
                options={[{ value: '', label: 'Choose a model' }, ...models.map(model => ({ value: model.id, label: model.name }))]} />
            </div>
            <button type="button" className="quiet" aria-label={`Reject external task: ${record.proposedTask.title}`} disabled={busyId === record.intakeId} onClick={() => void act(record.intakeId, () => props.onReject(record.intakeId))}>Reject</button>
            <button type="button" className="primary" aria-label={`Approve external task: ${record.proposedTask.title}`} disabled={busyId === record.intakeId || !rowModelId} onClick={() => void act(record.intakeId, () => props.onApprove(record.intakeId, rowModelId))}>Approve</button>
          </div>
        </li>;
      })}
    </ul>
    <h4>Approved</h4>
    {approved.length === 0 && <p className="background-muted">No approved external work.</p>}
    <ul data-intake-list="approved">
      {approved.map(record => <li key={record.intakeId} tabIndex={-1} className="background-intake-row" data-intake-id={record.intakeId}>
        <div><strong>{record.proposedTask.title}</strong><span className="background-muted">approved · {record.sourceInstallation}</span></div>
        {record.decision?.threadId && <button type="button" className="quiet" aria-label={`Open child task for ${record.proposedTask.title}`} onClick={() => props.onOpenThread(record.decision!.threadId!)}>Open child task</button>}
      </li>)}
    </ul>
    {rejected.length > 0 && <p className="background-muted">Rejected or duplicate deliveries: {String(rejected.length)}{rejected[0]?.rejectionReason ? ` (${rejected[0].rejectionReason})` : ''}</p>}
    {rejected.some(record => record.decision?.threadId) && <ul data-intake-list="rejected">
      {rejected.filter(record => record.decision?.threadId).map(record => <li key={record.intakeId} tabIndex={-1} className="background-intake-row" data-intake-id={record.intakeId}>
        <div><strong>{record.proposedTask.title}</strong><span className="background-muted">rejected · {record.sourceInstallation}</span></div>
        <button type="button" className="quiet" onClick={() => props.onOpenThread(record.decision!.threadId!)}>Open child task</button>
      </li>)}
    </ul>}
  </section>;
}

export function BackgroundWorkView(props: BackgroundWorkViewProps) {
  const { data, loading, error } = props;
  const refreshButton = useRef<HTMLButtonElement>(null);
  const activeWork = Boolean(data?.works.some(work => work.settledAtMs === null && work.state !== 'SETTLED'));
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!activeWork) return;
    setNowMs(Date.now());
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [activeWork]);
  const retry = () => {
    void Promise.resolve(props.onRefresh()).finally(() => restoreFocus(() => refreshButton.current));
  };
  const announce = loading || error || !data ? '' : `Background work updated: ${data.works.length} work item(s), ${data.schedules.length} schedule(s), ${data.intake.records.length} intake record(s).`;
  return <div className="background-work">
    <div className="background-toolbar">
      <h2>Background work</h2>
      <button ref={refreshButton} type="button" className="quiet" onClick={props.onRefresh}>Refresh</button>
    </div>
    <p className="sr-only" role="status" aria-live="polite">{announce}</p>
    <p className="background-close-warning" role="note">
      {data?.closeSummary.serviceSupervisorProven
        ? 'An approved service supervisor keeps proven service work running after close.'
        : 'Background work stops when Gen closes. No proven service supervisor is installed, and laptop sleep never runs work.'}
      {data && data.closeSummary.uncertainWork > 0 ? ` ${String(data.closeSummary.uncertainWork)} uncertain outcome(s) remain quarantined for inspection.` : ''}
    </p>
    {error && <p role="alert" className="error-text background-error">{error} <button type="button" className="quiet" onClick={retry}>Retry</button></p>}
    {loading && !data && <p role="status" className="background-muted">Loading background work…</p>}
    {data && data.works.length === 0 && data.schedules.length === 0 && data.intake.records.length === 0 && <p className="background-empty">No background work yet. Owned jobs, schedules and external proposals appear here.</p>}
    {data && <div className="background-body">
      <section aria-label="Owned background work">
        {data.works.map(work => <WorkCard key={work.workId} work={work} step={data.humanSteps.find(step => step.resumeBinding.workId === work.workId && step.deliveryState === 'PENDING') ?? data.humanSteps.find(step => step.resumeBinding.workId === work.workId)} props={props} nowMs={nowMs} />)}
      </section>
      <section className="background-schedules" aria-label="Schedules">
        <h3>Schedules</h3>
        {data.schedules.length === 0 ? <p className="background-muted">No schedules.</p> : <ul>{data.schedules.map(schedule => <ScheduleRow key={schedule.wakeupId} schedule={schedule} props={props} />)}</ul>}
      </section>
      <IntakeSection intake={data.intake} models={props.models} defaultModelId={props.defaultModelId} props={props} />
    </div>}
  </div>;
}

// ---- live host binding ----

interface BackgroundState { data: BackgroundViewData | null; loading: boolean; error: string; sequence: number }
let state: BackgroundState = { data: null, loading: false, error: '', sequence: 0 };
const listeners = new Set<() => void>();
let stop: (() => void) | undefined, flight: Promise<void> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
const publish = () => { for (const listener of listeners) listener(); };
function refreshBackgroundWork(): Promise<void> {
  return flight ??= (async () => {
    state = { ...state, loading: true }; publish();
    try {
      const value = await authenticated(() => fetch('/api/background', { credentials: 'same-origin', cache: 'no-store', redirect: 'error' })).then(read<unknown>);
      const parsed = backgroundViewResponseSchema.safeParse(value);
      if (!parsed.success) {
        state = { ...state, loading: false, error: 'The host returned an unexpected response.' }; publish();
        return;
      }
      state = { data: parsed.data, loading: false, error: '', sequence: parsed.data.sequence }; publish();
      connectEvents();
    } catch (cause) {
      state = { ...state, loading: false, error: cause instanceof Error ? cause.message : 'Background work could not load.' }; publish();
    } finally { flight = undefined; }
  })();
}
let disconnectEvents: (() => void) | undefined;
const eventsChanged = () => { clearTimeout(timer); timer = setTimeout(() => void refreshBackgroundWork(), 60); };
function connectEvents() {
  // A rejected snapshot has no trustworthy sequence; replaying events from zero can start a second refresh immediately.
  if (disconnectEvents || !listeners.size) return;
  // Desktop resyncs as soon as it registers. Wait out the earlier snapshot
  // so the new read can see changes that preceded registration.
  const snapshot = flight;
  const reconnect = () => snapshot && flight === snapshot ? snapshot.then(refreshBackgroundWork) : refreshBackgroundWork();
  disconnectEvents = subscribe(state.sequence, eventsChanged, connected => { if (!connected) { state = { ...state, error: 'Background work is reconnecting…' }; publish(); } }, reconnect);
}
function listen(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refreshBackgroundWork();
    window.addEventListener('focus', eventsChanged);
    stop = () => { disconnectEvents?.(); disconnectEvents = undefined; window.removeEventListener('focus', eventsChanged); };
  }
  return () => { listeners.delete(listener); if (!listeners.size) { clearTimeout(timer); stop?.(); stop = undefined; } };
}
function useBackgroundWork(enabled = true) {
  const current = useSyncExternalStore(enabled ? listen : () => () => {}, () => state, () => state);
  useEffect(() => { if (enabled) void refreshBackgroundWork(); }, [enabled]);
  return current;
}

export function BackgroundWork({ active = true, onOpenThread, defaultModelId = null }: { active?: boolean; onOpenThread: (threadId: string) => void | Promise<void>; defaultModelId?: string | null }) {
  const { data, loading, error } = useBackgroundWork(active);
  const [models, setModels] = useState<ModelInfo[]>([]);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void getModels().then(value => { if (!cancelled) setModels(value.models); }).catch(() => {});
    return () => { cancelled = true; };
  }, [active]);
  const mutate = async (type: string, payload: Record<string, unknown>, threadId?: string) => {
    await command(type, payload, threadId);
    await refreshBackgroundWork();
  };
  return <BackgroundWorkView
    data={data} loading={loading} error={error} models={models} defaultModelId={defaultModelId}
    onRefresh={() => refreshBackgroundWork()}
    onRespond={(requestId, revision, response, threadId) => mutate('background.human.respond', { requestId, revision, response }, threadId)}
    onDecline={(requestId, revision, threadId) => mutate('background.human.decline', { requestId, revision }, threadId)}
    onApprove={(intakeId, modelId) => mutate('intake.approve', { intakeId, modelId })}
    onReject={intakeId => mutate('intake.reject', { intakeId })}
    onPause={wakeupId => mutate('background.wakeup.pause', { wakeupId })}
    onResume={wakeupId => mutate('background.wakeup.resume', { wakeupId })}
    onCancel={(workId, threadId) => mutate('background.work.cancel', { workId }, threadId)}
    onOpenThread={id => void onOpenThread(id)}
    loadOutput={async (workId, threadId, cursor) => {
      const query = new URLSearchParams({ threadId, cursor: String(cursor) });
      return authenticated(() => fetch(`/api/background/work/${encodeURIComponent(workId)}/output?${query}`, { credentials: 'same-origin', cache: 'no-store', redirect: 'error' })).then(read<unknown>).then(readOutputPage);
    }}
  />;
}
