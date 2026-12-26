import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal } from '../../../packages/ui-shell/Modal';
import { ApiError } from './api';
import { Markdown } from './Markdown';
import {
  getCaptureMessages,
  getSessionBranchOverview,
  type CapturePage, type SessionBranchOverview,
} from './session-branch-api';
import type { Thread } from '../../../packages/contracts/index';
import './session-branch.css';

const messageOf = (error: unknown) => error instanceof ApiError ? error.message : error instanceof Error ? error.message : String(error);

export function useSessionBranchOverview(threadId: string | undefined, tick = 0) {
  const [overview, setOverview] = useState<SessionBranchOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const reload = useCallback(() => {
    const version = ++generation.current;
    if (!threadId) { setOverview(null); return; }
    getSessionBranchOverview(threadId).then(value => { if (generation.current === version) { setOverview(value); setError(null); } })
      .catch(cause => { if (generation.current === version) { setOverview(null); setError(messageOf(cause)); } });
  }, [threadId]);
  useEffect(() => { reload(); }, [reload, tick]);
  return { overview, error, reload };
}

const ROLE_LABEL: Record<string, string> = { user: 'You', assistant: 'Assistant', system: 'Historical system text', tool: 'Historical tool output', activity: 'Activity' };

function HistoricalMessage({ role, text, note }: { role: string; text: string; note?: string }) {
  return <article className="session-branch-message">
    <span className="scoped-conversation-role">{ROLE_LABEL[role] ?? 'Historical'}</span>
    <div className="scoped-conversation-text"><Markdown text={text} /></div>
    {note && <p className="muted">{note}</p>}
  </article>;
}

/** Read-only frozen capture view. No replay, restore or approval actions. */
export function CaptureViewer({ captureId, onClose }: { captureId: string; onClose: () => void }) {
  const [page, setPage] = useState<CapturePage | null>(null), [error, setError] = useState<string | null>(null), [older, setOlder] = useState<readonly CapturePage['messages'][number][]>([]);
  useEffect(() => { getCaptureMessages(captureId).then(setPage).catch(cause => setError(messageOf(cause))); }, [captureId]);
  const loadOlder = () => { if (page?.nextCursor) void getCaptureMessages(captureId, page.nextCursor).then(next => { setOlder(value => [...next.messages, ...value]); setPage({ ...next, messages: page.messages, nextCursor: next.nextCursor }); }).catch(cause => setError(messageOf(cause))); };
  const newestExceedsBudget = !!page && !older.length && !page.messages.length && page.truncated > 0;
  return <Modal open title="Inspect point: fixed history cut" onClose={onClose} className="dialog session-branch-dialog">
    {error && <p role="alert" className="error-text">{error}</p>}
    {page && <>
      <p className="muted">Captured from <strong>{page.sourceThreadId.slice(0, 8)}</strong> at event {page.sourceCut.sequence} · {page.sourceCut.messageCount} message(s){page.coverage === 'TRUNCATED' ? newestExceedsBudget ? ` · ${page.truncated} message(s) not captured` : ` · ${page.truncated} earlier message(s) not captured` : ''}.</p>
      <p className="muted">This is a frozen view. New activity never changes it, and historical tool effects cannot be replayed. It is a host transcript copy, not a native engine checkpoint. File restore is a separate approved action.</p>
      {page.incompleteSource.includes('TRUNCATED_HISTORY') && <p className="notice" role="status">{newestExceedsBudget ? 'Incomplete coverage: the newest message exceeded the Inspect content budget.' : 'Incomplete coverage: the oldest messages were outside the capture bound.'}</p>}
      {page.incompleteSource.includes('ATTACHMENTS_NOT_CAPTURED') && <p className="muted">Archived or missing attachment content is not part of this view.</p>}
      <div className="session-branch-transcript">
        {page.nextCursor && <button type="button" className="ui-action-trigger" onClick={loadOlder}>Load earlier captured messages</button>}
        {[...older, ...page.messages].map(message => <HistoricalMessage key={message.id} role={message.role} text={message.content} />)}
        {!older.length && !page.messages.length && <p>No messages were captured.</p>}
      </div>
    </>}
    <footer className="dialog-actions"><button className="primary" onClick={onClose}>Done</button></footer>
  </Modal>;
}

/** U02 branch header: names the parent conversation and the captured cut. */
export function SessionBranchLineage({ thread, onOpenThread, overview }: { thread: Thread; onOpenThread?: (threadId: string) => void; overview: SessionBranchOverview | null }) {
  const branch = overview?.branch;
  if (!branch || branch.childThreadId !== thread.id) return null;
  return <div className="session-branch-lineage muted">
    <p>
      New task branched from <button type="button" className="quiet" onClick={() => onOpenThread?.(branch.parentThreadId)}>{branch.parentThreadId.slice(0, 8)}</button>
      {' '}at cut event {branch.sourceCut.sequence} ({branch.sourceCut.messageCount} message(s)). Tool effects in that history are historical and cannot be replayed.
    </p>
    {branch.quote.excerpts.length > 0 && <details className="session-branch-quoted-context">
      <summary>Quoted context for the first task input ({branch.quote.excerpts.length} message(s))</summary>
      <div className="session-branch-transcript session-branch-lineage-quotes">
        {branch.quote.excerpts.map(quote => <HistoricalMessage key={quote.id} role={quote.role} text={quote.excerpt} />)}
      </div>
    </details>}
  </div>;
}
