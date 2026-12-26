import {beforeEach, expect, it, vi} from 'vitest';
import {createSharedAgentComposers, type ConversationComposerTarget, type ParentSend} from '../apps/web/src/agents-workspace/composer';
import type {LogicalOwnerV1, SourceRefV1} from '../packages/contracts/source-selection';

const records = vi.hoisted(() => new Map<string, {value: unknown; generation: string}>());
vi.mock('../apps/web/src/journal', () => ({
  journalEntries: async () => [...records].map(([key, record]) => ({key, record})),
  journalReadRecord: async (key: string) => records.get(key),
  journalWrite: async (key: string, value: unknown) => {
    const generation = crypto.randomUUID();
    records.set(key, {value, generation});
    return generation;
  },
  journalGeneration: (key: string) => records.get(key)?.generation,
  journalSubscribe: () => () => {},
  journalFlush: async () => {},
  journalCompareAndSwap: async (key: string, generation: string | undefined, value: unknown) => {
    if (records.get(key)?.generation !== generation) return false;
    records.set(key, {value, generation: crypto.randomUUID()});
    return true;
  },
}));

const logicalOwner: LogicalOwnerV1 = {threadId: 'task', projectId: 'project', workspaceId: 'workspace'};
const target = {...logicalOwner, kind: 'conversation', modelId: 'model', working: false} as ConversationComposerTarget;
const legacySourceKey = `source-context:${encodeURIComponent(logicalOwner.threadId)}:${encodeURIComponent(logicalOwner.projectId ?? '-')}:${encodeURIComponent(logicalOwner.workspaceId ?? '-')}`;
const source = (id: string): SourceRefV1 => ({
  captureId: id,
  keepCaptured: false,
  source: {
    kind: 'MESSAGE',
    sourceId: 'message',
    logicalOwner,
    sourceRevision: 'a'.repeat(64),
    contentDigest: 'a'.repeat(64),
    capturedAt: '2026-11-15T00:00:00.000Z',
    range: {encoding: 'UTF16', start: 0, end: 4, selectedTextDigest: 'b'.repeat(64)},
  },
});

beforeEach(() => records.clear());

it('allows sending when an old source-context journal entry exists and never deletes it', async () => {
  const legacyRecord = {
    version: 1,
    logicalOwner,
    sourceRefs: [source('legacy-hidden')],
    sendMode: 'AFTER_CURRENT',
    conflictState: 'CONFLICT',
    revision: 3,
  };
  records.set(legacySourceKey, {value: structuredClone(legacyRecord), generation: 'legacy-gen'});
  const send = vi.fn(async (_input: ParentSend) => {});
  const composer = createSharedAgentComposers({sendParent: send, stopParent: async () => {}});
  await composer.prepare(target);
  await composer.edit(target, 'Continue without source UI');
  await composer.submit(target);

  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({threadId: 'task', content: 'Continue without source UI'});
  expect(send.mock.calls[0][0]).not.toHaveProperty('sourceRefs');
  expect(send.mock.calls[0][0]).not.toHaveProperty('sendMode');
  expect(records.get(legacySourceKey)).toEqual({value: legacyRecord, generation: 'legacy-gen'});
  expect(composer.getSnapshot(target)).toMatchObject({draft: '', retry: false, error: ''});
  composer.dispose();
});

it('replays an old pending record with its original source fields and never deletes source-context', async () => {
  const legacyRecord = {version: 1, logicalOwner, sourceRefs: [source('retained')], sendMode: 'AFTER_CURRENT', conflictState: 'NONE', revision: 1};
  records.set(legacySourceKey, {value: structuredClone(legacyRecord), generation: 'legacy-gen'});
  records.set('agents-pending:task', {
    value: {
      commandId: 'legacy-cmd',
      content: 'Retry me',
      generation: 'old-draft',
      modelId: 'model',
      sourceRefs: [source('retained')],
      sourceOwner: logicalOwner,
      sourceGeneration: 'legacy-gen',
      sendMode: 'AFTER_CURRENT',
    },
    generation: 'pending-gen',
  });
  const send = vi.fn(async (_input: ParentSend) => {});
  const composer = createSharedAgentComposers({sendParent: send, stopParent: async () => {}});
  await composer.prepare(target);
  await composer.submit(target);

  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({commandId: 'legacy-cmd', threadId: 'task', content: 'Retry me', sourceRefs: [source('retained')], sendMode: 'AFTER_CURRENT'});
  expect(records.get(legacySourceKey)).toEqual({value: legacyRecord, generation: 'legacy-gen'});
  expect(records.get('agents-pending:task')?.value).toBeNull();
  composer.dispose();
});

it('keeps draft and pending record when send fails and retries with the same commandId', async () => {
  const send = vi.fn(async (_input: ParentSend): Promise<void> => {
    throw Error('Network offline');
  });
  const composer = createSharedAgentComposers({sendParent: send, stopParent: async () => {}});
  await composer.prepare(target);
  await composer.edit(target, 'Important message');
  await composer.submit(target);

  const firstCommandId = send.mock.calls[0][0].commandId;
  expect(composer.getSnapshot(target)).toMatchObject({draft: 'Important message', retry: true, error: 'Network offline'});
  expect(records.get('draft:task')?.value).toBe('Important message');
  expect(records.get('agents-pending:task')?.value).toMatchObject({commandId: firstCommandId, content: 'Important message'});

  send.mockImplementationOnce(async () => {});
  await composer.submit(target);
  expect(send.mock.calls[1][0].commandId).toBe(firstCommandId);
  expect(records.get('agents-pending:task')?.value).toBeNull();
  composer.dispose();
});
