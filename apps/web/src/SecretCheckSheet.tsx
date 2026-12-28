import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Bot, Copy, ExternalLink, FileCode2, Info, OctagonAlert, RefreshCw, ShieldAlert, ShieldCheck, TriangleAlert } from 'lucide-react';
import { Modal } from '../../../packages/ui-shell/Modal.tsx';
import { toast } from '../../../packages/ui-shell/Toast.tsx';
import { approveSecretScan, preflightSecretScan, type SecretScanFinding, type SecretScanResult } from './secret-scan-api.ts';
import { getJson } from './api.ts';
import './secret-check.css';

type SecretCheckAction = 'commit' | 'push' | 'publish';

export interface SecretCheckScan {
  scanId: string | null;
  result: SecretScanResult;
}

export interface SecretCheckVersion { revision: string; head: string }

export interface SecretCheckSheetProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  threadId: string;
  scope: 'commit' | 'push';
  action: SecretCheckAction;
  initialScan: SecretCheckScan;
  /** Retries the refused action. With no argument it is a plain retry after a
   * clean re-check; with a secretApprovalId it is the approval-bound retry.
   * `checked` names the version the last re-check read, when there was one: the
   * retry has to act on that version, and the host checks it once more.
   * Resolves when the action completes (the sheet closes) and rejects with the
   * renewed refusal error whose details carry the fresh scan. */
  onRetry: (secretApprovalId?: string, checked?: SecretCheckVersion) => Promise<void>;
  /** Inserts the R13 removal request into the thread composer (never sends). */
  onAskAgent?: ((text: string) => void) | undefined;
  /** The chat that request goes to, when it is not the chat on screen. */
  chatTitle?: string | undefined;
  /** Opens the changes surface. Receives the activating finding's location so
   * callers that support location precision can reveal the offending file/line;
   * callers with a location-blind surface may ignore the argument. */
  onShowChanges?: ((location?: { path: string; line: number }) => void) | undefined;
  /** Binding for re-check preflights: revision fence for commit scans, head for push scans. */
  preflightInput: { revision?: string; head?: string };
}

const ACTION_LABEL: Record<SecretCheckAction, string> = { commit: 'Commit', push: 'Push', publish: 'Publish' };

function middleTruncate(value: string, max = 64): string {
  if (value.length <= max) return value;
  const head = Math.ceil((max - 1) / 2), tail = Math.floor((max - 1) / 2);
  return value.slice(0, head) + '\u2026' + value.slice(value.length - tail);
}

function summaryLine(result: SecretScanResult): string {
  const files = new Set(result.findings.map((finding) => finding.path));
  const findings = result.findings.length, skippedCount = result.skipped.length;
  const base = `${findings === 1 ? '1 finding' : `${findings} findings`} in ${files.size === 1 ? '1 file' : `${files.size} files`}`;
  return skippedCount > 0 ? `${base} \u00b7 ${skippedCount === 1 ? '1 file not checked (binary)' : `${skippedCount} files not checked (binary)`}` : base;
}

function agentRemovalText(findings: SecretScanFinding[]): string {
  const lines = findings.map((finding) => `- ${finding.path}:${finding.line} (${finding.ruleLabel})`);
  return 'Remove these possible secrets from the working copy, load them from environment variables or a git-ignored file instead, and tell me which keys need rotating:\n' + lines.join('\n');
}

export function SecretCheckSheet({ open, onClose, projectId, threadId, scope, action, initialScan, onRetry, onAskAgent, chatTitle, onShowChanges, preflightInput }: SecretCheckSheetProps) {
  const [scan, setScan] = useState(initialScan);
  const [phase, setPhase] = useState<'blocked' | 'rechecking' | 'clean' | 'approving' | 'retrying'>('blocked');
  const [acknowledged, setAcknowledged] = useState(false);
  const [statusError, setStatusError] = useState('');
  const checked = useRef<SecretCheckVersion | undefined>(undefined);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) { setScan(initialScan); setPhase('blocked'); setAcknowledged(false); setStatusError(''); checked.current = undefined; }
  }, [open, initialScan]);

  const findings = scan.result.findings;
  // The host asks for the same confirmation when the list was cut short.
  const hasHigh = findings.some((finding) => finding.confidence === 'high') || (scan.result.incomplete !== false && scan.result.incomplete.reasons.includes('finding-cap'));
  const incompleteOnly = findings.length === 0 && scan.result.incomplete !== false;
  const grouped = useMemo(() => {
    const groups = new Map<string, SecretScanFinding[]>();
    for (const finding of findings) {
      const list = groups.get(finding.path) ?? [];
      list.push(finding);
      groups.set(finding.path, list);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [findings]);

  const label = ACTION_LABEL[action];
  const nothingFound = findings.length === 0 && !incompleteOnly;
  const title = nothingFound
    ? scope === 'commit' ? 'This commit was checked' : 'The commits you’re pushing were checked'
    : incompleteOnly
    ? "Couldn't fully check this commit"
    : scope === 'commit' ? 'Possible secrets in this commit' : "Possible secrets in commits you’re pushing";

  const absorbRefusal = (error: unknown) => {
    const details = (error as { details?: { scanId?: string | null; result?: SecretScanResult } })?.details;
    if (details?.result) {
      setScan({ scanId: details.scanId ?? null, result: details.result });
      setPhase('blocked');
      setAcknowledged(false);
    } else {
      setStatusError((error as Error)?.message ?? 'The action could not be completed.');
      setPhase('blocked');
    }
  };

  const recheck = async () => {
    setPhase('rechecking');
    setStatusError('');
    try {
      // Rebind the concurrency fence to current content before scanning:
      // preflightInput carries the render-time revision/head, which the edits
      // a re-check is meant to cover have already advanced past. Fetching the
      // fresh status keeps the race fence intact (the server still rejects a
      // scan racing concurrent modification) while no longer dead-ending on
      // the stale originally-scanned revision.
      const status = await getJson<{ revision?: unknown; head?: unknown }>(
        `/api/projects/${encodeURIComponent(projectId)}/git?` + new URLSearchParams({ threadId }));
      const fence: { revision?: string; head?: string } = {};
      if (preflightInput.revision !== undefined) fence.revision = typeof status.revision === 'string' ? status.revision : preflightInput.revision;
      if (preflightInput.head !== undefined) fence.head = typeof status.head === 'string' ? status.head : preflightInput.head;
      const fresh = await preflightSecretScan(projectId, { threadId, scope, ...fence });
      const clean = fresh.result.findings.length === 0 && fresh.result.incomplete === false;
      if (typeof status.revision === 'string' && typeof status.head === 'string') checked.current = { revision: status.revision, head: status.head };
      setScan({ scanId: fresh.scanId, result: fresh.result });
      setAcknowledged(false);
      setPhase(clean ? 'clean' : 'blocked');
    } catch (error) {
      setStatusError((error as Error)?.message ?? 'The check could not be completed. Try again.');
      setPhase('blocked');
    }
  };

  const proceed = async () => {
    setStatusError('');
    if (phase === 'clean') {
      setPhase('retrying');
      try { await onRetry(undefined, checked.current); onClose(); } catch (error) { absorbRefusal(error); }
      return;
    }
    // Blocked: approve the exact scan first, then retry with the approval id.
    if (!scan.scanId) { setStatusError('The scan is no longer available. Run the check again.'); return; }
    setPhase('approving');
    try {
      const approval = await approveSecretScan(projectId, {
        threadId,
        scanId: scan.scanId,
        fingerprints: findings.map((finding) => finding.fingerprint),
        acknowledgedHigh: hasHigh ? acknowledged : false,
      });
      setPhase('retrying');
      try { await onRetry(approval.approvalId, checked.current); onClose(); } catch (error) { absorbRefusal(error); }
    } catch (error) {
      setStatusError((error as Error)?.message ?? 'The approval could not be saved. Run the check again.');
      setPhase('blocked');
    }
  };

  const askAgent = () => {
    if (!onAskAgent) return;
    onAskAgent(agentRemovalText(findings));
    toast(chatTitle ? `Added a request to the message box of “${chatTitle}”` : 'Added a request to the composer', { tone: 'info', dedupeKey: 'secret-check-ask-agent' });
  };

  const copyLocation = async (finding: SecretScanFinding) => {
    const text = `${finding.path}:${finding.line}`;
    try { await navigator.clipboard.writeText(text); toast('Copied location', { tone: 'info', dedupeKey: 'secret-check-copy' }); }
    catch { setStatusError('The location could not be copied.'); }
  };

  const busy = phase === 'rechecking' || phase === 'approving' || phase === 'retrying';
  const primaryBlocked = phase !== 'clean';
  const primaryDisabled = busy || (primaryBlocked && hasHigh && !acknowledged) || (primaryBlocked && !scan.scanId);
  const primaryLabel = primaryBlocked ? `${label} anyway` : label;

  const scanChanged = scan.scanId !== initialScan.scanId || scan.result !== initialScan.result;
  const statusLine = phase === 'rechecking'
    ? { tone: 'pending' as const, text: 'Checking for secrets\u2026' }
    : phase === 'clean'
      ? { tone: 'success' as const, text: 'No secrets found' }
      : scanChanged && findings.length > 0
        ? { tone: 'plain' as const, text: findings.length === 1 ? 'Still 1 finding' : `Still ${findings.length} findings` }
        : null;

  return <Modal open={open} title={title} onClose={onClose} className="secret-check-sheet" initialFocusRef={cancelRef}>
    <div className="secret-check-body">
      <div className="secret-check-headline">
        {phase === 'clean'
          ? <ShieldCheck size={18} className="secret-check-lead-icon success" aria-hidden />
          : <ShieldAlert size={18} className={`secret-check-lead-icon ${hasHigh ? 'danger' : 'warning'}`} aria-hidden />}
        <div>
          <div className="secret-check-summary">{!nothingFound ? summaryLine(scan.result) : phase === 'blocked' ? 'Check again before you go on.' : `You can ${label.toLowerCase()} now.`}</div>
          {scope === 'push' && <div className="secret-check-guidance"><Info size={14} aria-hidden /> These commits aren’t pushed yet. Remove the secret from the commit history before pushing, and rotate any real key.</div>}
        </div>
      </div>
      {incompleteOnly && scan.result.incomplete !== false && (
        <div className="secret-check-guidance"><Info size={14} aria-hidden /> The check could not scan everything: {(scan.result.incomplete as { reasons: string[] }).reasons.join(', ')}. You can approve the partial check the same way.</div>
      )}
      <div className="secret-check-list" role="list">
        {grouped.map(([path, rows]) => (
          <div className="secret-check-group" key={path}>
            <div className="secret-check-group-head">
              <FileCode2 size={14} aria-hidden />
              <span className="secret-check-path" title={path} aria-label={path}>{middleTruncate(path)}</span>
              <span className="secret-check-count">{rows.length}</span>
            </div>
            {rows.map((finding) => {
              const high = finding.confidence === 'high';
              const name = `${high ? 'Likely secret' : 'Possible secret'}: ${finding.ruleLabel} in ${finding.path} line ${finding.line}`;
              const location = { path: finding.path, line: finding.line };
              const activationProps = onShowChanges ? {
                tabIndex: 0,
                'data-activatable': 'true' as const,
                onClick: (event: ReactMouseEvent) => {
                  // Nested action buttons keep their own behavior; only row
                  // activation surface clicks jump to the location.
                  if ((event.target as HTMLElement).closest('button')) return;
                  onShowChanges(location);
                },
                onKeyDown: (event: ReactKeyboardEvent) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onShowChanges(location);
                  }
                },
              } : {};
              return (
                <div className="secret-check-row" role="listitem" key={finding.id} aria-label={name} {...activationProps}>
                  <span className={`secret-check-badge ${high ? 'high' : 'medium'}`}>
                    {high ? <OctagonAlert size={12} aria-hidden /> : <TriangleAlert size={12} aria-hidden />}
                    {high ? 'Likely secret' : 'Possible secret'}
                  </span>
                  <span className="secret-check-rule">{finding.ruleLabel}</span>
                  <span className="secret-check-line">line {finding.line}</span>
                  {finding.commit && <span className="secret-check-commit">in commit {finding.commit.sha.slice(0, 7)}</span>}
                  <span className="secret-check-preview">{finding.preview}</span>
                  <span className="secret-check-actions">
                    {onShowChanges && <button type="button" className="secret-check-icon-button" title="Open location" aria-label={`Open location ${finding.path} line ${finding.line}`} onClick={() => onShowChanges(location)}><ExternalLink size={14} aria-hidden /></button>}
                    <button type="button" className="secret-check-icon-button" title="Copy location" aria-label={`Copy location ${finding.path} line ${finding.line}`} onClick={() => void copyLocation(finding)}><Copy size={14} aria-hidden /></button>
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
    <div className="secret-check-footer">
      {primaryBlocked && hasHigh && (
        <label className="secret-check-acknowledge">
          <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} disabled={busy} />{' '}
          I’ve checked these and they’re not real secrets
        </label>
      )}
      <div className="secret-check-status" role="status">
        {statusError !== '' ? <span className="secret-check-status-error">{statusError}</span> : statusLine && (
          <span className={`secret-check-status-line ${statusLine.tone}`}>
            {statusLine.tone === 'success' && <ShieldCheck size={14} aria-hidden />}
            {statusLine.text}
          </span>
        )}
      </div>
      <div className="secret-check-buttons">
        <span className="secret-check-buttons-left">
          <button type="button" className="secondary" onClick={askAgent} disabled={busy || !onAskAgent || findings.length === 0} title={onAskAgent ? chatTitle ? `Ask in “${chatTitle}”` : 'Ask agent to remove' : 'Open the thread to ask its agent'}>
            <Bot size={14} aria-hidden /> Ask agent to remove
          </button>
          <button type="button" className="secondary" onClick={() => void recheck()} disabled={busy}>
            <RefreshCw size={14} aria-hidden className={phase === 'rechecking' ? 'secret-check-spin' : undefined} /> Re-check
          </button>
        </span>
        <span className="secret-check-buttons-right">
          <button type="button" className="secondary" ref={cancelRef} onClick={onClose} disabled={phase === 'approving' || phase === 'retrying'}>Cancel</button>
          <button type="button" className={primaryBlocked ? 'secret-check-primary-blocked' : 'primary'} onClick={() => void proceed()} disabled={primaryDisabled}>
            {primaryLabel}
          </button>
        </span>
      </div>
    </div>
  </Modal>;
}
