import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { Bot, ChevronRight, CircleCheck, CircleX, FileDiff, Folder, FolderGit2, GitBranch, GitMerge, GitPullRequest, GitPullRequestClosed, MessageCircle, Monitor, PanelTop, SquareArrowOutUpRight } from 'lucide-react';
import type { Snapshot, Thread } from '../../../packages/contracts';
import { displayThreadTitle } from './thread-title';
import { machineName, postJson } from './api';
import { useChatContext, useChatPullRequests, type PullRequest } from './chat-context';
import { nearbySteps, usePlanSteps } from './plan-timeline/current-plan';
import { PlanMeter, planProgress, StepMark, stepDone, STEP_WORDS, stepNeedsWords } from './plan-timeline/PlanMeter';
import { currentStep, restingWords, threadWorking, useRunProgress } from './run-progress';
import { isWorking, runFailed, sidebarStatus } from './sidebar-rows';
import { StatusIcon } from './SidebarThreadRow';
import { formatTurnDuration } from './time-format';
import { toast } from '../../../packages/ui-shell/Toast';
import { messageOf } from './app-panels';
import './chat-status.css';

/** The card and its gap on both sides of the centered conversation. */
const CARD_ROOM = 2 * 296;
const FIRST_AGENTS = 4;
const PLAN_STEPS = 4;

type StatusPanel = 'diff' | 'pull-request' | 'plan';

const PULL_REQUEST: Record<PullRequest['state'], { icon: ReactNode; label: string }> = {
  OPEN: { icon: <GitPullRequest size={13} />, label: 'Open' },
  MERGED: { icon: <GitMerge size={13} />, label: 'Merged' },
  CLOSED: { icon: <GitPullRequestClosed size={13} />, label: 'Closed' },
};
/** Branches the app makes are named by a long id; its first part is enough to tell them apart. */
const shortBranch = (name: string) => name.replace(/([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '$1');

function Row({ icon, pull, failed, children, title, onClick }: { icon: ReactNode; pull?: PullRequest['state']; failed?: boolean; children: ReactNode; title?: string; onClick?: () => void }) {
  const content = <><span className="chat-status-icon" data-pull={pull} data-failed={failed} aria-hidden="true">{icon}</span>{children}</>;
  return onClick
    ? <button type="button" className="chat-status-row" title={title} onClick={onClick}>{content}</button>
    : <div className="chat-status-row" title={title}>{content}</div>;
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
    {!all && threads.length > FIRST_AGENTS && <Row icon={<ChevronRight size={13} />} onClick={() => setAll(true)}><span className="chat-status-quiet">Show {threads.length - FIRST_AGENTS} more</span></Row>}
  </section>;
}

/** What the agent does this second. */
function Progress({ thread, snapshot }: { thread: Thread; snapshot: Snapshot }) {
  const progress = useRunProgress(thread, snapshot), step = currentStep(thread, snapshot)?.step;
  const text = step ? [step.label, step.target].filter(Boolean).join(' ') : restingWords(thread, snapshot);
  return <div className="chat-status-row chat-status-now" title={text}>
    <span className="chat-status-icon" aria-hidden="true"><i className="run-dot" /></span>
    <span className="live-text">{text}</span><small aria-hidden="true">{formatTurnDuration(progress.elapsed)}</small>
  </div>;
}

function Plan({ thread, snapshot, open }: { thread: Thread; snapshot: Snapshot; open: () => void }) {
  const steps = usePlanSteps(snapshot, thread);
  if (!steps.length) return null;
  const near = nearbySteps(steps, PLAN_STEPS);
  return <button type="button" className="chat-status-plan" title="Open the plan" onClick={open}>
    <span className="chat-status-plan-head"><strong>Plan</strong><small>{planProgress(steps)}</small></span>
    <PlanMeter steps={steps} />
    {near.map(({ step, number }) => <span key={step.id} className="chat-status-step" data-done={stepDone(step.status) || undefined}>
      <StepMark status={step.status} number={number} /><span title={step.title}>{step.title}</span>
      <small className={stepNeedsWords(step.status) ? 'step-words' : 'sr-only'} data-step={step.status}>{STEP_WORDS[step.status]}</small>
    </span>)}
    {steps.length > near.length && <small className="chat-status-more">All {steps.length} steps</small>}
  </button>;
}

interface CardProps { thread: Thread; snapshot: Snapshot; related: Thread[]; openThread: (id: string) => void; openPanel: (panel: StatusPanel) => void }

function Card({ thread, snapshot, related, openThread, openPanel }: CardProps) {
  // Asked again when a run starts or ends: that is when the branch and the changes move.
  const version = `${thread.runId ?? ''}:${thread.updatedAt}`;
  const context = useChatContext(thread, version), pulls = useChatPullRequests(context?.capabilities.git ? thread : undefined, thread.runId ?? '');
  const machine = context?.machineName ?? machineName, changes = context?.changes;
  const openEditor = () => void postJson(`/api/projects/${encodeURIComponent(thread.projectId!)}/actions`, { id: crypto.randomUUID(), type: 'open-editor', payload: {}, threadId: thread.id })
    .catch(cause => toast(messageOf(cause), { tone: 'error' }));
  return <>
    <section aria-label="Progress" className="chat-status-progress">
      {threadWorking(thread) ? <Progress thread={thread} snapshot={snapshot} />
        : runFailed(thread) && <Row icon={<CircleX size={13} />} failed title={thread.error ?? undefined}><span>{thread.error ?? 'The agent could not finish'}</span></Row>}
      <Plan thread={thread} snapshot={snapshot} open={() => openPanel('plan')} />
    </section>
    <section aria-label="Where this chat works">
      {machine && <Row icon={<Monitor size={13} />} title="This computer"><span>{machine}</span></Row>}
      {!thread.projectId ? <Row icon={<Folder size={13} />}><span className="chat-status-quiet">No project folder</span></Row> : <div className="chat-status-place">
        <Row icon={context?.workingCopy ? <FolderGit2 size={13} /> : <Folder size={13} />} title={[context?.workingCopy ? 'Own copy of the project' : 'Project folder', context?.workingCopy?.path ?? context?.project.rootPath].filter(Boolean).join('\n')}>
          <span>{thread.projectName}</span><small>{context?.workingCopy ? 'Own copy' : 'Project folder'}</small>
        </Row>
        {context?.editor.available && <button type="button" className="icon-button" aria-label="Open in editor" title="Open in editor" onClick={openEditor}><SquareArrowOutUpRight size={13} aria-hidden="true" /></button>}
      </div>}
      {thread.projectId && context && <>
        {!context.capabilities.git && <Row icon={<GitBranch size={13} />} title={context.error}><span className="chat-status-quiet">Not a Git folder</span></Row>}
        {context.capabilities.git && <Row icon={<GitBranch size={13} />} title={[context.branch, context.head && `Commit ${context.head.slice(0, 7)}`].filter(Boolean).join('\n')}><span>{context.branch ? shortBranch(context.branch) : 'No branch'}</span></Row>}
        {pulls?.map(pull => <Row key={pull.number} icon={PULL_REQUEST[pull.state].icon} pull={pull.state} title={pull.title} onClick={() => openPanel('pull-request')}>
          <span>{pull.title}</span><small>#{pull.number} {PULL_REQUEST[pull.state].label}</small>
        </Row>)}
        {context.capabilities.git && <Row icon={<FileDiff size={13} />} title="Show the changes" onClick={() => openPanel('diff')}>
          <span>Changes</span>
          {changes?.files ? <small className="chat-status-changes"><b>+{changes.added ?? 0}</b> <i>−{changes.removed ?? 0}</i></small> : <small>None</small>}
        </Row>}
      </>}
    </section>
    <Agents label="Subagents" icon={<Bot size={13} />} threads={related.filter(item => !item.sideParentId)} open={openThread} />
    <Agents label="Side chats" icon={<MessageCircle size={13} />} threads={related.filter(item => item.sideParentId)} open={openThread} />
  </>;
}

/** What this chat works on: a card beside the conversation when there is room, else a popup. */
export function ChatStatus({ open, setOpen, chatWidth, ...card }: CardProps & { open: boolean; setOpen: (open: boolean) => void; /** Measured again when the conversation gets wider. */ chatWidth: string }) {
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
  }, [chatWidth]);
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
  // Escape closes the card; it must not reach the shortcut that stops the agent.
  const escape = (event: ReactKeyboardEvent) => { if (event.key !== 'Escape' || !shown) return; event.preventDefault(); event.stopPropagation(); if (room) setOpen(false); else setPopped(false); button.current?.focus(); };
  return <>
    <button ref={button} type="button" className={`icon-button ${shown ? 'active' : ''}`} aria-label="Chat status" title={shown ? 'Hide chat status' : 'Show chat status: progress, plan, branch, changes, subagents'} aria-expanded={shown}
      data-working={working || undefined} onKeyDown={escape} onClick={() => room ? setOpen(!open) : setPopped(!popped)}>
      <PanelTop size={16} aria-hidden="true" />
    </button>
    {shown && <aside ref={popup} className="chat-status" aria-label="Chat status" onKeyDown={escape}><Card key={card.thread.id} {...card} openThread={id => { setPopped(false); card.openThread(id); }} openPanel={panel => { setPopped(false); card.openPanel(panel); }} /></aside>}
  </>;
}
