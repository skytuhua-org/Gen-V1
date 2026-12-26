import { expect, it } from 'vitest';
import type { Message, Thread } from '../packages/contracts';
import { matchingThreads, threadSearchTitleParts } from '../apps/web/src/thread-search';

const thread = (id: string, title = id, projectName: string | null = null, updatedAt = '2026-11-01T00:00:00Z'): Thread => ({ id, title, projectName, updatedAt, createdAt: updatedAt, status: 'ready', epoch: 0, runId: null, modelId: null, sessionPath: null });
it('empty search never reads messages, keeps old side chats reachable and leaves the source order alone', () => {
  const threads = Object.freeze([thread('old'), { ...thread('side'), sideParentId: 'old' }, thread('new', 'New', null, '2026-11-02T00:00:00Z')]);
  const messages = new Proxy([] as Message[], { get() { throw new Error('Empty search must not inspect message history'); } });
  expect(matchingThreads(threads, messages, '', 'recent').map(item => item.id)).toEqual(['new', 'old', 'side']);
  expect(threads.map(item => item.id)).toEqual(['old', 'side', 'new']);
});
it('matches title, project and cross-message terms case-insensitively with one content read per message', () => {
  const threads = [thread('one', 'Refactor', 'Acme'), thread('two', 'Fix checkout')];
  let reads = 0, identities = 0;
  const messages = [{ get threadId() { identities++; return 'one'; }, get content() { reads++; return 'First'; } }, { get threadId() { identities++; return 'two'; }, get content() { reads++; return 'Unrelated'; } }, { get threadId() { identities++; return 'one'; }, get content() { reads++; return 'Second'; } }];
  expect(matchingThreads(threads, messages, 'first SECOND', 'recent').map(item => item.id)).toEqual(['one']);
  expect(reads).toBe(messages.length);
  expect(identities).toBe(messages.length);
  for (const search of ['REFACTOR', 'acme', 'Refactor Acme First', 'First Second', 'Second First']) expect(matchingThreads(threads, messages, search, 'recent').map(item => item.id)).toEqual(['one']);
});
it('folds diacritics and matches title tokens in any order', () => {
  const threads = [thread('cafe-thread', 'Find a quiet café'), thread('other', 'Another thread')];
  for (const search of ['caf', 'cafe', 'café', 'quiet café', 'café quiet', 'CAFE']) expect(matchingThreads(threads, [], search, 'recent').map(item => item.id), search).toEqual(['cafe-thread']);
  expect(matchingThreads(threads, [], 'missing', 'recent')).toEqual([]);
});
it('matches the rendered project label, including its whitespace-compacted form', () => {
  const threads = [thread('project-thread', 'Review', 'UR UI review recordings'), thread('personal', 'Other')];
  for (const search of ['UR UI review recordings', 'urui']) expect(matchingThreads(threads, [], search, 'recent').map(item => item.id), search).toEqual(['project-thread']);
  expect(matchingThreads([thread('personal', 'Other')], [], 'personal', 'recent').map(item => item.id)).toEqual(['personal']);
});
it('keeps message-content terms in the token haystack', () => {
  const threads = [thread('one', 'Refactor'), thread('two', 'Fix checkout')];
  const messages = [{threadId: 'one', content: 'First deploy note'}, {threadId: 'two', content: 'Unrelated'}] as Message[];
  expect(matchingThreads(threads, messages, 'deploy refactor', 'recent').map(item => item.id)).toEqual(['one']);
});
it('preserves whitespace-only search and manual ordering with updated-time ties', () => {
  const threads = [thread('old'), { ...thread('top'), presentation: { order: -1 } }, thread('new', 'New', null, '2026-11-02T00:00:00Z')];
  expect(matchingThreads(threads, [], ' ', 'manual').map(item => item.id)).toEqual(['top', 'new', 'old']);
  expect(matchingThreads(threads, [], '', 'created').map(item => item.id)).toEqual(['new', 'old', 'top']);
});

it('only shows historical hits for the current non-empty sidebar query', () => {
  const threads = [thread('historic'), thread('current', 'Second query'), {...thread('side'), sideParentId: 'historic'}];
  const historical = {query: 'first', ids: new Set(['historic', 'side'])};
  expect(matchingThreads(threads, [], 'first', 'recent', historical).map(item => item.id)).toEqual(['historic', 'side']);
  expect(matchingThreads(threads, [], 'second', 'recent', historical).map(item => item.id)).toEqual(['current']);
  expect(matchingThreads(threads, [], 'nothing', 'recent', historical)).toEqual([]);
});

it('keeps historical hits in the same saved order as loaded hits', () => {
  const threads = [
    { ...thread('loaded', 'Needle in title'), presentation: { order: 2 } },
    { ...thread('older', 'Old transcript'), presentation: { order: -1 } },
  ];
  const historical = {query: 'needle', ids: new Set(['older', 'loaded'])};
  expect(matchingThreads(threads, [], 'needle', 'manual', historical).map(item => item.id)).toEqual(['older', 'loaded']);
});

it('maps folded multi-token title matches back to original highlight ranges', () => {
  expect(threadSearchTitleParts('Find a quiet café', 'café quiet')).toEqual([
    {text: 'Find a ', marked: false},
    {text: 'quiet', marked: true},
    {text: ' ', marked: false},
    {text: 'café', marked: true},
  ]);
  expect(threadSearchTitleParts('Find a quiet café', 'cafe').filter(part => part.marked).map(part => part.text)).toEqual(['café']);
  expect(threadSearchTitleParts('Find a quiet café', '').every(part => !part.marked)).toBe(true);
});
