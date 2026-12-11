import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { VerificationFindingRow as FindingRow, VerificationPanelModel as Model, VerificationPanelRow as Row } from '../../../packages/core/verification-read-models';
import { verificationPanelResponseSchema } from '../../../packages/contracts/verification-panel.ts';
import { authenticated, command, read } from './api';
import {VerificationArtifact, isRetainedVerificationArtifact} from './VerificationArtifact';

/** M06 verification panel — additive read model. Columns: requirement,
 * observed check, source revision, outcome, freshness, verifier, evidence.
 * Stale results never render as green badges; a Stale banner marks evidence
 * bound to an older source cut. */

const LABEL_TEXT: Record<NonNullable<Model['label']>, string> = {
  VERIFIED: 'Verified',
  COMPLETED_UNVERIFIED: 'Completed unverified',
  FAILED: 'Failed',
  BLOCKED: 'Blocked',
};

function outcomeClass(outcome: string, freshness: Row['freshness']): string {
  if (freshness === 'STALE') return 'verification-outcome stale';
  if ((outcome === 'PASS' || outcome === 'VERIFIED') && freshness === 'CURRENT') return 'verification-outcome pass';
  if (outcome === 'FAIL' || outcome === 'FAILED') return 'verification-outcome fail';
  return 'verification-outcome other';
}

const rowKey = (row: Row, index: number) => JSON.stringify([row.requirement, row.checkId ?? `missing-${index}`]);
const detailsLabel = (row: Row) => `Check details for ${row.checkId} (${row.requirement})`;

function DetailField({label, children, wide = false}: {label: string; children: ReactNode; wide?: boolean}) {
  return <div className={wide ? 'verification-detail-wide' : undefined}><dt>{label}</dt><dd aria-label={label}>{children}</dd></div>;
}

function CheckDetails({row, id, threadId, close}: {row: Row; id: string; threadId: string; close: () => void}) {
  const panel = useRef<HTMLElement>(null), details = row.details!;
  const retained = row.evidence.filter(isRetainedVerificationArtifact);
  const [selected, select] = useState<string | null>(() => retained[0] ?? null);
  const active = selected && retained.includes(selected) ? selected : retained[0] ?? null;
  useEffect(() => {panel.current?.focus({preventScroll: true}); panel.current?.scrollIntoView({block: 'nearest'});}, []);
  return <section ref={panel} id={id} className="verification-check-details" aria-label={detailsLabel(row)} tabIndex={-1}>
    <header><div><h3>Check details</h3><p>{row.requirement} · {row.checkId}</p></div><button type="button" className="quiet" onClick={close}>Close check details</button></header>
    <dl>
      <DetailField label="Recorded outcome"><span className={outcomeClass(row.outcome, row.freshness)}>{row.outcome}</span></DetailField>
      <DetailField label="Current freshness">{row.freshness ?? 'Not reported'}</DetailField>
      <DetailField label="Arguments (JSON)" wide><pre tabIndex={0}>{JSON.stringify(details.argv, null, 2)}</pre></DetailField>
      <DetailField label="Working directory identity" wide><code>{details.cwdIdentity}</code></DetailField>
      <DetailField label="Code digest"><code>{details.codeDigest}</code></DetailField>
      <DetailField label="Dependency digest"><code>{details.dependencyDigest}</code></DetailField>
      <DetailField label="Recipe digest"><code>{details.recipeDigest}</code></DetailField>
      <DetailField label="Environment identity"><code>{details.environmentId}</code></DetailField>
      <DetailField label="Execution identity"><code>{row.verifier ?? 'Not reported'}</code></DetailField>
      <DetailField label="Observation kind">{details.observationKind}</DetailField>
      <DetailField label="Started"><time dateTime={details.startedAt}>{details.startedAt}</time></DetailField>
      <DetailField label="Ended"><time dateTime={details.endedAt}>{details.endedAt}</time></DetailField>
      <DetailField label="Exit code">{details.exitCode ?? 'Not reported'}</DetailField>
      <DetailField label="Recorded detail" wide><pre tabIndex={0}>{details.detail ?? 'Not reported'}</pre></DetailField>
    </dl>
    {details.visual && <><h4>Browser observation</h4><dl>
      <DetailField label="Expected" wide><pre tabIndex={0}>{details.visual.assertion}</pre></DetailField>
      <DetailField label="Observed" wide><pre tabIndex={0}>{details.visual.observed}</pre></DetailField>
      <DetailField label="Origin"><code>{details.visual.origin}</code></DetailField>
      <DetailField label="Viewport">{details.visual.viewport.width} × {details.visual.viewport.height}</DetailField>
      <DetailField label="Checklist item"><code>{details.visual.checklistItemId}</code></DetailField>
      <DetailField label="Action trace"><code>{details.visual.actionTraceId}</code></DetailField>
      <DetailField label="Screenshot digest" wide><code>{details.visual.screenshotDigest ?? 'Not captured'}</code></DetailField>
    </dl></>}
    <h4>Artifact references</h4>
    {row.evidence.length ? <ul>{row.evidence.map((ref, index) => <li key={index}>{isRetainedVerificationArtifact(ref) && <button type="button" className="quiet" aria-pressed={active === ref} onClick={() => select(ref)}>Artifact {index + 1}</button>}<code>{ref}</code></li>)}</ul> : <p>None recorded.</p>}
    {active && <VerificationArtifact key={`${threadId}:${active}`} threadId={threadId} artifactRef={active} />}
  </section>;
}

const FINDING_SOURCE_STATE: Record<FindingRow['sourceState'], string> = {
  CURRENT: 'Current',
  STALE: 'Stale: source edited since recording',
  UNAVAILABLE: 'Source unavailable: custody missing',
  INDETERMINATE: 'Freshness indeterminate: no attested source root',
};


const STOP_REASON: Record<string, string> = {
  PASSED: 'Passed',
  UNCHANGED_FAILURE: 'Unchanged failure',
  BUDGET: 'Budget exhausted',
  REVOKED: 'Revoked',
  CONFLICT: 'Source or owner changed',
  BLOCKED: 'Source or owner changed',
  CANCELLED: 'Cancelled',
};

function RepairControls({threadId, workflow, refresh}: {threadId: string; workflow: NonNullable<Model['workflow']>; refresh: () => void}) {
  const repair = workflow.repair;
  const [seconds, setSeconds] = useState(() => String(Math.max(1, Math.ceil(workflow.suggestedBudget.ms / 1000))));
  const [tokens, setTokens] = useState(() => String(workflow.suggestedBudget.tokens));
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (kind: string, type: string, payload: Record<string, unknown>) => {
    if (pending) return;
    setPending(kind); setError(null);
    try {
      await command(type, payload, threadId);
      refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Verification command failed.');
    } finally { setPending(null); }
  };
  return <section className="verification-repair" aria-label="Bounded repair">
    <h4>Bounded repair</h4>
    {error && <p role="alert">{error}</p>}
    {workflow.unavailableReason && <p>{workflow.unavailableReason}</p>}
    {repair ? <>
      <p>{repair.attempts} of {repair.maxAttempts} attempts used</p>
      {repair.state === 'AWAITING_APPROVAL' && <p>Awaiting approval</p>}
      {repair.state === 'RUNNING' && <p>Running</p>}
      <p>{repair.remainingTokens} QA tokens remaining</p>
      <p>{Math.ceil(repair.remainingMs / 1000)} seconds remaining</p>
      {repair.stopped && <p>Stop reason: {STOP_REASON[repair.stopped] ?? repair.stopped}</p>}
      {repair.stopDetail && repair.stopped !== 'BUDGET' && repair.stopped !== 'CANCELLED' && <p>{repair.stopDetail}</p>}
      {repair.unavailableReason && <p>{repair.unavailableReason}</p>}
      {repair.canContinue && <button type="button" disabled={pending !== null} onClick={() => void run('next', 'verification.repair.next', {planId: repair.planId, revision: repair.revision})}>Prepare next attempt</button>}
      <button type="button" disabled={!repair.canStop || pending !== null} onClick={() => void run('stop', 'verification.repair.stop', {planId: repair.planId, revision: repair.revision})}>Stop repair</button>
    </> : <>
      <label>Repair time limit (seconds)<input type="number" min="1" max="1800" value={seconds} onChange={event => setSeconds(event.currentTarget.value)} /></label>
      <label>Repair QA token budget<input type="number" min="0" max="300000" value={tokens} onChange={event => setTokens(event.currentTarget.value)} /></label>
      <button type="button" disabled={!workflow.canStartRepair || pending !== null} onClick={() => void run('start', 'verification.repair.start', {executionId: workflow.executionId, budget: {tokens: Number(tokens) || 0, ms: Math.max(1000, Math.floor((Number(seconds) || 0) * 1000))}})}>Start bounded repair</button>
    </>}
    <button type="button" disabled={!workflow.canRerun || pending !== null} onClick={() => void run('rerun', 'verification.rerun', {executionId: workflow.executionId})}>Rerun checks</button>
  </section>;
}

/** Scoped security evidence, owner-bounded and advisory only. Reproduction is
 * rendered as a recorded-presence label, never an executable control, and no
 * numeric severity or confidence is inferred. */
function Findings({ findings }: { findings: Model['findings'] }) {
  return <section className="verification-findings" aria-label="Security findings">
    <h4>Security findings</h4>
    {findings.omitted > 0 && <p role="status">{findings.omitted} further finding{findings.omitted === 1 ? '' : 's'} omitted (the list is bounded).</p>}
    {findings.rows.length === 0 ? <p>No security findings recorded for this owner.</p> : <ul>
      {findings.rows.map((finding) => <li key={`${finding.findingId}:${finding.blobRevision}`}>
        <dl>
          <DetailField label="Source"><code>{finding.path}{finding.line !== null ? `:${finding.line}` : ''}</code> at <code>{finding.blobRevision}</code></DetailField>
          <DetailField label="Freshness">{FINDING_SOURCE_STATE[finding.sourceState]}</DetailField>
          <DetailField label="Status">{finding.status}</DetailField>
          <DetailField label="Authorized scope" wide>{finding.authorizedScope}</DetailField>
          <DetailField label="Observation" wide>{finding.observation}</DetailField>
          <DetailField label="Impact" wide>{finding.impact}</DetailField>
          <DetailField label="Reproduction">{finding.reproductionRecorded ? 'Recorded (not executable here)' : 'None recorded'}</DetailField>
          <DetailField label="Evidence quality">Advisory: recorded observation, not an executed check</DetailField>
        </dl>
      </li>)}
    </ul>}
  </section>;
}

export function VerificationPanel({ threadId }: { threadId: string }) {
  return <VerificationReadPanel key={threadId} threadId={threadId} />;
}

function VerificationReadPanel({ threadId }: { threadId: string }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const [state, setState] = useState<{threadId: string; model: Model | null; unavailable: boolean} | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null), opener = useRef<HTMLButtonElement | null>(null), id = useId();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | null = null;
    let generation = 0;
    let disposed = false;
    const visible = () => document.visibilityState === 'visible';
    const clearTimer = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined; };
    const load = async () => {
      if (disposed || request || !visible()) return;
      const controller = new AbortController();
      const owner = ++generation;
      request = controller;
      const current = () => !disposed && owner === generation && !controller.signal.aborted && visible();
      try {
        const response = await authenticated(() => fetch(`/api/threads/${encodeURIComponent(threadId)}/verification`, {
          credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        }));
        const parsed = verificationPanelResponseSchema.safeParse(await read<unknown>(response));
        if (!parsed.success) throw Error('The verification response is invalid.');
        if (current()) setState({threadId, model: parsed.data.verification as Model, unavailable: false});
      } catch {
        if (current()) setState({threadId, model: null, unavailable: true});
      } finally {
        if (request === controller) request = null;
        // One read owns the next poll. A slower old response cannot replace a
        // newer source result, and a hidden owner has no outstanding request.
        if (current() && timer === undefined) timer = setTimeout(() => { timer = undefined; void load(); }, 4000);
      }
    };
    const visibility = () => {
      if (visible()) {
        if (!request && timer === undefined) void load();
        return;
      }
      generation++;
      clearTimer();
      const active = request;
      request = null;
      active?.abort();
    };
    document.addEventListener('visibilitychange', visibility);
    visibility();
    return () => {
      disposed = true;
      generation++;
      document.removeEventListener('visibilitychange', visibility);
      clearTimer();
      request?.abort();
    };
  }, [threadId, refreshKey]);
  // Render-time ownership matters: effects run after the newly selected owner
  // renders, so resetting state in an effect alone can show the prior result.
  const current = state?.threadId === threadId ? state : null;
  const model = current?.model;
  const expandedRow = model?.rows.find((row, index) => rowKey(row, index) === expanded && row.details);
  if (current?.unavailable) return <section className="verification-panel" aria-label="Verification">
    <p role="status">Verification unavailable. The current evidence could not be refreshed.</p>
  </section>;
  // Responses pre-dating the scoped-findings contract can omit the field;
  // absent findings are unknown evidence, not an empty list, so the section
  // is skipped rather than rendered as clean.
  const findings = model?.findings as Model['findings'] | undefined;
  if (!model || (!model.label && !model.rows.length && !findings?.rows.length)) return null;
  return (
    <section className="verification-panel" aria-label="Verification" tabIndex={0}>
      <header>
        <span className="verification-title">Verification</span>
        {model.label && <span className={outcomeClass(model.label, 'CURRENT')}>{LABEL_TEXT[model.label]}</span>}
        {model.staleBanner && <span className="verification-stale-banner">Stale results: evidence belongs to an earlier source</span>}
      </header>
      {model.workflow && <RepairControls threadId={threadId} workflow={model.workflow} refresh={() => setRefreshKey(value => value + 1)} />}
      {model.summary.missing.length > 0 && (
        <p className="verification-missing">Missing checks: {model.summary.missing.join('; ')}</p>
      )}
      <p id={`${id}-scroll-help`} className="sr-only">Use the left and right arrow keys to scroll through all check columns.</p>
      <div className="verification-table-scroll" role="region" aria-label="Verification checks" aria-describedby={`${id}-scroll-help`} tabIndex={0}><table className="verification-table">
        <thead>
          <tr><th>Requirement</th><th>Observed check</th><th>Source revision</th><th>Outcome</th><th>Freshness</th><th>Verifier</th><th>Evidence</th></tr>
        </thead>
        <tbody>
          {model.rows.map((row, index) => (
            <tr key={rowKey(row, index)}>
              <td>{row.requirement}</td>
              <td>{row.details ? <button type="button" className="verification-check-trigger" aria-label={detailsLabel(row)} aria-expanded={expanded === rowKey(row, index)} aria-controls={`${id}-details`} onClick={event => {opener.current = event.currentTarget; setExpanded(previous => previous === rowKey(row, index) ? null : rowKey(row, index));}}><code>{row.check || row.checkId}</code></button> : <code>{row.check}</code>}{row.phase ? ` (${row.phase})` : ''}</td>
              <td><code>{row.sourceRevision}</code></td>
              <td><span className={outcomeClass(row.outcome, row.freshness)}>{row.outcome}</span></td>
              <td>{row.freshness ?? '—'}</td>
              <td>{row.verifier ?? '—'}</td>
              <td>{row.evidence.length ? row.evidence.map((ref, i) => <div key={i}><code>{ref}</code></div>) : row.missing.join('; ') || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {model.rowsOmitted ? <p role="status">{model.rowsOmitted} further verification row{model.rowsOmitted === 1 ? '' : 's'} omitted (the list is bounded).</p> : null}
      {expandedRow && <CheckDetails key={expanded} id={`${id}-details`} row={expandedRow} threadId={threadId} close={() => {setExpanded(null); opener.current?.focus();}} />}
      {findings && <Findings findings={findings} />}
    </section>
  );
}
