import {describe, expect, it} from 'vitest';
import {Service} from '../packages/core/service.ts';
import {Store} from '../packages/storage/store.ts';
import {serviceTestFixture} from './fixtures/server-test-app.ts';

const owner = {threadId: 'thread-a', projectId: 'project-a', workspaceId: 'workspace-a'};
const common = {sourceId: 'source-a', sourceRevision: 'a'.repeat(64), logicalOwner: owner, contentDigest: 'a'.repeat(64), capturedAt: '2026-11-15T10:00:00.000Z'};
const message = {...common, kind: 'MESSAGE', range: {encoding: 'UTF16', start: 1, end: 3, selectedTextDigest: 'b'.repeat(64)}};

async function contract() {
  const loaded = await import('../packages/contracts/source-selection.ts').catch(() => null);
  expect(loaded, 'Saved source reference contracts must be available').not.toBeNull();
  return loaded!;
}

describe('SelectedSourceV1', () => {
  it('accepts only the four explicit source kinds and their range encodings', async () => {
    const {selectedSourceV1Schema} = await contract();
    for (const value of [message,
      {...common, kind: 'FILE_RANGE', path: 'src/a.ts', range: {encoding: 'LINES_1_BASED', startLine: 1, endLine: 2}},
      {...common, sourceId: 'a'.repeat(64), kind: 'DIFF_HUNK', path: 'src/a.ts', comparison: {kind: 'local', scope: 'worktree'}, range: {encoding: 'DIFF_LINES_1_BASED', startLine: 5, endLine: 8}},
      {...common, kind: 'ARTIFACT_REGION', binding: 'rows', range: {encoding: 'JSON_POINTER', pointer: '/0'}},
    ]) expect(selectedSourceV1Schema.safeParse(value).success).toBe(true);
    expect(selectedSourceV1Schema.safeParse({...message, kind: 'DOM'}).success).toBe(false);
  });

  it('rejects hidden authority fields, malformed digests and cross-kind range encodings', async () => {
    const {selectedSourceV1Schema} = await contract();
    for (const value of [
      {...message, grants: ['all']}, {...message, trusted: true}, {...message, contentDigest: 'current'},
      {...message, logicalOwner: {...owner, accountId: 'other'}},
      {...message, range: {encoding: 'LINES_1_BASED', startLine: 1, endLine: 2}},
      {...message, range: {...message.range, end: 1}},
      {...message, range: {...message.range, start: -1}},
      {...message, range: {...message.range, selectedTextDigest: undefined}},
      {...common, kind: 'FILE_RANGE', path: '../secret', range: {encoding: 'LINES_1_BASED', startLine: 0, endLine: 2}},
      {...common, kind: 'ARTIFACT_REGION', binding: 'rows', range: {encoding: 'JSON_POINTER', pointer: '/__proto__/secret'}},
    ]) expect(selectedSourceV1Schema.safeParse(value).success).toBe(false);
  });
});

it('reopens historical messages without rewriting retired records or resending a selected source', async () => {
  const fixture = serviceTestFixture('legacy-sources-', {removeRoot: true, keepRootOnClose: true});
  const threadId = owner.threadId, createdAt = common.capturedAt;
  const sourceRefs = [{captureId: 'capture', source: message, keepCaptured: true}];
  const saved = {id: 'saved', threadId, role: 'user', content: 'Historical message', createdAt, runId: null, sourceRefs};
  const retained = ['agentWork', 'verificationDeclaration', 'verificationManaged', 'sourceCapture'];
  const rows = (store: Store) => store.db.prepare("SELECT kind, id, thread_id, body FROM entities WHERE id = 'legacy' ORDER BY kind").all();
  fixture.store.internal('test.legacy', threadId, () => {
    fixture.store.put('thread', threadId, threadId, {id: threadId, title: 'History', projectId: null, accountId: null, kind: 'main',
      mode: 'build', status: 'ready', createdAt, updatedAt: createdAt, modelId: 'test/model', sessionPath: null, runId: null, epoch: 1});
    fixture.store.put('message', saved.id, threadId, saved);
    for (const kind of retained) fixture.store.put(kind, 'legacy', threadId, {opaque: kind});
  });
  const original = rows(fixture.store);
  expect(original).toHaveLength(retained.length);
  await fixture.close();

  const store = new Store(fixture.root), service = new Service(store, fixture.runtime);
  try {
    await service.recover();
    expect(store.snapshot().messages).toEqual([saved]);
    expect(store.messagesFor(threadId).messages).toEqual([saved]);
    expect(rows(store)).toEqual(original);
    await expect(service.command({type: 'message.send', id: 'retry', threadId,
      payload: {content: saved.content, sourceRefs, modelId: 'test/model'}})).rejects.toMatchObject({code: 'CAPABILITY_DENIED'});
    expect(store.all('outbox', threadId)).toEqual([]);
  } finally {
    await service.dispose();
    store.close();
  }
});
