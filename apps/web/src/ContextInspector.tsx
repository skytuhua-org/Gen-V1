import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { CompactionOutcomeV1, Thread } from '../../../packages/contracts';
import { Popover, markPopoverFocusRestored } from '../../../packages/ui-shell/Popover';
import { command } from './api';
import { contextNumber, contextSegments, contextTokenCount, type ContextUsage } from './ContextMeter';
import { unavailableCompaction } from './runtime-presentation';
import { usagePercent } from './usage-presentation';
import { ErrorState, Spinner } from '../../../packages/ui-shell/Feedback';
import { toast } from '../../../packages/ui-shell/Toast';
import { errorMessage } from '../../../packages/ui-shell/format-utils';
import './context-inspector.css';

/** Only a host-accepted compaction event for this exact run/session may produce this receipt. */
interface AcceptedCompactionReceipt {
  id: string; threadId: string; sessionPath: string; runId: string; epoch: number;
  beforeTokens?: number; afterTokens?: number; contextWindow?: number;
}
export interface ContextCompactionReport {
  threadId: string; sessionPath: string; runId: string; epoch: number;
  status: 'pending' | 'accepted' | 'failed' | 'cancelled';
  receipt?: AcceptedCompactionReceipt; error?: string;
}
export function ownedCompaction(thread: Thread | undefined, report: ContextCompactionReport | undefined) {
  return thread?.sessionPath && report && report.threadId === thread.id && report.sessionPath === thread.sessionPath &&
    Boolean(report.runId) && report.epoch === thread.epoch && (!thread.runId || report.runId === thread.runId) &&
    (!(report.status === 'pending' || report.status === 'accepted') || !['stopped', 'interrupted', 'failed'].includes(thread.status)) ? report : undefined;
}
export function acceptedCompaction(thread: Thread | undefined, report: ContextCompactionReport | undefined, usage?: ContextUsage) {
  const owned = ownedCompaction(thread, report), receipt = owned?.status === 'accepted' ? owned.receipt : undefined;
  if (!receipt?.id || receipt.threadId !== owned!.threadId || receipt.sessionPath !== owned!.sessionPath || receipt.runId !== owned!.runId || receipt.epoch !== owned!.epoch) return;
  const measured = contextSegments(usage);
  const freed = measured && contextTokenCount(receipt.beforeTokens) && contextTokenCount(receipt.afterTokens) &&
    contextTokenCount(receipt.contextWindow) && receipt.beforeTokens <= receipt.contextWindow && receipt.afterTokens <= receipt.beforeTokens &&
    receipt.contextWindow === measured.total && receipt.afterTokens === measured.used ? receipt.beforeTokens - receipt.afterTokens : undefined;
  return { receipt, freed };
}

export function ownedCompactionOutcome(thread: Thread | undefined, outcome: CompactionOutcomeV1 | undefined): CompactionOutcomeV1 | undefined {
  if (!thread?.sessionPath || !outcome || outcome.version !== 1 || outcome.threadId !== thread.id || !outcome.runId) return;
  if (!['completed', 'cancelled', 'failed'].includes(outcome.status) || typeof outcome.reason !== 'string' || !outcome.reason || typeof outcome.completedAt !== 'string' || !outcome.completedAt) return;
  if (![outcome.beforeContextTokens, outcome.afterContextTokens].every(value => value === null || contextTokenCount(value))) return;
  return outcome;
}
export function compactionOutcomeText(outcome: CompactionOutcomeV1): string {
  if (outcome.status === 'cancelled') return 'Context compaction cancelled';
  if (outcome.status === 'failed') return outcome.message ?? 'Context compaction failed';
  const before = outcome.beforeContextTokens, after = outcome.afterContextTokens;
  return contextTokenCount(before) && contextTokenCount(after) && after < before ? `Context compacted — freed ${contextNumber(before - after)} tokens` : 'Context compacted';
}

/** A synchronous command rejection owns the error surface; stale outcome copy must not contradict it. */
export function visibleCompactionOutcomeText(error: string, outcome: CompactionOutcomeV1 | undefined): string | undefined {
  return error ? undefined : outcome ? compactionOutcomeText(outcome) : undefined;
}

export function compactionErrorAfterOutcome(error: string, outcomeKey: string | undefined, previousOutcomeKey: string | undefined): string {
  return outcomeKey && outcomeKey !== previousOutcomeKey ? '' : error;
}

export function compactionRejectionIsSynchronous(startOutcomeKey: string | undefined, latestOutcomeKey: string | undefined): boolean {
  return startOutcomeKey === latestOutcomeKey;
}

const knownPercent = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;

export interface ContextInspectorProps {
  usage: ContextUsage | undefined; thread: Thread | undefined;
  /** Caller-owned proof that this thread has transcript context in the current snapshot. */
  hasTranscript?: boolean;
  open?: boolean;
  close: () => void; refresh: () => Promise<void>; onError?: (message: string) => void;
  anchor?: RefObject<HTMLElement | null>; compaction?: ContextCompactionReport; compactionOutcome?: CompactionOutcomeV1;
}
export function ContextInspector(props: ContextInspectorProps) {
  const fallback = useRef<HTMLElement | null>(null);
  const owner = JSON.stringify([props.thread?.id, props.thread?.sessionPath, props.thread?.projectId ?? null, props.thread?.workspaceId ?? null, props.thread?.modelId, props.thread?.accountId ?? null]);
  if (props.open === false) return null;
  return <><span hidden ref={node => { fallback.current = node?.parentElement?.querySelector('button') ?? null; }} />
    <ContextSession key={owner} {...props} anchor={props.anchor ?? fallback} />
  </>;
}
function ContextSession({ usage, thread, hasTranscript, close, refresh, onError, anchor, compaction, compactionOutcome }: ContextInspectorProps & { anchor: RefObject<HTMLElement | null> }) {
  const [error, setError] = useState(''), [submitting, setSubmitting] = useState(false), [requested, setRequested] = useState(false);
  const [animateReceipt, setAnimateReceipt] = useState(false), [animateOutcome, setAnimateOutcome] = useState(false);
  const panel = useRef<HTMLDivElement>(null), action = useRef<HTMLButtonElement>(null), restoreActionFocus = useRef(false), focusInside = useRef(false), intentionalClose = useRef(false);
  const active = useRef(true), locked = useRef(false), panelId = useId();
  useLayoutEffect(() => {
    const trigger = anchor.current;
    if (!trigger) return;
    trigger.setAttribute('aria-controls', panelId);
    return () => {
      if (trigger.isConnected) trigger.removeAttribute('aria-controls');
      const document = panel.current?.ownerDocument ?? trigger.ownerDocument;
      const restoreFocus = (focusInside.current || Boolean(panel.current && panel.current.contains(document.activeElement))) && trigger.isConnected;
      if (restoreFocus) {
        trigger.focus({ preventScroll: true });
        if (!intentionalClose.current) markPopoverFocusRestored(trigger);
      }
      focusInside.current = false;
    };
  }, [anchor, panelId]);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const measured = contextSegments(usage), unavailable = unavailableCompaction(thread);
  const contextData = Boolean(measured || hasTranscript);
  const reported = ownedCompaction(thread, compaction), accepted = acceptedCompaction(thread, compaction, usage);
  const outcome = ownedCompactionOutcome(thread, compactionOutcome);
  const outcomeKey = outcome ? `${outcome.threadId}:${outcome.runId}:${outcome.completedAt}` : undefined;
  const lastOutcome = useRef(outcomeKey);
  const previousOutcomeKey = useRef(outcomeKey);
  const latestOutcomeKey = useRef(outcomeKey);
  useEffect(() => {
    setError(current => compactionErrorAfterOutcome(current, outcomeKey, previousOutcomeKey.current));
    previousOutcomeKey.current = outcomeKey;
    latestOutcomeKey.current = outcomeKey;
  }, [outcomeKey]);
  useEffect(() => {
    if (!outcomeKey || outcome?.status !== 'completed') { setAnimateOutcome(false); return; }
    if (lastOutcome.current === outcomeKey) return;
    lastOutcome.current = outcomeKey; setAnimateOutcome(true);
    const timer = setTimeout(() => setAnimateOutcome(false), 600); return () => clearTimeout(timer);
  }, [outcomeKey, outcome?.status]);
  const playingOutcome = Boolean(outcome?.status === 'completed' && animateOutcome);
  const lastReceipt = useRef(accepted?.receipt.id);
  const playingReceipt = Boolean(!outcome && accepted && (animateReceipt || lastReceipt.current !== accepted.receipt.id));
  useEffect(() => {
    if (!accepted) { setAnimateReceipt(false); return; }
    if (lastReceipt.current === accepted.receipt.id) return;
    lastReceipt.current = accepted.receipt.id; setAnimateReceipt(true);
    toast('Context compacted', { tone: 'success', durationMs: 5000 });
    const timer = setTimeout(() => setAnimateReceipt(false), 600); return () => clearTimeout(timer);
  }, [accepted?.receipt.id]);
  const compacting = submitting || reported?.status === 'pending' || usage?.activity === 'compacting';
  useLayoutEffect(() => {
    const button = action.current;
    if (!restoreActionFocus.current || compacting || !button?.isConnected || button.disabled) return;
    const focused = panel.current?.ownerDocument.activeElement;
    if (focused !== panel.current && focused !== panel.current?.ownerDocument.body) return;
    button.focus();
    restoreActionFocus.current = false;
  }, [compacting, thread?.runId]);
  useLayoutEffect(() => {
    const document = panel.current?.ownerDocument;
    if (document && action.current?.disabled && document.activeElement === document.body) panel.current?.focus();
  }, [compacting, thread?.runId]);
  useEffect(() => {
    const document = panel.current?.ownerDocument;
    if (document && action.current?.disabled && document.activeElement === document.body) panel.current?.focus();
  }, [compacting, thread?.runId]);
  const compact = async () => {
    if (!thread?.sessionPath || thread.runId || locked.current || compacting || unavailable || !contextData) return;
    restoreActionFocus.current = action.current?.ownerDocument.activeElement === action.current;
    locked.current = true; setSubmitting(true); setError(''); setRequested(false);
    const startOutcomeKey = outcomeKey;
    try {
      await command('run.compact', {}, thread.id);
      if (!active.current) return;
      await refresh(); setRequested(true);
    } catch (cause) {
      if (!active.current) return;
      if (!compactionRejectionIsSynchronous(startOutcomeKey, latestOutcomeKey.current)) { setError(''); return; }
      const message = errorMessage(cause, 'Context could not be compacted. Try again.');
      setError(message); toast("Couldn't compact. Try again", { tone: 'error' }); onError?.(message);
    } finally { if (active.current) { locked.current = false; setSubmitting(false); } }
  };
  const visibleOutcomeText = visibleCompactionOutcomeText(error, outcome);
  const activity = compacting ? 'Compacting' : visibleOutcomeText ?? (reported?.status === 'failed' ? 'Compaction failed' : reported?.status === 'cancelled' ? 'Compaction stopped' :
    accepted ? accepted.freed === undefined ? 'Context compacted' : `Freed ${contextNumber(accepted.freed)} tokens` :
    requested ? 'Result not reported' : '');
  const failure = error || (reported?.status === 'failed' ? reported.error || 'Context could not be compacted. Try again.' : '');
  const hasSession = knownPercent(usage?.sessionPercent);
  const hasWeekly = knownPercent(usage?.weeklyPercent), cached = usage?.cacheReadTokens ?? 0;
  const closeInspector = () => { intentionalClose.current = true; close(); };
  return <Popover anchor={anchor} contentRef={panel} initialFocus={panel} focusMode="nonmodal" open width={248} height={240} contentSized preferredSide="above" align="end"
    role="dialog" aria-label="Context usage" id={panelId} tabIndex={-1} className="context-inspector" onDismiss={closeInspector}
    onFocusCapture={() => { focusInside.current = true; }}
    onBlurCapture={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) focusInside.current = false;
      const document = event.currentTarget.ownerDocument;
      document.defaultView?.requestAnimationFrame(() => {
        const node = panel.current;
        if (node?.isConnected && document.activeElement === document.body) node.focus({ preventScroll: true });
      });
    }}>
    <header>
      <strong>{measured ? `${Math.round(measured.ratio)}%` : 'Not reported'}</strong>
      {measured && <span className="context-inspector-total">{contextNumber(measured.used)} of {contextNumber(measured.total)} tokens</span>}
    </header>
    {(hasSession || hasWeekly || cached > 0) && <dl className="context-limits">
      {cached > 0 && <div title="Text the provider already knew from the last request. It is faster and costs less."><dt>Read from cache</dt><dd>{contextNumber(cached)} tokens</dd></div>}
      {hasSession && <><div><dt>Session limit</dt><dd>{usagePercent(usage!.sessionPercent)}</dd></div></>}
      {hasWeekly && <><div><dt>Weekly limit</dt><dd>{usagePercent(usage!.weeklyPercent)}</dd></div></>}
    </dl>}
    {failure && <ErrorState className="context-inspector-error" message={failure} />}
    <footer>
      {activity ? <span role="status" aria-live="polite" className={playingOutcome || playingReceipt ? `context-receipt-pulse${playingOutcome ? ' context-compaction-outcome-pulse' : ''}` : undefined}>{activity}</span> : <span />}
      <button ref={action} type="button" disabled={!thread?.sessionPath || Boolean(thread.runId) || compacting || Boolean(unavailable) || !contextData}
        title={unavailable?.reason ?? (!thread?.sessionPath ? 'Start a session before compacting context.' : !contextData ? 'Nothing to compact' : undefined)}
        aria-description={unavailable?.reason}
        aria-disabled={!thread?.sessionPath || Boolean(thread.runId) || Boolean(unavailable) || !contextData || undefined}
        aria-busy={compacting || undefined}
        onClick={() => void compact()}>{compacting && <Spinner size={12} />}{compacting ? 'Compacting…' : failure ? 'Retry compaction' : 'Compact now'}</button>
    </footer>
  </Popover>;
}
