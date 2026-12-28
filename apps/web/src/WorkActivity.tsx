import { useState } from 'react';
import { BookOpen, Bot, Info, ChevronRight, Database, FileText, FlaskConical, FolderTree, GitCompare, LayoutPanelTop, ListChecks, MessageCircleQuestion, MessagesSquare, NotebookPen, PencilLine, Play, Search, Webhook, Wrench, type LucideIcon } from 'lucide-react';
import type { Message, StepKind, TurnTimingV1 } from '../../../packages/contracts';
import { TOOL_WORDS } from '../../../packages/contracts/tool-words';
import { Markdown } from './Markdown';
import { CopyButton } from './CopyButton';
import { formatTurnDuration, type TimeFormat } from './time-format';
import { turnSummary } from './TurnDuration';
import './work-activity.css';

const STEP_ICONS: Record<StepKind, LucideIcon> = {
  read: FileText, list: FolderTree, search: Search, git: GitCompare, edit: PencilLine, test: FlaskConical, run: Play, data: Database,
  view: LayoutPanelTop, ask: MessageCircleQuestion, plan: ListChecks, agents: Bot, note: NotebookPen, skill: BookOpen, chat: MessagesSquare, tool: Wrench,
};
/** The newest steps stay in view while the agent works; the rest folds away above them. */
const LIVE_STEPS = 5;

export function groupWorkActivity(messages: Message[], artifactMessageIds: Set<string>) {
  const rows: { message: Message; updates?: Message[] }[] = [];
  let updates: Message[] | undefined;
  for (const message of messages) {
    const hasArtifact = artifactMessageIds.has(message.id);
    if (message.role === 'assistant' && !message.content.trim() && !hasArtifact) continue;
    if (message.role === 'activity' && !hasArtifact) {
      if (!updates) { updates = []; rows.push({ message, updates }); }
      updates.push(message);
    } else {
      updates = undefined;
      rows.push({ message, ...(message.role === 'activity' ? { updates: [message] } : {}) });
    }
  }
  return rows;
}

const OLD_TOOL_ROW = /^([a-z][a-z0-9_]*): (running|progress|finished|failed)$/;
/** Older chats hold rows like "Reading the result." or "plan_update: running" and "plan_update: finished". One row per call is left, in words. */
export function readSteps(updates: Message[]): Message[] {
  return updates.flatMap((update, index) => {
    if (update.step || update.activityKind) return [update];
    if (update.content === 'Reading the result.') return [];
    const old = OLD_TOOL_ROW.exec(update.content);
    if (!old) return [update];
    const [, tool, state] = old, over = state === 'finished' || state === 'failed';
    if (!over && updates.slice(index + 1).some(next => next.content.startsWith(tool + ': '))) return [];
    const words = Object.hasOwn(TOOL_WORDS, tool!) ? TOOL_WORDS[tool!]! : undefined, name = tool!.replaceAll('_', ' ');
    // What the tool worked on was not saved, so words that lead up to it do not fit.
    const said = words && !words[3] ? words[2] : undefined;
    return [{ ...update, content: said ?? `Used ${name}`, step: { kind: words?.[0] ?? 'tool', label: said ?? 'Used', ...(said ? {} : { target: name }), state: state === 'failed' ? 'failed' as const : over ? 'done' as const : 'running' as const } }];
  });
}

/** Steps as shown: the same step in a row is one line with a count. */
export function stepRows(updates: Message[]) {
  const rows: { update: Message; count: number }[] = [];
  for (const update of readSteps(updates)) {
    const last = rows.at(-1);
    if (last && last.update.content === update.content && last.update.activityKind === update.activityKind && last.update.step?.state === update.step?.state && update.step?.state !== 'running') rows[rows.length - 1] = { update: last.update, count: last.count + 1 };
    else rows.push({ update, count: 1 });
  }
  return rows;
}

const COUNTED: [kinds: StepKind[], one: string, many: string][] = [
  [['edit'], 'edit', 'edits'], [['agents'], 'subagent run', 'subagent runs'], [['test', 'run'], 'action', 'actions'],
  [['read', 'data', 'list'], 'read', 'reads'], [['search', 'git'], 'search', 'searches'], [['view'], 'view', 'views'],
];
/** "6 reads, 2 searches": what the work was made of, at most three parts. */
export function stepCounts(updates: Message[]) {
  const parts = COUNTED.flatMap(([kinds, one, many]) => {
    const count = updates.filter(update => update.step && kinds.includes(update.step.kind)).length;
    return count ? [`${count} ${count === 1 ? one : many}`] : [];
  });
  return parts.slice(0, 3).join(', ');
}

function Step({ update, count, working }: { update: Message; count: number; working: boolean }) {
  const { step } = update;
  if (update.activityKind === 'hook') {
    const boundary = update.content.indexOf('\n'), line = boundary < 0 ? update.content : update.content.slice(0, boundary), output = boundary < 0 ? '' : update.content.slice(boundary + 1);
    return <li className="activity-hook"><span className="step-icon"><Webhook size={13} aria-hidden="true" /></span><div className="activity-hook-body"><Markdown text={line} />{output && <details className="activity-hook-output"><summary>Hook output</summary><pre>{output}</pre></details>}</div><CopyButton text={update.content} label="Copy update" /></li>;
  }
  // A line without a step is a note of the app, not a tool.
  const Icon = step ? STEP_ICONS[step.kind] ?? Wrench : Info;
  // A step the stopped run never finished is neither running nor done.
  const state = step?.state === 'running' && !working ? 'stopped' : step?.state ?? 'done';
  const took = step?.endedAt ? Date.parse(step.endedAt) - Date.parse(update.createdAt) : 0;
  return <li className={step ? 'step' : 'step step-plain'} data-kind={step?.kind ?? 'tool'} data-state={state}>
    <span className="step-icon"><Icon size={13} aria-hidden="true" /></span>
    {step
      ? <span className="step-text" title={step.target}><span className="step-label">{step.label}</span>{step.target && <> <span className="step-target">{step.target}</span></>}</span>
      : <Markdown text={update.content} />}
    {count > 1 && <small className="step-note">×{count}</small>}
    {state === 'failed' && <small className="step-note">Failed</small>}
    {state === 'stopped' && <small className="step-note">Stopped</small>}
    {took >= 1000 && <small className="step-note">{formatTurnDuration(took)}</small>}
    <CopyButton text={update.content} label="Copy update" />
  </li>;
}

/** One stretch of work: open with its newest steps while the agent works, and one line when it is over. */
export function WorkActivity({ updates, timing, timeFormat = 'system', live = false, working = live }: {
  updates: Message[]; timing?: TurnTimingV1; timeFormat?: TimeFormat;
  /** The newest work of a run that goes on. */
  live?: boolean;
  /** The run goes on, though something newer may stand below these steps. */
  working?: boolean;
}) {
  const [chosen, setChosen] = useState<boolean | null>(null), [all, setAll] = useState(false);
  const turn = timing && turnSummary(timing, timeFormat), rows = stepRows(updates), open = chosen ?? live;
  const hidden = live && !all ? Math.max(0, rows.length - LIVE_STEPS) : 0, counts = stepCounts(readSteps(updates));
  if (!rows.length) return null;
  const total = rows.reduce((sum, row) => sum + row.count, 0), word = rows.some(row => row.update.step || row.update.content === 'Using a tool.') ? 'step' : 'note';
  return <details className="activity" open={open} data-live={live || undefined}>
    <summary title={turn?.title} onClick={event => { event.preventDefault(); setChosen(!open); }}>
      <ChevronRight size={14} aria-hidden="true" />
      {turn ? <span>{turn.label} <time dateTime={turn.iso}>{turn.duration}</time></span> : <span>{total} {word}{total === 1 ? '' : 's'}</span>}
      {counts && <span className="activity-counts">{counts}</span>}
    </summary>
    {open && <>
      {hidden > 0 && <button type="button" className="activity-earlier" onClick={() => setAll(true)}>Show {hidden} earlier {hidden === 1 ? 'step' : 'steps'}</button>}
      <ol aria-label="Activity updates">{rows.slice(hidden).map(({ update, count }) => <Step key={update.id} update={update} count={count} working={working} />)}</ol>
    </>}
  </details>;
}
