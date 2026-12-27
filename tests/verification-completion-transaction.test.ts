import {expect, it} from 'vitest';
import {serviceTestFixture} from './fixtures/server-test-app.ts';
import type {Thread} from '../packages/contracts';
it('returns one completion receipt without duplicating the finish', async () => {
  const ctx = {threadId: 't1', runId: 'run-current', epoch: 3};
  const f = serviceTestFixture('task-finish-', {removeRoot: true});
  const store = f.store, stamp = new Date().toISOString();
  const thread: Thread = {id: ctx.threadId, title: 'Verification', projectName: 'Project', projectId: 'p1', accountId: null, kind: 'main', mode: 'build', status: 'working', createdAt: stamp, updatedAt: stamp, modelId: 'test/model', sessionPath: null, runId: ctx.runId, epoch: ctx.epoch};
  store.internal('test.fixture', ctx.threadId, () => {
    store.put('thread', thread.id, thread.id, thread);
  });
  const first = await f.service.tool({name: 'task_finish', args: {commandId: 'finish-repeat', outcome: 'done'}}, ctx);
  const second = await f.service.tool({name: 'task_finish', args: {commandId: 'finish-repeat', outcome: 'done'}}, ctx);

  expect(second).toEqual(first);
  expect(f.store.all('finish', ctx.threadId)).toHaveLength(1);
});

it.each(['verification.run', 'workspace.managed-child.allocate'])('never approves or dispatches a saved %s operation', async kind => {
  const {service, store} = serviceTestFixture('retired-operation-', {removeRoot: true});
  const thread = (await service.command({id: 'create', type: 'thread.create', payload: {}})).result as Thread;
  const operation = {id: 'old', threadId: thread.id, revision: 1, kind, args: {}, resourceIds: [], preconditions: {},
    description: 'Saved operation', status: 'prepared', approved: false, createdAt: new Date().toISOString()};
  store.internal('fixture.prepared', thread.id, () => store.put('operation', operation.id, thread.id, operation));
  await expect(service.command({id: 'approve', type: 'operation.approve', threadId: thread.id,
    payload: {operationId: operation.id, revision: 1}})).rejects.toMatchObject({code: 'CAPABILITY_DENIED'});
  expect(store.get('operation', operation.id)).toEqual(operation);

  const approved = {...operation, approved: true};
  store.internal('fixture.approved', thread.id, () => store.put('operation', operation.id, thread.id, approved));
  await service.recover();
  await expect(service.dispatchOperation(operation.id)).rejects.toMatchObject({code: 'CAPABILITY_DENIED'});
  expect(store.get('operation', operation.id)).toEqual(approved);
});
