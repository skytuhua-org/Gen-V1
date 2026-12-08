import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useDisposal, usePolling, type PollingTaskState } from './usePolling';
import { authenticated, command, csrfToken, read } from './api';
import { controlCaptureResponseSchema, controlCommandResultSchema, controlSurfaceResponseSchema, controlTargetsResponseSchema, type ControlSurfaceModelV1, type ControlTargetCandidateV1 } from '../../../packages/contracts/interactive-control.ts';

/** M16 consented control surface. While input is active the persistent
 * indicator shows the controlled application/tab, allowed scope and Stop
 * (U01). The consent preview separates Observe from Interact and names
 * expiry/origins (U02). With no approved driver the surface presents the
 * unavailable state: no live control is active. Captures can include private
 * data — capture never implies secrets are hidden (S05). */

const MODE_LABEL: Record<string, string> = {
  FRESH_VERIFICATION_BROWSER: 'Fresh verification browser',
  CONSENTED_EXISTING_TAB: 'Consented existing tab',
  SELECTED_DESKTOP_APPLICATION: 'Selected desktop application',
};

const checked = <S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error('The control consent response is invalid.');
  return parsed.data;
};
const validatedCommandControl = (result: unknown) => checked(controlCommandResultSchema, result).control;

const post = <T,>(url: string, body: unknown = {}, signal?: AbortSignal) => authenticated(() => fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'x-harness-csrf': csrfToken }, body: JSON.stringify(body), ...(signal ? { signal } : {}) })).then(read<T>);

type RequestSequence = { current: number };
type RequestAbort = { current: AbortController | null };
const nextRequest = (sequence: RequestSequence, abort: RequestAbort) => {
  sequence.current += 1;
  abort.current?.abort();
  const controller = new AbortController();
  abort.current = controller;
  return { request: sequence.current, signal: controller.signal };
};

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
    return authenticated(() => fetch(`/api/threads/${encodeURIComponent(threadId)}/control`, { credentials: 'same-origin', cache: 'no-store', signal }))
      .then(read<unknown>).then(value => checked(controlSurfaceResponseSchema, value))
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
  // The indicator exists only while control is live or consent is pending;
  // an untouched capability stays silent rather than claiming activity.
  if (!model || (model.state === 'unavailable' && !model.pendingConsent)) return null;
  if (model.state === 'unavailable') {
    return (
      <section className="control-consent-panel" aria-label="Browser and desktop control">
        <header><span className="control-consent-title">Browser and desktop control</span><span className="control-consent-state">Unavailable</span></header>
        <p>No live control is active{model.reason ? `: ${model.reason}` : ''}.</p>
        <ul className="control-consent-modes">
          {model.modes.map(mode => <li key={mode.mode}>{MODE_LABEL[mode.mode] ?? mode.mode}: unavailable{mode.reason ? ` (${mode.reason})` : ''}</li>)}
        </ul>
        <p>Observe and Interact are separate permissions; neither is granted. Screenshots can include private data and are not automatically redacted.</p>
        <button type="button" disabled>Stop</button>
      </section>
    );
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
      void authenticated(() => fetch(`/api/threads/${encodeURIComponent(threadId)}/control-targets?mode=${encodeURIComponent(pending.mode)}`, { credentials: 'same-origin', cache: 'no-store', signal }))
        .then(read<unknown>).then(value => checked(controlTargetsResponseSchema, value))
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
    return (
      <section className="control-consent-panel" aria-label="Browser and desktop control">
        <header><span className="control-consent-title">Browser and desktop control</span><span className="control-consent-state">Needs permission</span></header>
        <p>{MODE_LABEL[pending.mode] ?? pending.mode}</p>
        <p>Observe: {pending.requestedObserve ? 'requested' : 'not requested'} · Interact: {pending.requestedOperations.length ? pending.requestedOperations.join(', ') : 'not requested'} · Expires 10 minutes after approval.</p>
        {pending.allowedOrigins.length > 0 && <p>Origins: {pending.allowedOrigins.join(', ')}</p>}
        <p><button type="button" onClick={loadTargets} disabled={busy}>{visibleTargets !== null ? 'Refresh targets' : pending.mode === 'SELECTED_DESKTOP_APPLICATION' ? 'Choose a window…' : 'List targets'}</button></p>
        {visibleTargets !== null && (
          <ul className="control-consent-targets">
            {visibleTargets.map((candidate, index) => (
              <li key={candidate.target.creationIdentity}>
                <label>
                  <input type="radio" name="control-target" checked={selected === index} onChange={() => setSelected(index)} />
                  {candidate.title ?? candidate.target.creationIdentity}
                </label>
              </li>
            ))}
          </ul>
        )}
        {note && <p role={note.alert ? 'alert' : 'status'}>{note.text}</p>}
        <p>Screenshots can include private data and are not automatically redacted.</p>
        <p>
          <button type="button" onClick={approve} disabled={busy || selected === null}>Approve</button>
          <button type="button" onClick={decline} disabled={busy}>Decline</button>
        </p>
      </section>
    );
  }
  const grant = model.activeGrant!;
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
    void post<unknown>(`/api/threads/${encodeURIComponent(threadId)}/control-capture`, {}, signal)
      .then(value => { if (!owns(captureSeq, request)) return; const body = checked(controlCaptureResponseSchema, value); setCapture({ artifactRef: body.capture.artifactRef, sha256: body.capture.sha256 }); })
      .catch(cause => { if (owns(captureSeq, request)) setNote(failureMessage(cause, 'The capture failed.')); })
      .finally(() => { if (!lifecycle.disposed) { setBusy(false); refresh(); } });
  };
  return (
    <section className="control-consent-panel" aria-label="Browser and desktop control" role="status">
      <header><span className="control-consent-title">Controlled {grant.target.kind === 'BROWSER_TAB' ? 'tab' : 'application'}</span><span className="control-consent-state">Active</span></header>
      <p>{MODE_LABEL[grant.mode] ?? grant.mode} · Observe {grant.capturePermission ? 'allowed' : 'not allowed'} · Interact {grant.permittedOperations.length ? grant.permittedOperations.join(', ') : 'not allowed'}</p>
      {model.expiryMs !== null && <p>Permission expires in {Math.max(0, Math.ceil(model.expiryMs / 1000))}s{grant.allowedOrigins.length ? ` · Origins: ${grant.allowedOrigins.join(', ')}` : ''}</p>}
      {grant.capturePermission && <p><button type="button" onClick={captureTarget} disabled={busy}>Capture</button>{capture && <span> saved {capture.artifactRef} (sha256 {capture.sha256.slice(0, 12)}…)</span>}</p>}
      {note && <p role={note.alert ? 'alert' : 'status'}>{note.text}</p>}
      <button type="button" onClick={stop} disabled={busy}>Stop</button>
    </section>
  );
}
