import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Bot, ChevronRight, CircleCheck, FileDiff, Folder, FolderGit2, GitBranch, GitMerge, GitPullRequest, GitPullRequestClosed, MessageCircle, PanelTop, Server, SquareArrowOutUpRight } from 'lucide-react';
import type { Thread } from '../../../packages/contracts';
import { displayThreadTitle } from './thread-title';
import { machineName, postJson } from './api';
import { useChatContext, useChatPullRequests, type PullRequest } from './chat-context';
import { isWorking, sidebarStatus } from './sidebar-rows';
import { StatusIcon } from './SidebarThreadRow';
import { toast } from '../../../packages/ui-shell/Toast';
import { messageOf } from './app-panels';
import './chat-status.css';

/** The card and its gap on both sides of the centered conversation. */
const CARD_ROOM = 2 * 296;
const FIRST_AGENTS = 4;

const PULL_REQUEST: Record<PullRequest['state'], { icon: ReactNode; label: string }> = {
  OPEN: { icon: <GitPullRequest size={16} aria-hidden="true" />, label: 'Open' },
  MERGED: { icon: <GitMerge size={16} aria-hidden="true" />, label: 'Merged' },
  CLOSED: { icon: <GitPullRequestClosed size={16} aria-hidden="true" />, label: 'Closed' },
};

function Row({ icon, children, title, onClick }: { icon: ReactNode; children: ReactNode; title?: string; onClick?: () => void }) {
  return onClick
    ? <button type="button" className="chat-status-row" title={title} onClick={onClick}>{icon}{children}</button>
    : <div className="chat-status-row" title={title}>{icon}{children}</div>;
}

function Agents({ label, icon, threads, open }: { label: string; icon: ReactNode; threads: Thread[]; open: (id: string) => void }) {
  const [all, setAll] = useState(false);
  if (!threads.length) return null;
  return <section aria-label={label}>
    <h3>{label}<small>{threads.length}</small></h3>
    {threads.slice(0, all ? undefined : FIRST_AGENTS).map(item => {
      const status = sidebarStatus(item);
      return <Row key={item.id} icon={icon} title={displayThreadTitle(item)} onClick={() => open(item.id)}>
        <span>{displayThreadTitle(item)}</span>
        {status ? <StatusIcon status={status} /> : <span className="thread-item-status"><CircleCheck size={13} aria-hidden="true" /><span className="sr-only">Finished</span></span>}
      </Row>;
    })}
    {!all && threads.length > FIRST_AGENTS && <Row icon={<ChevronRight size={16} aria-hidden="true" />} onClick={() => setAll(true)}><span className="chat-status-quiet">Show {threads.length - FIRST_AGENTS} more</span></Row>}
  </section>;
}

function Card({ thread, related, openThread, openPanel }: { thread: Thread; related: Thread[]; openThread: (id: string) => void; openPanel: (panel: 'diff' | 'pull-request') => void }) {
  // Asked again when a run starts or ends: that is when the branch and the changes move.
  const version = `${thread.runId ?? ''}:${thread.updatedAt}`;
  const context = useChatContext(thread, version), pulls = useChatPullRequests(thread, thread.runId ?? '');
  const machine = context?.machineName ?? machineName, changes = context?.changes;
  const openEditor = () => void postJson(`/api/projects/${encodeURIComponent(thread.projectId!)}/actions`, { id: crypto.randomUUID(), type: 'open-editor', payload: {}, threadId: thread.id })
    .catch(cause => toast(messageOf(cause), { tone: 'error' }));
  return <>
    <section aria-label="Where this chat works">
      {machine && <Row icon={<Server size={16} aria-hidden="true" />} title="This computer"><span>{machine}</span></Row>}
      {!thread.projectId ? <Row icon={<Folder size={16} aria-hidden="true" />}><span className="chat-status-quiet">No project folder</span></Row> : <>
        <Row icon={context?.workingCopy ? <FolderGit2 size={16} aria-hidden="true" /> : <Folder size={16} aria-hidden="true" />} title={context?.workingCopy?.path ?? context?.project.rootPath}>
          <span>{context?.workingCopy ? 'Own copy' : 'Project folder'}</span><small>{thread.projectName}</small>
        </Row>
        {context?.editor.available && <Row icon={<SquareArrowOutUpRight size={16} aria-hidden="true" />} onClick={openEditor}><span>Open in editor</span></Row>}
      </>}
    </section>
    {thread.projectId && context && <section aria-label="Git">
      {!context.capabilities.git && <Row icon={<GitBranch size={16} aria-hidden="true" />}><span className="chat-status-quiet">{context.error ?? 'Not a Git folder'}</span></Row>}
      {context.capabilities.git && <Row icon={<GitBranch size={16} aria-hidden="true" />} title={[context.branch, context.head && `Commit ${context.head.slice(0, 7)}`].filter(Boolean).join('\n')}><span>{context.branch ?? 'No branch'}</span></Row>}
      {pulls?.map(pull => <Row key={pull.number} icon={<span className="chat-status-pull" data-state={pull.state}>{PULL_REQUEST[pull.state].icon}</span>} title={pull.title} onClick={() => openPanel('pull-request')}>
        <span>{pull.title}</span><small>#{pull.number} {PULL_REQUEST[pull.state].label}</small>
      </Row>)}
      {context.capabilities.git && <Row icon={<FileDiff size={16} aria-hidden="true" />} title="Show the changes" onClick={() => openPanel('diff')}>
        <span>Changes</span>
        {changes?.files ? <small className="chat-status-changes"><b>+{changes.added ?? 0}</b> <i>−{changes.removed ?? 0}</i></small> : <small>None</small>}
      </Row>}
    </section>}
    <Agents label="Subagents" icon={<Bot size={16} aria-hidden="true" />} threads={related.filter(item => !item.sideParentId)} open={openThread} />
    <Agents label="Side chats" icon={<MessageCircle size={16} aria-hidden="true" />} threads={related.filter(item => item.sideParentId)} open={openThread} />
  </>;
}

/** What this chat works on: a card beside the conversation when there is room, else a popup. */
export function ChatStatus({ open, setOpen, ...card }: Parameters<typeof Card>[0] & { open: boolean; setOpen: (open: boolean) => void }) {
  const button = useRef<HTMLButtonElement>(null), popup = useRef<HTMLElement>(null);
  const [room, setRoom] = useState(false), [popped, setPopped] = useState(false);
  useLayoutEffect(() => {
    const pane = button.current?.closest<HTMLElement>('.chat-view-surface');
    if (!pane) return;
    const measure = () => {
      const width = Number.parseFloat(getComputedStyle(pane).getPropertyValue('--narrative-width'));
      const full = getComputedStyle(pane).getPropertyValue('--narrative-width').trim().endsWith('%');
      setRoom(!full && pane.clientWidth - CARD_ROOM >= width);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);
  useEffect(() => setPopped(false), [room, card.thread.id]);
  useEffect(() => {
    if (!popped) return;
    const outside = (event: PointerEvent) => { const target = event.target as Node; if (!popup.current?.contains(target) && !button.current?.contains(target)) setPopped(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setPopped(false); button.current?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape, true); };
  }, [popped]);
  const shown = room ? open : popped, working = card.related.some(isWorking);
  return <>
    <button ref={button} type="button" className={`icon-button ${shown ? 'active' : ''}`} aria-label="Chat status" title={shown ? 'Hide chat status' : 'Show chat status: machine, branch, changes, subagents'} aria-expanded={shown}
      data-working={working || undefined} onClick={() => room ? setOpen(!open) : setPopped(!popped)}>
      <PanelTop size={16} aria-hidden="true" />
    </button>
    {shown && <aside ref={popup} className="chat-status" aria-label="Chat status"><Card {...card} openThread={id => { setPopped(false); card.openThread(id); }} openPanel={panel => { setPopped(false); card.openPanel(panel); }} /></aside>}
  </>;
}
