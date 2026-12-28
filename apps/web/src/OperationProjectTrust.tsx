import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Operation, Thread } from '../../../packages/contracts';
import type { OperationProjectTrustReview, OperationProjectTrustStatus as TrustStatus } from '../../../packages/contracts/operation-project-trust';
import { Modal } from '../../../packages/ui-shell/Modal';
import { decideOperationProjectTrust, getOperationProjectTrust, getOperationProjectTrustStatus, revokeOperationProjectTrust } from './operation-project-trust-api';
import './operation-project-trust.css';
import {errorMessage} from '../../../packages/ui-shell/format-utils';

export interface ProjectTrustReadiness { key: string; allowed: boolean }
const message = (cause: unknown) => errorMessage(cause, 'The project trust request could not be completed.');
const labels = { required: 'Your trust is needed', trusted: 'You trust these files', declined: 'You did not trust these files', revoked: 'You took your trust back', invalidated: 'The files or the chat changed since you checked them' } as const;

/** One mounted session per complete operation/owner key. A late read or decision
 * from an earlier session cannot enable this operation's approval control. */
export function OperationProjectTrust({ operation, owner, ownerKey, onReady }: {
  operation: Operation; owner?: Thread; ownerKey: string; onReady(value: ProjectTrustReadiness): void;
}) {
  const target = useMemo(() => ({ threadId: operation.threadId, operationId: operation.id, operationRevision: operation.revision }),
    [operation.threadId, operation.id, operation.revision]);
  const capturedOwner = useMemo(() => owner, [ownerKey]);
  const [view, setView] = useState<OperationProjectTrustReview>(), [loading, setLoading] = useState(true);
  const [error, setError] = useState(''), [actionError, setActionError] = useState(''), [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false), [hostSelected, setHostSelected] = useState(false), [expired, setExpired] = useState(false);
  const active = useRef(true), generation = useRef(0), locked = useRef(false);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; generation.current++; }; }, []);
  const load = useCallback(async () => {
    const request = ++generation.current;
    onReady({ key: ownerKey, allowed: false }); setLoading(true); setError(''); setView(undefined); setHostSelected(false);
    try {
      const next = await getOperationProjectTrust(target, capturedOwner);
      if (!active.current || request !== generation.current) return;
      setView(next); onReady({ key: ownerKey, allowed: !next.enabled || next.current.decision === 'trusted' });
    } catch (cause) {
      if (active.current && request === generation.current) setError(message(cause));
    } finally { if (active.current && request === generation.current) setLoading(false); }
  }, [target, capturedOwner, ownerKey, onReady]);
  useEffect(() => { void load(); }, [load]);
  const current = view?.enabled ? view : undefined;
  useEffect(() => {
    if (!current) { setExpired(false); return; }
    const remaining = Date.parse(current.expiresAt) - Date.now();
    setExpired(remaining <= 0);
    if (remaining <= 0) return;
    const timer = setTimeout(() => setExpired(true), Math.min(remaining, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [current?.reviewId, current?.expiresAt]);
  const act = async (decision: 'trusted' | 'declined' | 'revoke') => {
    if (!current || locked.current || decision === 'trusted' && !hostSelected) return;
    if (decision !== 'revoke' && Date.parse(current.expiresAt) <= Date.now()) { setExpired(true); return; }
    locked.current = true; setBusy(true); setActionError(''); onReady({ key: ownerKey, allowed: false });
    try {
      if (decision === 'revoke') await revokeOperationProjectTrust({ ...target, trustId: current.current.trustId, expectedTrustRevision: current.current.revision });
      else await decideOperationProjectTrust({ ...target, reviewId: current.reviewId, expectedTrustRevision: current.current.revision,
        decision, ...(decision === 'trusted' ? { executionMode: 'TRUSTED_HOST' as const } : {}) });
      if (!active.current) return;
      setOpen(false); await load();
    } catch (cause) {
      if (active.current) { setActionError(message(cause)); await load(); }
    } finally { locked.current = false; if (active.current) setBusy(false); }
  };
  if (view && !view.enabled) return null;
  return <section className="project-trust-summary" aria-label="Project trust">
    {loading && <p role="status" className="muted">Checking the files…</p>}
    {error && <p role="status" className="error-text">The files could not be checked. {error}</p>}
    {actionError && <p role="status" className="error-text">{actionError}</p>}
    {current && <><strong>{labels[current.current.decision]}</strong>{current.current.decision !== 'trusted' && <p className="muted">Review the files before you approve.</p>}
      <div className="decision-actions"><button type="button" className="secondary" disabled={busy} onClick={() => { setActionError(''); setHostSelected(false); setOpen(true); }}>Check files</button>
        {current.current.decision === 'trusted' && <button type="button" className="quiet" disabled={busy} onClick={() => void act('revoke')}>Take trust back</button>}</div></>}
    <button type="button" className="quiet" disabled={loading || busy} onClick={() => void load()}>Check again</button>
    {current && <Modal open={open} title="Trust these files?" onClose={() => { if (!busy) setOpen(false); }} className="dialog project-trust-dialog">
      <div className="project-trust-content">
        <section><h3>Now</h3><p>{labels[current.current.decision]}.</p><p>This test cannot run closed off from your computer, because no such protection is set up.</p></section>
        <section><h3>Project folder</h3><code>{current.root.canonicalPath}</code><details><summary>Folder on disk</summary><code>Device {current.root.identity.dev}; file {current.root.identity.ino}</code></details></section>
        <section><h3>Program and files that will run</h3><dl><div><dt>Program</dt><dd><code>{current.execution.executable.path}</code><code>SHA-256 {current.execution.executable.sha256}</code></dd></div>
          {current.approvedDigests.map(file => <div key={file.path}><dt>{file.path} ({file.kind})</dt><dd><code>SHA-256 {file.sha256}</code></dd></div>)}</dl></section>
        <section><h3>What the project asks for</h3><dl className="project-trust-scope"><dt>Read</dt><dd>{current.requestedScope.read ? 'Yes' : 'No'}</dd><dt>Write</dt><dd>{current.requestedScope.write ? 'Yes' : 'No'}</dd><dt>Network</dt><dd>{current.requestedScope.network === 'none' ? 'Your trust does not include it' : 'Only listed addresses'}</dd></dl><p>Your trust covers exactly these files as they are now. It does not hold the test back, and it does not allow later changes to files.</p></section>
        <section><h3>How it really runs: without limits</h3><p>The test runs as you. It can reach all your files and the internet, and it can start other programs.</p><dl><dt>Runs in</dt><dd><code>{current.execution.cwd}</code></dd><dt>Exact command options</dt><dd><code>{JSON.stringify(current.execution.argv)}</code></dd></dl>
          <label className="check-field"><input type="checkbox" checked={hostSelected} disabled={busy || expired} onChange={event => setHostSelected(event.target.checked)}/>Run this test without limits on my computer</label></section>
        {expired && <p role="status" className="error-text">This check is too old. Check again before you decide.</p>}
        {actionError && <p role="status" className="error-text">{actionError}</p>}
        <footer className="dialog-actions"><button type="button" className="quiet" disabled={busy} onClick={() => void load()}>Check again</button><button type="button" className="quiet" disabled={busy || expired} onClick={() => void act('declined')}>Decline</button><button type="button" className="primary" disabled={busy || expired || !hostSelected} onClick={() => void act('trusted')}>{busy ? 'Checking…' : 'Trust these files'}</button></footer>
      </div>
    </Modal>}
  </section>;
}

/** Recorded status can revoke a queued or running operation's trust, but never
 * enables approval or issues a new review token. Native launch rechecks bytes. */
export function OperationProjectTrustStatus({ operation, owner, ownerKey }: { operation: Operation; owner?: Thread; ownerKey: string }) {
  const target = useMemo(() => ({ threadId: operation.threadId, operationId: operation.id, operationRevision: operation.revision }),
    [operation.threadId, operation.id, operation.revision]);
  const capturedOwner = useMemo(() => owner, [ownerKey]);
  const [view, setView] = useState<TrustStatus>(), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [actionError, setActionError] = useState('');
  const active = useRef(true), generation = useRef(0), locked = useRef(false);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; generation.current++; }; }, []);
  const load = useCallback(async () => {
    const request = ++generation.current; setLoading(true); setError(''); setView(undefined);
    try {
      const next = await getOperationProjectTrustStatus(target, capturedOwner);
      if (active.current && request === generation.current) setView(next);
    } catch (cause) { if (active.current && request === generation.current) setError(message(cause)); }
    finally { if (active.current && request === generation.current) setLoading(false); }
  }, [target, capturedOwner]);
  useEffect(() => { void load(); }, [load]);
  const current = view?.enabled ? view : undefined;
  const revoke = async () => {
    if (!current || locked.current) return;
    locked.current = true; setBusy(true); setActionError('');
    try {
      await revokeOperationProjectTrust({ ...target, trustId: current.current.trustId, expectedTrustRevision: current.current.revision });
      if (active.current) await load();
    } catch (cause) { if (active.current) { setActionError(message(cause)); await load(); } }
    finally { locked.current = false; if (active.current) setBusy(false); }
  };
  if (view && !view.enabled) return null;
  return <section className="project-trust-summary" aria-label="Recorded project trust">
    {loading && <p role="status" className="muted">Reading your decision…</p>}
    {error && <p role="status" className="error-text">Your decision could not be read. {error}</p>}
    {actionError && <p role="status" className="error-text">{actionError}</p>}
    {current && <><strong>{current.current.decision === 'trusted' ? 'You trusted these files' : labels[current.current.decision]}</strong>
      <p className="muted">Gen V1 checks the files again before the test starts.</p>
      <p className="muted">{operation.status === 'running' ? 'If you take your trust back, the test cannot start again. Use Stop to end the one that runs.' : 'If you take your trust back, this waiting test does not start.'}</p>
      {current.current.decision === 'trusted' && <button type="button" className="quiet" disabled={busy} onClick={() => void revoke()}>Take trust back</button>}</>}
    <button type="button" className="quiet" disabled={loading || busy} onClick={() => void load()}>Check again</button>
  </section>;
}
