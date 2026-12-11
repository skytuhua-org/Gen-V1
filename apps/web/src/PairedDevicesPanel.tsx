import { useCallback, useEffect, useRef, useState } from 'react';
import { authenticated, csrfToken, read } from './api';
import { checkedResponse } from './response-validation';
import { devicePairingChallengeResponseSchema, deviceSurfaceSchema, type DeviceSurface, type DeviceSurfacePending, type DeviceSurfaceRow } from '../../../packages/contracts/paired-device.ts';
import { settingsOperation } from './settings-operations';
import { useDisposal, usePolling, type PollingTaskState } from './usePolling';

/** M17 paired devices management surface (U01/G). The approval screen names
 * the claimed device fingerprint, the exact requested project scopes and the
 * read-only/control distinction: VIEW_TASKS is read-only, VIEW_EVIDENCE is a
 * separate explicit consent, and SUBMIT_INPUT is a separate explicit grant
 * shown enabled only when the host proves durable input and exact authority (S08).
 * Revoke is local and immediate with a visible last-seen time. Remote access
 * requires a configured authenticated TLS transport; downloaded device data
 * cannot be remotely undisclosed with certainty (S09). */

type DeviceRow = DeviceSurfaceRow;
type PendingRow = DeviceSurfacePending;

const post = (url: string, body: unknown = {}, signal?: AbortSignal) =>
  authenticated(() => fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'x-harness-csrf': csrfToken }, body: JSON.stringify(body), ...(signal ? { signal } : {}) })).then(read<unknown>);

type RequestSequence = { current: number };
type RequestAbort = { current: AbortController | null };
const nextRequest = (sequence: RequestSequence, abort: RequestAbort) => {
  sequence.current += 1;
  abort.current?.abort();
  const controller = new AbortController();
  abort.current = controller;
  return { request: sequence.current, signal: controller.signal };
};
const SCOPE_LABEL: Record<string, string> = {
  VIEW_TASKS: 'Read tasks',
  VIEW_EVIDENCE: 'Read evidence (separate consent)',
  SUBMIT_INPUT: 'Submit input (explicit grant)',
};
const projectLabel = (id: string) => id === 'personal' ? 'Personal tasks (no project)' : id;

export function PairedDevicesPanel() {
  const [surface, setSurface] = useState<DeviceSurface | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<{ pairingId: string; challenge: string; expiresAt: string } | null>(null);
  const [evidenceConsents, setEvidenceConsents] = useState<Record<string, boolean>>({});
  const lifecycle = useDisposal();
  const surfaceSeq = useRef(0);
  const surfaceAbort = useRef<AbortController | null>(null);
  const mutationSeq = useRef(0);
  const mutationAbort = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  useEffect(() => () => {
    surfaceSeq.current += 1; mutationSeq.current += 1;
    surfaceAbort.current?.abort(); mutationAbort.current?.abort();
  }, []);
  const load = useCallback((polling: PollingTaskState) => {
    const { request, signal } = nextRequest(surfaceSeq, surfaceAbort);
    return authenticated(() => fetch('/api/devices', { credentials: 'same-origin', cache: 'no-store', signal }))
      .then(read<unknown>).then(value=>checkedResponse(deviceSurfaceSchema,value,'The paired devices response is invalid.'))
      .then(value => { if (!polling.disposed && !lifecycle.disposed && request === surfaceSeq.current) { setSurface(value); setError(''); } })
      .catch(cause => { if (!lifecycle.disposed && request === surfaceSeq.current) throw cause; });
  }, [lifecycle]);
  const report = useCallback((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)), []);
  usePolling(load, 5000, report);
  const run = (action: (signal: AbortSignal, active: () => boolean) => Promise<unknown>) => {
    if (busyRef.current) return;
    surfaceSeq.current += 1; surfaceAbort.current?.abort();
    const { request, signal } = nextRequest(mutationSeq, mutationAbort);
    const active = () => !lifecycle.disposed && request === mutationSeq.current;
    busyRef.current = true; setBusy(true);
    void action(signal, active).then(() => { if (active()) return load(lifecycle); }).catch(cause => { if (!lifecycle.disposed) setError(cause instanceof Error ? cause.message : String(cause)); }).finally(() => { busyRef.current = false; if (!lifecycle.disposed) setBusy(false); });
  };

  const issue = () => run(async (signal, active) => {
    const next = await settingsOperation(() => post('/api/device-pairing/challenges', {}, signal).then(value=>checkedResponse(devicePairingChallengeResponseSchema,value,'The pairing challenge response is invalid.')));
    if (active()) setChallenge(next);
  });
  const confirm = (pending: PendingRow) => run(async (signal, active) => {
    await settingsOperation(() => post(`/api/device-pairing/${encodeURIComponent(pending.pairingId)}/confirm`, {
      scopes: pending.requestedScopes, projects: pending.requestedProjects,
      ...(pending.requestedScopes.includes('VIEW_EVIDENCE') ? { evidenceConsent: evidenceConsents[pending.pairingId] === true } : {}),
    }, signal));
    if (!active()) return;
    setChallenge(null); setEvidenceConsents(current => { const next = { ...current }; delete next[pending.pairingId]; return next; });
  });
  const deny = (pending: PendingRow) => run(signal => settingsOperation(() => post(`/api/device-pairing/${encodeURIComponent(pending.pairingId)}/deny`, {}, signal)));
  const revoke = (device: DeviceRow) => run(signal => settingsOperation(() => post(`/api/devices/${encodeURIComponent(device.grantId)}/revoke`, {}, signal)));

  return (
    <section className="settings-card paired-devices" data-setting-id="paired-devices-panel">
      <h2>Paired devices</h2>
      <p className="settings-card-intro">
        Paired devices receive a read-only view of approved projects over a configured authenticated TLS transport.
        {surface?.submitInputAvailable
          ? 'Remote input submission is a separate explicit grant limited to exact durable input and prepared-operation approval.'
          : 'Remote input submission is unavailable on this host; requests for it fail closed.'}
        Data already downloaded to a device cannot be remotely undisclosed with certainty.
      </p>
      {error && <p role="alert" className="error-text">{error}</p>}
      {surface?.pending.map(pending => (
        <section key={pending.pairingId} className="settings-row" data-pairing-id={pending.pairingId}>
          <div className="settings-row-copy">
            <h2>Approve {pending.deviceIdentity?.label ?? pending.deviceIdentity?.deviceId ?? 'device'}?</h2>
            <p>
              Fingerprint: {pending.deviceIdentity?.fingerprint ?? 'not supplied'} ·
              Projects: {pending.requestedProjects.map(projectLabel).join(', ') || 'none'} ·
              Permission: {pending.requestedScopes.map(scope => SCOPE_LABEL[scope] ?? scope).join(', ') || 'none'} ·
              {pending.requestedScopes.includes('SUBMIT_INPUT')
                ? surface?.submitInputAvailable
                  ? 'Includes explicit remote input submission; exact operation approval only'
                  : 'Remote input is unavailable; approval fails closed'
                : 'Read only (no remote control)'}
            </p>
            {pending.requestedScopes.includes('VIEW_EVIDENCE') && (
              <label className="field"><input type="checkbox" checked={evidenceConsents[pending.pairingId] === true} onChange={event => setEvidenceConsents(current => ({ ...current, [pending.pairingId]: event.target.checked }))} /> Explicitly consent to evidence read access</label>
            )}
          </div>
          <div className="settings-row-control">
            <button type="button" className="secondary" disabled={busy || (pending.requestedScopes.includes('VIEW_EVIDENCE') && evidenceConsents[pending.pairingId] !== true) || (pending.requestedScopes.includes('SUBMIT_INPUT') && !surface?.submitInputAvailable)} onClick={() => confirm(pending)}>{pending.requestedScopes.includes('SUBMIT_INPUT') ? 'Approve requested access' : 'Approve read-only access'}</button>
            <button type="button" className="quiet" disabled={busy} onClick={() => deny(pending)}>Deny</button>
          </div>
        </section>
      ))}
      {challenge && (
        <section className="settings-row">
          <div className="settings-row-copy">
            <h2>Pairing code</h2>
            <p>Enter this one-time code on the device, then approve its request here. It expires {new Date(challenge.expiresAt).toLocaleTimeString()}.</p>
          </div>
          <code className="settings-value" data-challenge>{challenge.challenge}</code>
        </section>
      )}
      {(surface?.devices.length ?? 0) === 0 && !surface?.pending.length && !challenge && <p className="settings-empty">No paired devices.</p>}
      {surface?.devices.map(device => (
        <section key={device.grantId} className="settings-row" data-grant-id={device.grantId}>
          <div className="settings-row-copy">
            <h2>{device.label ?? device.deviceId}{device.state !== 'active' ? ` (${device.state})` : ''}</h2>
            <p>
              Fingerprint: {device.fingerprint ?? 'not supplied'} ·
              Projects: {device.approvedProjects.map(projectLabel).join(', ') || 'none'} ·
              {device.scopes.map(scope => SCOPE_LABEL[scope] ?? scope).join(', ')} ·
              {device.scopes.includes('SUBMIT_INPUT')
                ? surface?.submitInputAvailable
                  ? 'Explicit input submission granted; exact approvals only'
                  : 'Input grant is unavailable on this host'
                : 'Read only'}{device.lastSeenAt ? ` · Last seen ${new Date(device.lastSeenAt).toLocaleString()}` : ' · Never connected'}
            </p>
          </div>
          <div className="settings-row-control">
            {device.state === 'active' && <button type="button" className="secondary" disabled={busy} onClick={() => revoke(device)}>Revoke</button>}
          </div>
        </section>
      ))}
      <div className="settings-inline-controls">
        <button type="button" className="secondary" disabled={busy} onClick={issue}>Pair a device</button>
      </div>
    </section>
  );
}
