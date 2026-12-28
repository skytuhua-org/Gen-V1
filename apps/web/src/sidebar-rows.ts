import type { Message, Snapshot, ThreadGroup } from '../../../packages/contracts';
import type { ThreadNavigationRow as Thread } from '../../../packages/contracts/shell-read-models';
import { operationView } from './operation-view';
import { foldSearch, searchTokens, threadHeading } from './thread-search';

const SETTLE_MS = 7 * 24 * 60 * 60 * 1000;

export interface SidebarDetail {
  /** What the chat waits for, what you asked last, or the words a search found. */
  note: string;
  tone?: 'input' | 'failed';
  /** When the current answer started. */
  startedAt?: string;
  first?: string;
  messages: number;
  files: string[];
}

export type SidebarEntry = { thread: Thread; group?: undefined } | { group: ThreadGroup; members: Thread[] };
export type SidebarStatus = 'input' | 'working' | 'failed' | 'done';

export const isWorking = (thread: Thread) => Boolean(thread.runId) || thread.status === 'working';

/** A run that broke off with an error is stored as interrupted. */
export const runFailed = (thread: Pick<Thread, 'status' | 'error'>) => thread.status === 'failed' || thread.status === 'interrupted' && Boolean(thread.error);

export const sidebarStatus = (thread: Thread): SidebarStatus | undefined =>
  thread.status === 'awaiting_input' ? 'input'
    : isWorking(thread) ? 'working'
      : runFailed(thread) ? 'failed'
        : thread.presentation?.unread ? 'done' : undefined;

/** The status a closed group shows: the one that needs you most. */
export const groupStatus = (members: readonly Thread[]): SidebarStatus | undefined => {
  const present = new Set(members.map(sidebarStatus));
  return (['input', 'failed', 'working', 'done'] as const).find(status => present.has(status));
};

/** Message text as one plain line. */
export const plainLine = (markdown: string) => markdown.slice(0, 4000)
  .replace(/```[\s\S]*?(?:```|$)/g, ' ')
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/^\s*(?:[>#*+-]+|\d+\.)\s+/gm, '')
  .replace(/\*\*|__|~~|`/g, '')
  .replace(/\s+/g, ' ').trim();

// The list is built again for every part of a streamed answer; only a new message needs new work.
const lines = new WeakMap<Message, string>();
const lineOf = (message?: Message) => {
  if (!message) return '';
  let line = lines.get(message);
  if (line === undefined) lines.set(message, line = plainLine(message.content));
  return line;
};

const excerpt = (text: string, token: string) => {
  const at = foldSearch(text).indexOf(token), start = at > 24 ? text.lastIndexOf(' ', at - 12) + 1 : 0;
  return (start > 0 ? '…' : '') + text.slice(start, start + 160);
};

/** Paths a chat changed, so a search for a file name finds the chat. */
export const changedFiles = (operations: Snapshot['operations']) => operations.flatMap(({ threadId, status, args }) =>
  status === 'succeeded' && typeof args?.path === 'string' ? [{ threadId, content: args.path }] : []);

export function sidebarDetails(snapshot: Pick<Snapshot, 'threads' | 'messages' | 'operations' | 'requests' | 'turnTimings'>, search = ''): Map<string, SidebarDetail> {
  const byThread = new Map<string, { first?: Message; last?: Message; answer?: Message; messages: Message[] }>();
  for (const message of snapshot.messages) {
    if (message.role === 'activity') continue;
    let known = byThread.get(message.threadId);
    if (!known) byThread.set(message.threadId, known = { messages: [] });
    known.messages.push(message);
    if (message.role === 'user' && !message.from) { known.first ??= message; known.last = message; }
    else if (message.role === 'assistant' && message.content) known.answer = message;
  }
  const waiting = new Map<string, string>();
  for (const item of snapshot.operations) {
    if (item.status === 'prepared' && !item.approved) waiting.set(item.threadId, operationView(item).title);
    else if (item.status === 'unknown') waiting.set(item.threadId, `Check: ${operationView(item).title}`);
  }
  for (const item of snapshot.requests) if (item.status === 'pending') waiting.set(item.threadId, item.title || item.prompt);
  const files = new Map<string, Set<string>>();
  for (const { threadId, content } of changedFiles(snapshot.operations)) files.set(threadId, (files.get(threadId) ?? new Set()).add(content));
  const started = new Map((snapshot.turnTimings ?? []).map(timing => [timing.runId, timing.startedAt]));
  const tokens = searchTokens(search);

  return new Map(snapshot.threads.map(thread => {
    const known = byThread.get(thread.id), changed = [...(files.get(thread.id) ?? [])];
    const first = lineOf(known?.first), asked = lineOf(known?.last), waits = waiting.get(thread.id);
    const base = { first, messages: known?.messages.length ?? 0, files: changed, ...(thread.runId && started.has(thread.runId) ? { startedAt: started.get(thread.runId) } : {}) };
    const heading = tokens.length ? threadHeading(thread) : '', missing = tokens.filter(token => !heading.includes(token));
    if (missing.length) {
      const hit = known?.messages.findLast(message => { const text = foldSearch(message.content); return missing.every(token => text.includes(token)); })
        ?? known?.messages.findLast(message => foldSearch(message.content).includes(missing[0]!));
      const file = changed.find(path => foldSearch(path).includes(missing[0]!));
      // Code and link addresses are not in the plain line, but a search finds them.
      const line = lineOf(hit), text = hit && !foldSearch(line).includes(missing[0]!) ? hit.content.replace(/\s+/g, ' ') : line;
      return [thread.id, { ...base, note: file ? `Changed ${file}` : text ? excerpt(text, missing[0]!) : 'Found in an older message' }];
    }
    if (waits) return [thread.id, { ...base, note: plainLine(waits), tone: 'input' as const }];
    if (runFailed(thread) && thread.error) return [thread.id, { ...base, note: plainLine(thread.error), tone: 'failed' as const }];
    // The title usually repeats the first question, so a chat with one question shows its answer.
    const answer = lineOf(known?.answer), only = known?.last === known?.first;
    const note = !asked || only && answer && !thread.runId ? answer : asked === thread.title && thread.runId ? 'Writing the first answer' : asked;
    return [thread.id, { ...base, note: note.slice(0, 160) }];
  }));
}

/** One chat per project, by project name; chats without a project come last. */
export const threadProjects = (threads: readonly Thread[]) => [...new Map(threads.map(item => [item.projectId ?? null, item])).values()]
  .toSorted((a, b) => Number(!a.projectName) - Number(!b.projectName) || (a.projectName ?? '').localeCompare(b.projectName ?? ''));

export const threadGroups = (threads: readonly Thread[]) => {
  const groups = new Map<string, { group: ThreadGroup; count: number }>();
  for (const { group } of threads) if (group) groups.set(group.id, { group, count: (groups.get(group.id)?.count ?? 0) + 1 });
  return [...groups.values()].toSorted((a, b) => a.group.name.localeCompare(b.group.name));
};

/** Pinned, then active, then settled: put away by hand, or quiet for a week. Opening a chat never moves one.
 * A group with chats in two sections has a heading in both. Side chats and helpers go under the chat they belong to. */
export function sidebarSections(matching: readonly Thread[], now: number, { archived, searching = false }: { archived?: ReadonlySet<string>; searching?: boolean } = {}) {
  const newest = matching.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)), ids = new Set(newest.map(item => item.id));
  const children = new Map<string, Thread[]>(), top: Thread[] = [];
  for (const item of newest) {
    const parent = item.sideParentId ?? item.parentThreadId;
    if (parent && ids.has(parent)) children.set(parent, [...(children.get(parent) ?? []), item]);
    else top.push(item);
  }
  const busy = (item: Thread): boolean => isWorking(item) || item.status === 'awaiting_input' || Boolean(children.get(item.id)?.some(busy));
  const section = (item: Thread) => archived?.has(item.id) ? (searching ? 'active' : 'settled')
    : item.presentation?.pinned ? 'pinned'
      : searching || busy(item) || !(item.presentation?.settled ?? now - Date.parse(item.updatedAt) >= SETTLE_MS) ? 'active' : 'settled';
  const listed = (name: ReturnType<typeof section>): SidebarEntry[] => {
    const members = new Map<string, Thread[]>(), entries: SidebarEntry[] = [];
    for (const item of top) {
      if (section(item) !== name) continue;
      const rows = item.group && members.get(item.group.id);
      if (rows) rows.push(item);
      else if (item.group) { const rows = [item]; members.set(item.group.id, rows); entries.push({ group: item.group, members: rows }); }
      else entries.push({ thread: item });
    }
    for (const rows of members.values()) rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    // Settled entries stay newest first; elsewhere a group keeps its place while its chats run.
    return name === 'settled' ? entries : [
      ...entries.filter(entry => entry.group).toSorted((a, b) => a.group!.name.localeCompare(b.group!.name, undefined, { numeric: true, sensitivity: 'base' })),
      ...entries.filter(entry => !entry.group),
    ];
  };
  return { pinned: listed('pinned'), active: listed('active'), settled: listed('settled'), children };
}

/** Helpers and side chats show under the open chat, and while they work or wait. */
export const visibleChildren = (parent: Thread, rows: readonly Thread[] = [], selectedId?: string) =>
  parent.id === selectedId || rows.some(item => item.id === selectedId) ? [...rows] : rows.filter(item => isWorking(item) || item.status === 'awaiting_input');
