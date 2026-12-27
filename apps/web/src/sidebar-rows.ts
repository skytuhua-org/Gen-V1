import type { Message, Snapshot, ThreadGroup } from '../../../packages/contracts';
import type { ThreadNavigationRow as Thread } from '../../../packages/contracts/shell-read-models';
import { operationView } from './operation-view';
import { foldSearch, searchTokens, threadHeading } from './thread-search';

const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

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

export const sidebarStatus = (thread: Thread): SidebarStatus | undefined =>
  thread.status === 'awaiting_input' ? 'input'
    : isWorking(thread) ? 'working'
      : thread.status === 'failed' ? 'failed'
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
    if (thread.status === 'failed' && thread.error) return [thread.id, { ...base, note: plainLine(thread.error), tone: 'failed' as const }];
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

/** Pinned first, then this week's chats, then the older ones. A group stays whole and keeps its place
 * while its chats run. Side chats and helpers go under the chat they belong to. */
export function sidebarSections(matching: readonly Thread[], now: number, selectedId?: string) {
  const newest = matching.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)), ids = new Set(newest.map(item => item.id));
  const children = new Map<string, Thread[]>(), top: Thread[] = [];
  for (const item of newest) {
    const parent = item.sideParentId ?? item.parentThreadId;
    if (parent && ids.has(parent)) children.set(parent, [...(children.get(parent) ?? []), item]);
    else top.push(item);
  }
  const current = (item: Thread): boolean => item.id === selectedId || isWorking(item) || item.status === 'awaiting_input'
    || now - Date.parse(item.updatedAt) < RECENT_MS || Boolean(children.get(item.id)?.some(current));
  const members = new Map<string, Thread[]>();
  for (const item of top) if (item.group) members.set(item.group.id, [...(members.get(item.group.id) ?? []), item]);
  const groups = [...members.values()]
    .map(rows => ({ group: rows[0]!.group!, members: rows.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)) }))
    .toSorted((a, b) => a.group.name.localeCompare(b.group.name, undefined, { numeric: true, sensitivity: 'base' }));
  const entries: SidebarEntry[] = [...groups, ...top.filter(item => !item.group).map(thread => ({ thread }))];
  const some = (entry: SidebarEntry, test: (item: Thread) => boolean) => entry.group ? entry.members.some(test) : test(entry.thread);
  const pinned = entries.filter(entry => some(entry, item => Boolean(item.presentation?.pinned))), rest = entries.filter(entry => !pinned.includes(entry));
  const recent = rest.filter(entry => some(entry, current));
  return { pinned, recent: recent.length ? recent : rest, older: recent.length ? rest.filter(entry => !recent.includes(entry)) : [], children };
}

/** Helpers and side chats show under the open chat, and while they work or wait. */
export const visibleChildren = (parent: Thread, rows: readonly Thread[] = [], selectedId?: string) =>
  parent.id === selectedId || rows.some(item => item.id === selectedId) ? [...rows] : rows.filter(item => isWorking(item) || item.status === 'awaiting_input');
