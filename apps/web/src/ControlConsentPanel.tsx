import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { MousePointerClick } from 'lucide-react';
import { z } from 'zod';
import { useDisposal, usePolling, type PollingTaskState } from './usePolling';
import { command, getJson, postJson } from './api';
import { controlCaptureResponseSchema, controlCommandResultSchema, controlSurfaceResponseSchema, controlTargetsResponseSchema, type ControlSurfaceModelV1, type ControlTargetCandidateV1 } from '../../../packages/contracts/interactive-control.ts';
import { nextRequest } from './request-sequence';

/** M16 consented control surface. While input is active the persistent
 * indicator shows the controlled application/tab, allowed scope and Stop
 * (U01). The consent preview separates Observe from Interact and names
 * expiry/origins (U02). With no approved driver the surface presents the
 * unavailable state: no live control is active. Captures can include private
 * data — capture never implies secrets are hidden (S05). */

const MODE_LABEL: Record<string, string> = {
  FRESH_VERIFICATION_BROWSER: 'a new, empty browser',
  CONSENTED_EXISTING_TAB: 'a tab you have open',
  SELECTED_DESKTOP_APPLICATION: 'one app on your desktop',
};
const ACTION_LABEL: Record<string, string> = { CLICK: 'click', TYPE: 'type', KEYPRESS: 'press keys', UPLOAD: 'upload files', DOWNLOAD: 'download files', NAVIGATE: 'open other pages' };
const placeOf = (mode: string) => MODE_LABEL[mode] ?? mode;
/** An empty list of sites is no limit for a browser. */
const sitesOf = (mode: string, origins: readonly string[]) => origins.length ? origins.join(', ') : mode === 'SELECTED_DESKTOP_APPLICATION' ? undefined : 'any website';
const allowed = (observe: boolean, operations: readonly string[]) => [...(observe ? ['see the screen'] : []), ...operations.map(item => ACTION_LABEL[item] ?? item)].join(', ') || 'nothing yet';
const timeLeft = (milliseconds: number) => { const seconds = Math.max(0, Math.ceil(milliseconds / 1000)); return seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`; };

/** The same row as every other decision: what it is, what it may do, and the answer. */
function ControlRow({ title, state, lines, children, more, note, live }: { title: string; state: string; lines: string[]; children?: ReactNode; more?: ReactNode; note?: { text: string; alert: boolean } | null; live?: boolean }) {
  return <section className="decision is-open control-consent-panel" aria-label="Browser and desktop control" role={live ? 'status' : undefined}>
    <div className="decision-row">
      <span className="decision-icon" aria-hidden="true"><MousePointerClick/></span>
      <div className="decision-title"><strong>{title}</strong> <span className="muted">{state}</span>{lines.map(line => <p key={line}>{line}</p>)}</div>
      <div className="decision-actions">{children}</div>
    </div>
    {more}
    {note && <p className={note.alert ? 'error-text' : 'muted'} role={note.alert ? 'alert' : 'status'}>{note.text}</p>}
  </section>;
}

const checked = <S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error('The control consent response is invalid.');
  return parsed.data;
};
const validatedCommandControl = (result: unknown) => checked(controlCommandResultSchema, result).control;


export function ControlConsentPanel(props: { threadId: string }) {
  return <ControlConsentPanelForThread key={props.threadId} {...props} />;
}
function ControlConsentPanelForThread({ threadId }: { threadId: string }) {
  const [model, setModel] = useState<ControlSurfaceModelV1 | null>(null);
  const [targetState, setTargetState] = useState<{ consentId: string; candidates: ControlTargetCandidateV1[] } | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; alert: boolean } | null>(null);
  const [capture, setCapture] = useState<{ artifactRef: string; sha256: string } | null>(null);
  const lifecycle = useDisposal();
  const modelSeq = useRef(0), mutationSeq = useRef(0), targetSeq = useRef(0), captureSeq = useRef(0);
  const modelAbort = useRef<AbortController | null>(null), mutationAbort = useRef<AbortController | null>(null), targetAbort = useRef<AbortController | null>(null), captureAbort = useRef<AbortController | null>(null);
  useEffect(() => () => {
    modelSeq.current += 1; mutationSeq.current += 1; targetSeq.current += 1; captureSeq.current += 1;
    modelAbort.current?.abort(); mutationAbort.current?.abort(); targetAbort.current?.abort(); captureAbort.current?.abort();
  }, []);
  const owns = (sequence: { current: number }, request: number) => !lifecycle.disposed && request === sequence.current;
  const invalidateSurface = () => { modelSeq.current += 1; modelAbort.current?.abort(); };
  const failureMessage = (cause: unknown, fallback: string) => ({ text: cause instanceof Error ? cause.message : fallback, alert: true });
  const load = useCallback((polling: PollingTaskState) => {
    const { request, signal } = nextRequest(modelSeq, modelAbort);
    return getJson<unknown>(`/api/threads/${encodeURIComponent(threadId)}/control`, signal).then(value => checked(controlSurfaceResponseSchema, value))
      .then(body => { if (!polling.disposed && owns(modelSeq, request)) setModel(body.control); })
      .catch(cause => { if (owns(modelSeq, request)) throw cause; });
  }, [threadId, lifecycle]);
  usePolling(load, 4000);
  const consentId = model?.state === 'consent' ? model.pendingConsent?.consentId ?? null : null;
  useEffect(() => {
    targetSeq.current += 1;
    targetAbort.current?.abort();
    setTargetState(null);
    setSelected(null);
  }, [consentId]);
  // A message belongs to the state it was about.
  const state = model?.state;
  useEffect(() => { setNote(null); }, [state, consentId]);
  // The indicator exists only while control is live or consent is pending;
  // an untouched capability stays silent rather than claiming activity.
  if (!model || (model.state === 'unavailable' && !model.pendingConsent)) return null;
  if (model.state === 'unavailable') {
    return <ControlRow title="Browser and desktop control" state="Unavailable" lines={[
      `Nothing is being controlled${model.reason ? `: ${model.reason}` : ''}.`,
      ...model.modes.map(mode => `${placeOf(mode.mode).replace(/^./, first => first.toUpperCase())}: not available${mode.reason ? ` (${mode.reason})` : ''}`),
    ]}><button type="button" className="secondary" disabled>Stop</button></ControlRow>;
  }
  const refresh = () => void load(lifecycle);
  if (model.state === 'consent' && model.pendingConsent) {
    const pending = model.pendingConsent;
    // Target selection is explicit: the approved driver names each candidate
    // and the user picks the exact one the grant binds to (S02/U02).
    const loadTargets = () => {
      const consentId = pending.consentId;
      const { request, signal } = nextRequest(targetSeq, targetAbort);
      setBusy(true); setNote(null); setTargetState(null); setSelected(null);
      void getJson<unknown>(`/api/threads/${encodeURIComponent(threadId)}/control-targets?mode=${encodeURIComponent(pending.mode)}`, signal).then(value => checked(controlTargetsResponseSchema, value))
        .then(body => { if (!owns(targetSeq, request)) return; setTargetState({ consentId, candidates: body.candidates }); if (!body.candidates.length) setNote({ text: 'No target is available for this mode.', alert: false }); })
        .catch(cause => { if (owns(targetSeq, request)) setNote(failureMessage(cause, 'Targets could not be listed.')); })
        .finally(() => { if (!lifecycle.disposed) setBusy(false); });
    };
    const visibleTargets = targetState?.consentId === pending.consentId ? targetState.candidates : null;
    const approve = () => {
      if (selected === null || visibleTargets?.[selected] === undefined) return;
      const target = visibleTargets[selected].target;
      invalidateSurface();
      const { request, signal } = nextRequest(mutationSeq, mutationAbort);
      setBusy(true); setNote(null);
      void command('control.grant', { consentId: pending.consentId, target }, threadId, undefined, undefined, signal)
        .then(receipt => { if (!owns(mutationSeq, request)) return; invalidateSurface(); setModel(validatedCommandControl(receipt.result)); setTargetState(null); })
        .catch(cause => { if (owns(mutationSeq, request)) setNote(failureMessage(cause, 'The consent could not be granted.')); })
        .finally(() => { if (!lifecycle.disposed) setBusy(false); });
    };
    const decline = () => {
      invalidateSurface();
      const { request, signal } = nextRequest(mutationSeq, mutationAbort);
      setBusy(true); setNote(null);
      void command('control.stop', {}, threadId, undefined, undefined, signal)
        .then(receipt => { if (!owns(mutationSeq, request)) return; invalidateSurface(); setModel(validatedCommandControl(receipt.result)); setTargetState(null); })
        .catch(cause => { if (owns(mutationSeq, request)) { setNote(failureMessage(cause, 'The consent could not be declined.')); refresh(); } })
        .finally(() => { if (!lifecycle.disposed) setBusy(false); });
    };
    return <ControlRow title={`Let the agent use ${placeOf(pending.mode)}?`} state="Needs you" note={note} lines={[
      `It may: ${allowed(pending.requestedObserve, pending.requestedOperations)}`,
      `Where: ${sitesOf(pending.mode, pending.allowedOrigins) ?? 'only what you choose here'}`,
      'How long: 10 minutes after you allow it',
      'Pictures of the screen can show private things. Nothing is hidden automatically.',
    ]} more={visibleTargets !== null && visibleTargets.length > 0 && <div className="control-consent-targets" role="radiogroup" aria-label="What the agent may use">
      {visibleTargets.map((candidate, index) => <label key={candidate.target.creationIdentity} className="check-field">
        <input type="radio" name="control-target" checked={selected === index} onChange={() => setSelected(index)} />
        {candidate.title ?? candidate.target.creationIdentity}
      </label>)}
    </div>}>
      <button type="button" className="quiet" onClick={decline} disabled={busy}>Decline</button>
      <button type="button" className="secondary" onClick={loadTargets} disabled={busy}>{visibleTargets !== null ? 'Refresh list' : pending.mode === 'SELECTED_DESKTOP_APPLICATION' ? 'Choose a window' : 'Choose a tab'}</button>
      <button type="button" className="primary" onClick={approve} disabled={busy || selected === null}>Approve</button>
    </ControlRow>;
  }
  const grant = model.activeGrant!, sites = sitesOf(grant.mode, grant.allowedOrigins);
  // Independent Stop (S04/U01): revokes the grant through the host command
  // path; only this thread's own control connection is closed (G03).
  const stop = () => {
    invalidateSurface();
    const { request, signal } = nextRequest(mutationSeq, mutationAbort);
    setBusy(true); setNote(null);
    void command('control.stop', {}, threadId, undefined, undefined, signal)
      .then(receipt => { if (!owns(mutationSeq, request)) return; invalidateSurface(); setModel(validatedCommandControl(receipt.result)); })
      .catch(cause => { if (owns(mutationSeq, request)) { setNote(failureMessage(cause, 'The control session could not be stopped.')); refresh(); } })
      .finally(() => { if (!lifecycle.disposed) setBusy(false); });
  };
  const captureTarget = () => {
    const { request, signal } = nextRequest(captureSeq, captureAbort);
    setBusy(true); setNote(null);
    void postJson<unknown>(`/api/threads/${encodeURIComponent(threadId)}/control-capture`, {}, signal)
      .then(value => { if (!owns(captureSeq, request)) return; const body = checked(controlCaptureResponseSchema, value); setCapture({ artifactRef: body.capture.artifactRef, sha256: body.capture.sha256 }); })
      .catch(cause => { if (owns(captureSeq, request)) setNote(failureMessage(cause, 'The capture failed.')); })
      .finally(() => { if (!lifecycle.disposed) { setBusy(false); refresh(); } });
  };
  return <ControlRow live title={`The agent can use ${placeOf(grant.mode)}`} state="Active" note={note} lines={[
    `It may: ${allowed(grant.capturePermission, grant.permittedOperations)}`,
    ...(sites ? [`Where: ${sites}`] : []),
    ...(model.expiryMs !== null ? [`How long: ${timeLeft(model.expiryMs)} left`] : []),
    ...(capture ? [`Picture saved: ${capture.artifactRef}`] : []),
  ]}>
    {grant.capturePermission && <button type="button" className="quiet" onClick={captureTarget} disabled={busy}>Take a picture</button>}
    <button type="button" className="secondary" onClick={stop} disabled={busy}>Stop</button>
  </ControlRow>;
}
