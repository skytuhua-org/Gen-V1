import { afterEach, expect, it, vi } from 'vitest';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../packages/storage/store.ts';
import { Service } from '../packages/core/service.ts';
import { initializeEffectKey, openEffectKey } from '../packages/core/host-effect-authenticator.ts';

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const flags = { 'audit.effectsV1': true, 'security.authorityV1': true };
const runtime = () => ({ configure() {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} });
const invocationId = operation => 'operation:' + operation.id + '@' + operation.revision;

function verifyGrant(authenticator, grant) {
  const { hostAuthenticator, ...fields } = grant;
  expect(hostAuthenticator).toMatchObject({ version: 1, keyId: authenticator.keyId });
  expect(authenticator.verify('grant', fields, hostAuthenticator.tag)).toBe(true);
}

async function nativeFixture(executor) {
  const root = await mkdtemp(join(tmpdir(), 'native-authority-proof-'));
  const store = new Store(root);
  const initialized = await initializeEffectKey(root);
  await initialized.close();
  const custody = await openEffectKey(root);
  const externalPath = join(root, 'external-effects.txt');
  const writeEffect = async id => appendFile(externalPath, id + '\n');
  const hostOperationExecutors = {
    'integration.fixture.external.write': executor ?? (async operation => {
      await writeEffect(operation.id);
      return { completed: operation.id, externalEffects: 1 };
    }),
  };
  const service = new Service(store, runtime(), {
    toolEffectFlags: flags,
    toolEffectAuthenticator: custody.authenticator,
    hostOperationExecutors,
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await service.dispose().catch(() => {});
    await custody.close().catch(() => {});
    try { store.close(); } catch (error) { if (!String(error).includes('database is not open')) throw error; }
  };
  cleanups.push(async () => {
    await stop();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const thread = {
    id: 'native-owner', title: 'Native authority', projectName: null, createdAt: '', updatedAt: '', status: 'ready',
    epoch: 1, runId: null, modelId: 'test/model', sessionPath: null, accountId: null, projectId: null, workspaceId: null,
  };
  const operation = {
    id: 'native-counted-write', threadId: thread.id, revision: 1, kind: 'integration.fixture.external.write',
    description: 'Append exactly one externally durable marker', args: {}, resourceIds: [], preconditions: {},
    status: 'prepared', approved: false, createdAt: new Date().toISOString(),
  };
  store.internal('fixture.native-authority', thread.id, () => {
    store.put('thread', thread.id, thread.id, thread);
    store.put('operation', operation.id, thread.id, operation);
  });
  const effects = async () => {
    try { return (await readFile(externalPath, 'utf8')).split('\n').filter(Boolean); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  };
  return {
    root, store, service, custody, thread, operation, effects, stop,
    command: (type, threadId, payload = {}) => service.command({ id: crypto.randomUUID(), type, threadId, payload }),
  };
}

it.runIf(process.platform === 'win32')('uses real Windows effect-key custody for signed single-use approval and a durable restart receipt', async () => {
  const x = await nativeFixture();
  await x.command('operation.approve', x.thread.id, { operationId: x.operation.id, revision: 1 });
  await vi.waitFor(async () => expect(await x.effects()).toEqual([x.operation.id]));
  await vi.waitFor(() => expect(x.store.get('operation', x.operation.id)).toMatchObject({ status: 'succeeded' }));

  const approval = x.store.all('approval', x.thread.id).find(value => value.operationId === x.operation.id);
  expect(approval.remainingUses).toBe(0);
  verifyGrant(x.custody.authenticator, approval);
  const effect = x.service.effects.get(invocationId(x.operation));
  expect(effect).toMatchObject({
    state: 'SUCCEEDED', toolId: 'operation:integration.fixture.external.write', approvalId: approval.approvalId,
    owner: { threadId: x.thread.id, runId: null, epoch: 1 },
    outcome: { value: { completed: x.operation.id, externalEffects: 1 } },
  });
  expect(effect.transitions.map(row => row.to)).toEqual(['PREPARED', 'DISPATCHED', 'SUCCEEDED']);

  let restartedMarkRunning = 0;
  const currentAfterDelivery = x.store.get('thread', x.thread.id);
  expect(currentAfterDelivery.epoch).not.toBe(x.thread.epoch);
  expect(() => x.service.effects.admitOperationDispatch(x.operation, currentAfterDelivery, () => { restartedMarkRunning++; }))
    .toThrowError(/receipt belongs to another action or owner/);
  const duplicate = x.service.effects.admitOperationDispatch(x.operation, x.thread, () => { restartedMarkRunning++; });
  expect(duplicate).toMatchObject({ state: 'SUCCEEDED' });
  expect(restartedMarkRunning).toBe(0);
  expect(await x.effects()).toEqual([x.operation.id]);

  await x.stop();

  const reopenedStore = new Store(x.root);
  const reopenedCustody = await openEffectKey(x.root);
  const reopenedService = new Service(reopenedStore, runtime(), {
    toolEffectFlags: flags,
    toolEffectAuthenticator: reopenedCustody.authenticator,
    hostOperationExecutors: { 'integration.fixture.external.write': async () => { throw Error('restart must not redispatch'); } },
  });
  try {
    const recoveredEffect = reopenedService.effects.get(invocationId(x.operation));
    expect(recoveredEffect).toMatchObject({ state: 'SUCCEEDED', outcome: { value: { completed: x.operation.id, externalEffects: 1 } } });
    const recoveredApproval = reopenedService.effects.approvalFor(x.operation.id);
    expect(recoveredApproval.remainingUses).toBe(0);
    verifyGrant(reopenedCustody.authenticator, recoveredApproval);
    expect(await x.effects()).toEqual([x.operation.id]);
  } finally {
    await reopenedService.dispose();
    await reopenedCustody.close();
    reopenedStore.close();
  }
});

it.runIf(process.platform === 'win32')('denies forged and stale native grants before dispatch', async () => {
  const x = await nativeFixture();
  const issue = operation => {
    const approved = { ...operation, approved: true };
    x.store.internal('fixture.issue', x.thread.id, () => {
      x.store.put('operation', operation.id, x.thread.id, approved);
      const approval = x.service.effects.issueApproval(approved, x.thread);
      x.store.put('approval', approval.approvalId, x.thread.id, approval);
    });
    return x.store.all('approval', x.thread.id).find(value => value.operationId === operation.id);
  };

  const forgedOperation = { ...x.operation, id: 'forged-native-action' };
  x.store.internal('fixture.forged-operation', x.thread.id, () => x.store.put('operation', forgedOperation.id, x.thread.id, forgedOperation));
  const forged = issue(forgedOperation);
  x.store.internal('fixture.forged-grant', x.thread.id, () => x.store.put('approval', forged.approvalId, x.thread.id, {
    ...forged,
    hostAuthenticator: { ...forged.hostAuthenticator, tag: 'v1:' + forged.hostAuthenticator.keyId + ':' + '0'.repeat(64) },
  }));
  await expect(x.service.dispatchOperation(forgedOperation.id)).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
  expect(x.service.effects.get(invocationId(forgedOperation))).toBeNull();
  expect(await x.effects()).toEqual([]);

  const staleOperation = { ...x.operation, id: 'stale-native-action' };
  x.store.internal('fixture.stale-operation', x.thread.id, () => x.store.put('operation', staleOperation.id, x.thread.id, staleOperation));
  issue(staleOperation);
  const drifted = { ...staleOperation, approved: true, args: { target: 'changed-after-approval' } };
  x.store.internal('fixture.stale-drift', x.thread.id, () => x.store.put('operation', staleOperation.id, x.thread.id, drifted));
  await expect(x.service.dispatchOperation(staleOperation.id)).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
  expect(x.service.effects.get(invocationId(staleOperation))).toBeNull();
  expect(await x.effects()).toEqual([]);
});

it.runIf(process.platform === 'win32')('live revocation prevents new admission and late publication while retaining the counted native effect', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-authority-cancel-'));
  const store = new Store(root);
  const initialized = await initializeEffectKey(root);
  await initialized.close();
  const custody = await openEffectKey(root);
  let callbacks, startedInput;
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const runtimeAdapter = {
    configure: value => { callbacks = value; },
    models: async () => [{ id: 'test/model', provider: 'test', name: 'Test' }],
    start: async input => { startedInput = input; },
    followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {},
  };
  const externalPath = join(root, 'external-effects.txt');
  const domain = await import('../packages/capabilities/index.ts');
  const spy = vi.spyOn(domain, 'executeDomainOperation').mockImplementation(async (operation, context) => {
    await appendFile(externalPath, operation.id + '\n');
    context.progress('Submitted before revocation', { completed: 0, total: 1 });
    entered.resolve();
    await release.promise;
    context.progress('Late executor completion', { completed: 1, total: 1 });
    return { completed: operation.id, externalEffects: 1 };
  });
  const service = new Service(store, runtimeAdapter, {
    toolEffectFlags: flags,
    toolEffectAuthenticator: custody.authenticator,
  });
  cleanups.push(async () => {
    release.resolve();
    spy.mockRestore();
    await service.dispose().catch(() => {});
    await custody.close().catch(() => {});
    store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  try {
    const command = (type, threadId, payload = {}) => service.command({ id: crypto.randomUUID(), type, threadId, payload });
    const thread = (await command('thread.create')).result;
    await command('message.send', thread.id, { content: 'Run the approved native fixture action', modelId: 'test/model' });
    await service.deliverOutbox(thread.id);
    expect(startedInput).toBeDefined();
    const operation = {
      id: 'native-cancelled-write', threadId: thread.id, revision: 1, kind: 'fixture.external.write',
      description: 'Observe a counted native effect', args: {}, resourceIds: [], preconditions: {},
      status: 'prepared', approved: false, createdAt: new Date().toISOString(),
    };
    store.internal('fixture.native-cancel-operation', thread.id, () => store.put('operation', operation.id, thread.id, operation));
    await command('operation.approve', thread.id, { operationId: operation.id, revision: 1 });
    await entered.promise;
    expect((await readFile(externalPath, 'utf8')).split('\n').filter(Boolean)).toEqual([operation.id]);
    const blockedOperation = {
      id: 'native-cancelled-new-admission', threadId: thread.id, revision: 1, kind: 'fixture.external.write',
      description: 'A pre-cancel approval must not admit after revocation', args: {}, resourceIds: [], preconditions: {},
      status: 'prepared', approved: true, createdAt: new Date().toISOString(),
    };
    const ownerBeforeStop = store.get('thread', thread.id);
    store.internal('fixture.native-cancel-preadmission', thread.id, () => {
      store.put('operation', blockedOperation.id, thread.id, blockedOperation);
      const approval = service.effects.issueApproval(blockedOperation, ownerBeforeStop);
      store.put('approval', approval.approvalId, thread.id, approval);
    });
    await command('run.stop', thread.id);
    release.resolve();
    await vi.waitFor(() => expect(service.effects.get(invocationId(operation))).toMatchObject({ state: 'SUCCEEDED' }));
    expect(service.effects.get(invocationId(operation))).toMatchObject({
      owner: { threadId: thread.id, runId: startedInput.runId, epoch: startedInput.epoch },
      outcome: { value: { completed: operation.id, externalEffects: 1 } },
    });
    expect(store.all('message', thread.id).filter(message => message.content === 'Late executor completion')).toEqual([]);
    expect((await readFile(externalPath, 'utf8')).split('\n').filter(Boolean)).toEqual([operation.id]);
    expect(store.all('approval', thread.id).find(value => value.operationId === operation.id).remainingUses).toBe(0);
    expect(store.get('thread', thread.id)).toMatchObject({ runId: null, status: 'stopped', epoch: startedInput.epoch + 1 });
    await expect(service.dispatchOperation(blockedOperation.id)).rejects.toMatchObject({ code: 'CANCELLED_RUN' });
    expect(service.effects.get(invocationId(blockedOperation))).toBeNull();
    expect(store.all('approval', thread.id).find(value => value.operationId === blockedOperation.id).remainingUses).toBe(1);
    expect((await readFile(externalPath, 'utf8')).split('\n').filter(Boolean)).toEqual([operation.id]);
  } finally {
    release.resolve();
  }
});
