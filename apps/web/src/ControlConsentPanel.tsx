import { useCallback, useRef, useState } from 'react';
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

const post = <T,>(url: string, body: unknown = {}) => authenticated(() => fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'x-harness-csrf': csrfToken }, body: JSON.stringify(body) })).then(read<T>);

export function ControlConsentPanel({ threadId }: { threadId: string }) {
  const [model, setModel] = useState<ControlSurfaceModelV1 | null>(null);
  const [targets, setTargets] = useState<ControlTargetCandidateV1[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [capture, setCapture] = useState<{ artifactRef: string; sha256: string } | null>(null);
  const current = useRef(threadId);
  const lifecycle = useDisposal();
  current.current = threadId;
  const load = useCallback((polling: PollingTaskState) => authenticated(() => fetch(`/api/threads/${encodeURIComponent(threadId)}/control`, { credentials: 'same-origin', cache: 'no-store' }))
    .then(read<unknown>).then(value => checked(controlSurfaceResponseSchema, value))
    .then(body => { if (!polling.disposed && !lifecycle.disposed && current.current === threadId) setModel(body.control); }), [threadId, lifecycle]);
  usePolling(load, 4000);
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
      setBusy(true); setNote(null); setTargets(null); setSelected(null);
      void authenticated(() => fetch(`/api/threads/${encodeURIComponent(threadId)}/control-targets?mode=${encodeURIComponent(pending.mode)}`, { credentials: 'same-origin', cache: 'no-store' }))
        .then(read<unknown>).then(value => checked(controlTargetsResponseSchema, value))
        .then(body => { setTargets(body.candidates); if (!body.candidates.length) setNote('No target is available for this mode.'); })
        .catch(cause => setNote(cause instanceof Error ? cause.message : 'Targets could not be listed.'))
        .finally(() => setBusy(false));
    };
    const approve = () => {
      if (selected === null || !targets?.[selected]) return;
      setBusy(true); setNote(null);
      void command('control.grant', { consentId: pending.consentId, target: targets[selected].target }, threadId)
        .then(receipt => { setModel(validatedCommandControl(receipt.result)); setTargets(null); })
        .catch(cause => setNote(cause instanceof Error ? cause.message : 'The consent could not be granted.'))
        .finally(() => setBusy(false));
    };
    const decline = () => {
      void command('control.stop', {}, threadId).then(receipt => { setModel(validatedCommandControl(receipt.result)); setTargets(null); }).catch(() => {});
    };
    return (
      <section className="control-consent-panel" aria-label="Browser and desktop control">
        <header><span className="control-consent-title">Browser and desktop control</span><span className="control-consent-state">Needs permission</span></header>
        <p>{MODE_LABEL[pending.mode] ?? pending.mode}</p>
        <p>Observe: {pending.requestedObserve ? 'requested' : 'not requested'} · Interact: {pending.requestedOperations.length ? pending.requestedOperations.join(', ') : 'not requested'} · Expires 10 minutes after approval.</p>
        {pending.allowedOrigins.length > 0 && <p>Origins: {pending.allowedOrigins.join(', ')}</p>}
        <p><button type="button" onClick={loadTargets} disabled={busy}>{targets !== null ? 'Refresh targets' : pending.mode === 'SELECTED_DESKTOP_APPLICATION' ? 'Choose a window…' : 'List targets'}</button></p>
        {targets !== null && (
          <ul className="control-consent-targets">
            {targets.map((candidate, index) => (
              <li key={candidate.target.creationIdentity}>
                <label>
                  <input type="radio" name="control-target" checked={selected === index} onChange={() => setSelected(index)} />
                  {candidate.title ?? candidate.target.creationIdentity}
                </label>
              </li>
            ))}
          </ul>
        )}
        {note && <p>{note}</p>}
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
  const stop = () => { void command('control.stop', {}, threadId).then(receipt => { setModel(validatedCommandControl(receipt.result)); }).catch(() => {}); };
  const captureTarget = () => {
    setBusy(true); setNote(null);
    void post<unknown>(`/api/threads/${encodeURIComponent(threadId)}/control-capture`)
      .then(value => { const body = checked(controlCaptureResponseSchema, value); setCapture({ artifactRef: body.capture.artifactRef, sha256: body.capture.sha256 }); })
      .catch(cause => setNote(cause instanceof Error ? cause.message : 'The capture failed.'))
      .finally(() => { setBusy(false); refresh(); });
  };
  return (
    <section className="control-consent-panel" aria-label="Browser and desktop control" role="status">
      <header><span className="control-consent-title">Controlled {grant.target.kind === 'BROWSER_TAB' ? 'tab' : 'application'}</span><span className="control-consent-state">Active</span></header>
      <p>{MODE_LABEL[grant.mode] ?? grant.mode} · Observe {grant.capturePermission ? 'allowed' : 'not allowed'} · Interact {grant.permittedOperations.length ? grant.permittedOperations.join(', ') : 'not allowed'}</p>
      {model.expiryMs !== null && <p>Permission expires in {Math.max(0, Math.ceil(model.expiryMs / 1000))}s{grant.allowedOrigins.length ? ` · Origins: ${grant.allowedOrigins.join(', ')}` : ''}</p>}
      {grant.capturePermission && <p><button type="button" onClick={captureTarget} disabled={busy}>Capture</button>{capture && <span> saved {capture.artifactRef} (sha256 {capture.sha256.slice(0, 12)}…)</span>}</p>}
      {note && <p>{note}</p>}
      <button type="button" onClick={stop}>Stop</button>
    </section>
  );
}
