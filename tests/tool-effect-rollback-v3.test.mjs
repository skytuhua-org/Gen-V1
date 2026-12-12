import { afterEach, expect, it, vi } from 'vitest';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Service } from '../packages/core/service.ts';
import { Store } from '../packages/storage/store.ts';
import { HarnessError } from '../packages/contracts/index.ts';
import { createEffectAuthenticator } from '../packages/core/host-effect-authenticator.ts';
import * as domain from '../packages/capabilities/index.ts';

const enabled = { 'audit.effectsV1': true, 'security.authorityV1': true };
const cleanups = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); vi.restoreAllMocks(); });
async function fixture(flags = enabled) {
  const root = await mkdtemp(join(tmpdir(), 'effect-rollback-')), output = join(root, 'effects.txt');
  const auth = createEffectAuthenticator(Buffer.alloc(32, 17), '00000000-0000-4000-8000-000000000017');
  let store = new Store(join(root, 'state')), service, release;
  const runtime = () => ({ configure() {}, models: async () => [{ id: 'test/model', provider: 'test', name: 'Test' }],
    start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} });
  const create = flags => new Service(store, runtime(), { toolEffectFlags: flags, toolEffectAuthenticator: auth });
  service = create(flags);
  const stop = async () => { const closing = service.dispose(); release?.(); release = undefined; await closing; };
  cleanups.push(async () => { await stop(); auth.revoke(); store.close(); await rm(root, { recursive: true, force: true }); });
  const command = (type, threadId, payload = {}) => service.command({ id: crypto.randomUUID(), type, threadId, payload });
  const thread = (await command('thread.create')).result;
  await command('message.send', thread.id, { content: 'Prepare owned effects', modelId: 'test/model' });
  await service.deliverOutbox(thread.id);
  // Only the external executor is controlled. Preparation, approval, queue,
  // durable admission, shutdown, Store reopen and recovery remain real.
  vi.spyOn(domain, 'executeDomainOperation').mockImplementation(async (operation, context) => {
    if (context.signal.aborted) throw new HarnessError('CANCELLED_RUN', 'Owned fixture stopped');
    await appendFile(output, operation.id + '\n'); return { completed: operation.id };
  });
  const prepare = label => {
    const owner = store.get('thread', thread.id), ctx = { threadId: thread.id, runId: owner.runId, epoch: owner.epoch };
    return service.context(thread.id, undefined, undefined, ctx).prepareOperation('fixture.external.write', { label }, [], {}, label);
  };
  return { auth, thread, command, prepare, get service() { return service; }, get store() { return store; },
    approve: operation => command('operation.approve', thread.id, { operationId: operation.id, revision: operation.revision }),
    hold: () => { service.operationQueue = new Promise(done => { release = done; }); },
    restart: async flags => { await stop(); store.close(); store = new Store(join(root, 'state')); service = create(flags); },
    effects: async () => { try { return (await readFile(output, 'utf8')).trim().split('\n').filter(Boolean); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; } },
  };
}
async function history() {
  const x = await fixture(), completed = x.prepare('Completed before rollback');
  await x.approve(completed); await x.service.dispatchOperation(completed.id);
  const consumed = x.store.all('approval').find(value => value.operationId === completed.id);
  expect(consumed.remainingUses).toBe(0); expect(await x.effects()).toEqual([completed.id]);
  const pending = x.prepare('Approved but never dispatched'); x.hold(); await x.approve(pending);
  const unspent = x.store.all('approval').find(value => value.operationId === pending.id);
  expect(unspent.remainingUses).toBe(1); expect(x.store.get('toolEffect', 'operation:' + pending.id + '@1')).toBeNull();
  return { x, completed, consumed, pending, unspent };
}

it.each([['both flags off', {}], ['authority off with audit retained', { 'audit.effectsV1': true }]])
  ('does not replay a protected pending write after restart with %s', async (_label, flags) => {
    const { x, completed, consumed, pending, unspent } = await history();
    const original = x.store.get('toolEffect', 'operation:' + completed.id + '@1');
    await x.restart(flags); await x.service.recover();
    expect(x.store.snapshot().operations.find(value => value.id === pending.id)).toMatchObject({ approved: true, status: 'prepared' });
    await x.command('run.resume', x.thread.id, { modelId: 'test/model' }).catch(() => {});
    const refusal = await x.service.dispatchOperation(pending.id).then(value => ({ value }), error => ({ error }));
    expect(await x.effects()).toEqual([completed.id]);
    expect(refusal.error).toMatchObject({ code: 'EFFECT_ADMISSIONS_DISABLED' });
    expect(x.store.get('approval', consumed.approvalId)).toEqual(consumed);
    expect(x.store.get('approval', unspent.approvalId)).toEqual(unspent);
    expect(x.store.get('toolEffect', 'operation:' + completed.id + '@1')).toEqual(original);
    expect(x.store.get('toolEffect', 'operation:' + pending.id + '@1')).toBeNull();
  });

it('refuses a fresh approval command in a rolled-back protected profile', async () => {
  const { x, completed, pending, unspent } = await history(); await x.restart({}); x.hold();
  await expect(x.approve(pending)).rejects.toMatchObject({ code: 'EFFECT_ADMISSIONS_DISABLED' });
  expect(await x.effects()).toEqual([completed.id]); expect(x.store.get('approval', unspent.approvalId)).toEqual(unspent);
});

it('refuses new tool admissions after a protected Service is reopened with flags off', async () => {
  const x = await fixture(); await x.restart({});
  const current = x.store.get('thread', x.thread.id), ctx = { threadId: current.id, runId: current.runId, epoch: current.epoch };
  // The retained run still matches before recovery. Rollback cannot depend on
  // recovery happening first to prevent this real host tool from mutating data.
  await expect(x.service.tool({ name: 'task_memory', args: { action: 'save', key: 'forbidden', baseRevision: 0, content: 'Must remain absent' } }, ctx))
    .rejects.toMatchObject({ code: 'EFFECT_ADMISSIONS_DISABLED' });
  expect(x.store.all('taskMemory')).toEqual([]);
});

it('records an outstanding submitted effect as uncertain during flags-off recovery', async () => {
  const { x, completed, consumed, pending } = await history();
  const current = x.store.get('thread', x.thread.id), prepared = x.store.get('operation', pending.id);
  x.service.effects.admitOperationDispatch(prepared, current, () => x.store.put('operation', pending.id, pending.threadId, { ...prepared, status: 'running' }));
  const spent = x.store.all('approval').find(value => value.operationId === pending.id);
  expect(spent.remainingUses).toBe(0); await x.restart({}); await x.service.recover();
  expect(await x.effects()).toEqual([completed.id]);
  expect(x.store.get('toolEffect', 'operation:' + pending.id + '@1').state).toBe('UNKNOWN_EXTERNAL_OUTCOME');
  expect(x.store.get('operation', pending.id).status).toBe('unknown');
  expect(x.store.get('approval', consumed.approvalId)).toEqual(consumed); expect(x.store.get('approval', spent.approvalId)).toEqual(spent);
});

it('keeps genuine never-enabled legacy profiles able to dispatch their existing operations', async () => {
  const x = await fixture({}), operation = x.prepare('Legacy control');
  await x.approve(operation); await x.service.dispatchOperation(operation.id);
  expect(await x.effects()).toEqual([operation.id]); expect(x.store.all('approval')).toEqual([]); expect(x.store.all('toolEffect')).toEqual([]);
});

it('can resume protected admission with a fresh signed review after the required flags return', async () => {
  const { x, completed, consumed, pending } = await history();
  await x.restart({}); await x.service.recover(); await x.restart(enabled); await x.service.recover();
  await x.command('run.resume', x.thread.id, { modelId: 'test/model' });
  await expect(x.service.dispatchOperation(pending.id)).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
  await x.approve(pending); await x.service.dispatchOperation(pending.id);
  expect(await x.effects()).toEqual([completed.id, pending.id]); expect(x.store.get('approval', consumed.approvalId)).toEqual(consumed);
});

it('recognizes protected history written before the durable rollback policy existed', async () => {
  const { x, completed, pending } = await history();
  x.store.internal('fixture.old-profile', null, () => x.store.remove('toolEffectAdmissionPolicy', 'global'));
  await x.restart({});
  await expect(x.service.dispatchOperation(pending.id)).rejects.toMatchObject({ code: 'EFFECT_ADMISSIONS_DISABLED' });
  expect(await x.effects()).toEqual([completed.id]);
});

it.each([null, { version: 2, mode: 'AUTHENTICATED' }])('does not overwrite or accept malformed retained admission policy %#', async policy => {
  const x = await fixture();
  x.store.internal('fixture.invalid-policy', null, () => x.store.put('toolEffectAdmissionPolicy', 'global', null, policy));
  await x.restart(enabled);
  expect(() => x.prepare('Must not prepare')).toThrowError(/admissions.*disabled/i);
  expect(x.store.get('toolEffectAdmissionPolicy', 'global')).toEqual(policy);
});

// Signed, synthetic durability cut: the Operation commit is durable but the
// associated effect is still DISPATCHED. Real Store reopen and Service.recover
// must reconcile history before it revokes the interrupted thread owner.
it.each([
  { name: 'recorded success under the original owner', drift: 'none', status: 'succeeded', state: 'SUCCEEDED' },
  { name: 'recorded failure under the original owner', drift: 'none', status: 'failed', state: 'FAILED' },
  { name: 'recorded cancellation under the original owner', drift: 'none', status: 'cancelled', state: 'CANCELLED' },
  { name: 'recorded success after account drift', drift: 'account', status: 'succeeded', state: 'UNKNOWN_EXTERNAL_OUTCOME' },
  { name: 'recorded success after revoked signer custody', drift: 'revokedCustody', status: 'succeeded', state: 'UNKNOWN_EXTERNAL_OUTCOME' },
  { name: 'an unfinished external effect', drift: 'unfinished', status: 'running', state: 'UNKNOWN_EXTERNAL_OUTCOME' },
])('keeps original custody through Service restart for $name', async ({ drift, status, state }) => {
  const x = await fixture();
  x.store.internal('fixture.interrupted-owner', x.thread.id, () => {
    const existing = x.store.get('thread', x.thread.id);
    x.store.put('thread', existing.id, existing.id,
      { ...existing, runId: 'interrupted-host-run', epoch: existing.epoch + 2, status: 'working' });
  });
  const prepared = x.prepare('Synthetic durability boundary before effect settlement');
  const original = x.store.get('thread', x.thread.id);
  const approval = x.service.effects.issueApproval(prepared, original);
  x.store.internal('fixture.signed-approval', prepared.threadId, () =>
    x.store.put('approval', approval.approvalId, prepared.threadId, approval));
  const admitted = x.service.effects.admitOperationDispatch(prepared, original, () =>
    x.store.put('operation', prepared.id, prepared.threadId, { ...prepared, approved: true, status: 'running' }));
  expect(admitted?.state).toBe('DISPATCHED');
  expect(x.store.get('approval', approval.approvalId).remainingUses).toBe(0);
  x.store.internal('fixture.synthetic-commit-before-effect-settlement', prepared.threadId, () => {
    if (drift !== 'unfinished') x.store.put('operation', prepared.id, prepared.threadId, {
      ...prepared,
      approved: true,
      status,
      result: status === 'succeeded' ? { completed: true } : undefined,
      error: status === 'succeeded' ? undefined : `fixture ${status}`,
    });
    if (drift === 'account') x.store.put('thread', original.id, original.id,
      { ...original, accountId: 'different-account' });
  });
  const invocationId = 'operation:' + prepared.id + '@' + prepared.revision;
  const dispatch = x.store.get('toolEffect', invocationId);
  expect(dispatch.state).toBe('DISPATCHED');
  if (drift === 'revokedCustody') x.auth.revoke();
  await x.restart(enabled);
  await x.service.recover();
  const recovered = x.store.get('toolEffect', invocationId);
  expect(recovered.state).toBe(state);
  expect(recovered.owner).toEqual(dispatch.owner);
  expect(recovered.transitions.at(-1).note).toMatch(/host_restart/);
  const revoked = x.store.get('thread', original.id);
  expect(revoked.runId).toBeNull();
  expect(revoked.epoch).toBe(original.epoch + 1);
  expect(x.store.get('approval', approval.approvalId).remainingUses).toBe(0);
  if (drift === 'unfinished') expect(x.store.get('operation', prepared.id).status).toBe('unknown');
  // A repeated restart and recovery pass must be idempotent without re-dispatching.
  await x.restart(enabled);
  await x.service.recover();
  expect(x.store.get('toolEffect', invocationId)).toEqual(recovered);
  expect(x.store.get('approval', approval.approvalId).remainingUses).toBe(0);
  // No real external executor runs in this synthetic durability-cut test.
  expect(await x.effects()).toEqual([]);
});

it('preserves consumed approvals and keeps admissions disabled across repeated flags-off rollbacks', async () => {
  const { x, completed, consumed, pending, unspent } = await history();
  for (let pass = 0; pass < 2; pass++) {
    await x.restart({});
    await x.service.recover();
    expect(x.store.get('approval', consumed.approvalId)).toEqual(consumed);
    expect(x.store.get('approval', unspent.approvalId)).toEqual(unspent);
    await expect(x.service.dispatchOperation(pending.id)).rejects.toMatchObject({ code: 'EFFECT_ADMISSIONS_DISABLED' });
  }
  expect(await x.effects()).toEqual([completed.id]);
});

it('keeps committed history separate from an approved prepared restart after interruption', async () => {
  const x = await fixture();
  x.store.internal('fixture.interrupted-owner-combined', x.thread.id, () => {
    const existing = x.store.get('thread', x.thread.id);
    x.store.put('thread', existing.id, existing.id,
      { ...existing, runId: 'interrupted-host-run', epoch: existing.epoch + 2, status: 'working' });
  });
  const original = x.store.get('thread', x.thread.id);
  const committed = x.prepare('Committed before interrupted recovery');
  const committedApproval = x.service.effects.issueApproval(committed, original);
  x.store.internal('fixture.committed-approval', committed.threadId, () =>
    x.store.put('approval', committedApproval.approvalId, committed.threadId, committedApproval));
  const admitted = x.service.effects.admitOperationDispatch(committed, original, () =>
    x.store.put('operation', committed.id, committed.threadId, { ...committed, approved: true, status: 'running' }));
  expect(admitted?.state).toBe('DISPATCHED');
  x.store.internal('fixture.committed-before-effect-settlement', committed.threadId, () =>
    x.store.put('operation', committed.id, committed.threadId,
      { ...committed, approved: true, status: 'succeeded', result: { completed: true } }));

  const pending = x.prepare('Approved before crash but never dispatched');
  const pendingApproval = x.service.effects.issueApproval(pending, original);
  x.store.internal('fixture.pending-approval', pending.threadId, () => {
    x.store.put('approval', pendingApproval.approvalId, pending.threadId, pendingApproval);
    x.store.put('operation', pending.id, pending.threadId, { ...pending, approved: true });
  });
  const committedInvocationId = 'operation:' + committed.id + '@' + committed.revision;
  const pendingInvocationId = 'operation:' + pending.id + '@' + pending.revision;

  await x.restart(enabled);
  await x.service.recover();
  expect(x.store.get('toolEffect', committedInvocationId).state).toBe('SUCCEEDED');
  expect(x.store.get('toolEffect', committedInvocationId).owner).toEqual(admitted.owner);
  expect(x.store.get('outbox', 'operation-result:' + committed.id) ?? null).toBeNull();
  expect(x.store.get('operation', pending.id)).toMatchObject({ approved: true, status: 'prepared' });
  expect(x.store.get('toolEffect', pendingInvocationId) ?? null).toBeNull();
  expect(await x.effects()).toEqual([]);

  await x.command('run.resume', x.thread.id, { modelId: 'test/model' });
  await vi.waitFor(() => expect(x.store.get('operation', pending.id).approved).toBe(false), { timeout: 5000, interval: 25 });
  expect(x.store.get('operation', pending.id).status).toBe('prepared');
  expect(x.store.get('toolEffect', pendingInvocationId) ?? null).toBeNull();
  expect(x.store.get('approval', pendingApproval.approvalId).remainingUses).toBe(1);
  expect(await x.effects()).toEqual([]);

  await x.approve(x.store.get('operation', pending.id));
  await x.service.dispatchOperation(pending.id);
  expect(await x.effects()).toEqual([pending.id]);
});

it('retains authenticated admission when the authority flag still supplies the complete ledger path', async () => {
  const { x, completed, pending } = await history();
  await x.restart({ 'security.authorityV1': true }); await x.service.recover();
  await x.command('run.resume', x.thread.id, { modelId: 'test/model' });
  await x.approve(pending); await x.service.dispatchOperation(pending.id);
  expect(await x.effects()).toEqual([completed.id, pending.id]);
});
