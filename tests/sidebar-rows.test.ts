import { expect, it } from 'vitest';
import type { Message, Operation, Snapshot, Thread } from '../packages/contracts';
import { groupStatus, plainLine, sidebarDetails, sidebarSections, sidebarStatus, threadGroups, visibleChildren, type SidebarEntry } from '../apps/web/src/sidebar-rows';

const NOW = Date.parse('2026-12-27T12:00:00Z'), DAY = 86_400_000;
const thread = (id: string, over: Partial<Thread> = {}, age = 0): Thread => ({ id, title: id, projectName: 'Shop', projectId: 'shop', createdAt: new Date(NOW - age * DAY).toISOString(), updatedAt: new Date(NOW - age * DAY).toISOString(), status: 'ready', epoch: 0, runId: null, modelId: null, sessionPath: null, ...over });
const say = (threadId: string, role: Message['role'], content: string): Message => ({ id: `${threadId}-${content}`, threadId, role, content, createdAt: '', runId: null });
const snapshot = (over: Partial<Snapshot>) => ({ threads: [], messages: [], operations: [], requests: [], turnTimings: [], ...over }) as unknown as Snapshot;
const edit = (threadId: string, status: string, path = 'src/server.ts') => ({ id: `op-${threadId}`, threadId, kind: 'file.replace', status, args: { path }, description: 'Edit' }) as unknown as Operation;
const names = (entries: SidebarEntry[]) => entries.map(entry => entry.group ? `${entry.group.name}[${entry.members.map(item => item.id)}]` : entry.thread.id);
const game = { id: 'g1', name: 'Game play' }, multi = { id: 'g2', name: 'Multiplayer' };

it('says what a chat waits for, why it failed, or what you asked last', () => {
  const threads = [thread('Totals', {}), thread('One question'), thread('Edit'), thread('Broken', { status: 'failed', error: 'The model reached its usage limit.' }), thread('New'), thread('Hi', { runId: 'r1', status: 'working' })];
  const details = sidebarDetails(snapshot({
    threads,
    messages: [say('Totals', 'user', 'Totals'), say('Totals', 'assistant', 'ok'), say('Totals', 'user', 'Round the **tax** per `line`'), say('Totals', 'assistant', 'Done.'),
      say('One question', 'user', 'One question'), say('One question', 'assistant', '## Answer\n\n- first point'), say('Edit', 'user', 'Edit'), say('Broken', 'user', 'x'), say('Hi', 'user', 'Hi')],
    operations: [edit('Edit', 'prepared'), edit('Totals', 'succeeded')],
    turnTimings: [{ runId: 'r1', threadId: 'Hi', startedAt: '2026-12-27T11:00:00Z' }],
  }));
  expect(details.get('Totals')).toMatchObject({ note: 'Round the tax per line', messages: 4, files: ['src/server.ts'], first: 'Totals' });
  expect(details.get('One question')?.note).toBe('Answer first point');
  expect(details.get('Edit')).toMatchObject({ note: 'Edit src/server.ts', tone: 'input' });
  expect(details.get('Broken')).toMatchObject({ note: 'The model reached its usage limit.', tone: 'failed' });
  // A run that ends with an error is stored as interrupted; one without an error was only cut short.
  expect(sidebarStatus(thread('Limit', { status: 'interrupted', error: 'The usage limit is reached.' }))).toBe('failed');
  expect(sidebarStatus(thread('Cut short', { status: 'interrupted' }))).toBeUndefined();
  expect(details.get('New')?.note).toBe('');
  expect(details.get('Hi')).toMatchObject({ note: 'Writing the first answer', startedAt: '2026-12-27T11:00:00Z' });
});

it('shows the words a search found, and the file a chat changed', () => {
  const data = snapshot({ threads: [thread('Hub'), thread('Files'), thread('Old')], messages: [say('Hub', 'user', 'The doors of the hub open too slowly for me, make them open in half a second')], operations: [edit('Files', 'succeeded', 'apps/web/styles.css')] });
  expect(sidebarDetails(data, 'half second').get('Hub')?.note).toMatch(/^…\S.*half a second$/);
  expect(sidebarDetails(data, 'styles.css').get('Files')?.note).toBe('Changed apps/web/styles.css');
  expect(sidebarDetails(data, 'gone').get('Old')?.note).toBe('Found in an older message');
  // A match in the title keeps the usual line.
  expect(sidebarDetails(data, 'hub').get('Hub')?.note).toContain('The doors of the hub');
});

it('puts every chat in one section, and gives a group a heading in each section it has chats in', () => {
  const rows = [thread('b', { group: multi }, 2), thread('a', { group: multi }, 1), thread('c', { group: multi }, 9), thread('p', { group: game, presentation: { pinned: true } }, 30), thread('q', { group: game }, 2),
    thread('alone'), thread('old', {}, 20), thread('put away', { presentation: { settled: true } }), thread('kept', { presentation: { settled: false } }, 60)];
  const listed = sidebarSections(rows, NOW);
  expect(names(listed.pinned)).toEqual(['Game play[p]']);
  expect(names(listed.active)).toEqual(['Game play[q]', 'Multiplayer[b,a]', 'alone', 'kept']);
  expect(names(listed.settled)).toEqual(['put away', 'Multiplayer[c]', 'old']);
  expect(threadGroups(rows)).toEqual([{ group: game, count: 2 }, { group: multi, count: 3 }]);
  // A new message changes the newest chat, not the order inside the group.
  expect(names(sidebarSections([...rows.slice(1), { ...rows[0]!, updatedAt: new Date(NOW + 1).toISOString() }], NOW).active)).toEqual(['Game play[q]', 'Multiplayer[b,a]', 'alone', 'kept']);
});

it('never lists the settled chats because nothing else is there, and never settles a chat that works or waits', () => {
  const old = [thread('one', {}, 40), thread('two', {}, 50)];
  expect(names(sidebarSections(old, NOW).active)).toEqual([]);
  expect(names(sidebarSections([...old, thread('new')], NOW).active)).toEqual(['new']);
  expect(names(sidebarSections([thread('w', { runId: 'r', status: 'working', presentation: { settled: true } }, 20), thread('i', { status: 'awaiting_input' }, 21)], NOW).active)).toEqual(['w', 'i']);
  // Archived by an older version: settled. A search shows every match in one list.
  const archived = new Set(['one']);
  expect(names(sidebarSections([thread('one')], NOW, { archived }).settled)).toEqual(['one']);
  const found = sidebarSections(old, NOW, { archived, searching: true });
  expect([names(found.active), names(found.settled)]).toEqual([['one', 'two'], []]);
});

it('puts side chats and helpers under their chat, and shows them when they matter', () => {
  const parent = thread('parent', {}, 20), side = thread('side', { kind: 'side', sideParentId: 'parent' }), helper = thread('helper', { kind: 'delegate', parentThreadId: 'parent' });
  const { active, settled, children } = sidebarSections([parent, side, helper, thread('lost', { sideParentId: 'archived' })], NOW);
  expect(names(active)).toEqual(['lost']);
  expect(names(settled)).toEqual(['parent']);
  expect(names(sidebarSections([parent, { ...helper, runId: 'r', status: 'working' }], NOW).active)).toEqual(['parent']);
  expect(children.get('parent')?.map(item => item.id)).toEqual(['side', 'helper']);
  expect(visibleChildren(parent, children.get('parent'))).toEqual([]);
  expect(visibleChildren(parent, [side, { ...helper, runId: 'r', status: 'working' }]).map(item => item.id)).toEqual(['helper']);
  expect(visibleChildren(parent, children.get('parent'), 'side').map(item => item.id)).toEqual(['side', 'helper']);
});

it('shows the status that needs you most on a closed group', () => {
  const working = thread('w', { status: 'working', runId: 'r' }), done = thread('d', { presentation: { unread: true } });
  expect(groupStatus([thread('x')])).toBeUndefined();
  expect(groupStatus([done, working])).toBe('working');
  expect(groupStatus([done, working, thread('i', { status: 'awaiting_input' })])).toBe('input');
});

it('turns Markdown into one plain line and keeps names with underscores', () => {
  expect(plainLine('1. Read [the docs](https://x.y)\n```ts\ncode\n```\n> then run `my_test_file`')).toBe('Read the docs then run my_test_file');
});
