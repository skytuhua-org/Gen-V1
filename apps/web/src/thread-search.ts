import type { Message, Thread } from '../../../packages/contracts';
import {displayThreadTitle} from './thread-title';
import type { UiPreferences } from '../../../packages/contracts/preferences';

export type HistoricalThreadMatches = {query: string; ids: ReadonlySet<string>};
export type ThreadTitlePart = {text: string; marked: boolean};

const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const tokens = (search: string) => fold(search).split(/\s+/).filter(Boolean);

export function threadSearchTokens(search: string): string[] {
  return tokens(search);
}

const foldedWithMap = (value: string) => {
  let folded = '';
  const map: {start: number; end: number}[] = [];
  for (let index = 0; index < value.length;) {
    const code = value.codePointAt(index)!, width = code > 0xffff ? 2 : 1, end = index + width;
    const part = String.fromCodePoint(code).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    for (let offset = 0; offset < part.length; offset++) {
      folded += part[offset];
      map.push({start: index, end});
    }
    index = end;
  }
  return {folded, map};
};

export function threadSearchTitleParts(title: string, search: string): ThreadTitlePart[] {
  const queryTokens = tokens(search);
  if (!queryTokens.length) return [{text: title, marked: false}];
  const {folded, map} = foldedWithMap(title), ranges: [number, number][] = [];
  for (const token of queryTokens) {
    const at = folded.indexOf(token);
    if (at < 0) continue;
    const start = map[at]!.start;
    let end = map[at + token.length - 1]!.end;
    while (end < title.length && /^\p{M}$/u.test(title[end]!)) end++;
    ranges.push([start, end]);
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const union: [number, number][] = [];
  for (const range of ranges) {
    const last = union.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else union.push([...range]);
  }
  const parts: ThreadTitlePart[] = [];
  let cursor = 0;
  for (const [start, end] of union) {
    if (start > cursor) parts.push({text: title.slice(cursor, start), marked: false});
    parts.push({text: title.slice(start, end), marked: true});
    cursor = end;
  }
  if (cursor < title.length) parts.push({text: title.slice(cursor), marked: false});
  return parts.length ? parts : [{text: title, marked: false}];
}

export function matchingThreads(threads: readonly Thread[], messages: readonly Pick<Message, 'threadId' | 'content'>[], search: string, order: UiPreferences['projectOrder'], historical?: HistoricalThreadMatches): Thread[] {
  const queryTokens = tokens(search), histories = new Map<string, string[]>();
  if (queryTokens.length) for (const message of messages) {
    const id = message.threadId;
    if (!histories.has(id)) histories.set(id, []);
    histories.get(id)!.push(message.content);
  }
  const historyQuery = search.trim();
  const olderIds = historyQuery && historical?.query === historyQuery ? historical.ids : undefined;
  return threads.filter(item => {
    if (item.sideParentId) return false;
    if (!queryTokens.length) return true;
    if (olderIds?.has(item.id)) return true;
    const projectLabel = item.projectName || 'Personal';
    const haystack = fold(`${displayThreadTitle(item)} ${item.projectName ?? ''} ${projectLabel} ${projectLabel.replace(/\s+/g, '')} ${histories.get(item.id)?.join(' ') ?? ''}`);
    return queryTokens.every(token => haystack.includes(token));
  }).toSorted((a, b) => order === 'manual'
    ? (a.presentation?.order ?? 0) - (b.presentation?.order ?? 0) || b.updatedAt.localeCompare(a.updatedAt)
    : b.updatedAt.localeCompare(a.updatedAt));
}
