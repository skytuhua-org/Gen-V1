import { afterEach, describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolEffectRecord } from '../packages/contracts/tool-effects.ts';
import { Store } from '../packages/storage/store.ts';
import { ToolEffectReadModels } from '../packages/core/tool-effect-read-models.ts';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const stop of cleanup.splice(0)) stop(); });
function fixture(count = 2) {
  const root = mkdtempSync(join(tmpdir(), 'tool-snapshot-'));
  const store = new Store(root), reader = new ToolEffectReadModels(store);
  cleanup.push(() => { reader.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const thread = { id: 't1', accountId: 'a1', projectId: 'p1', workspaceId: 'w1' };
  store.internal('fixture.thread', thread.id, () => store.put('thread', thread.id, thread.id, thread));
  const add = (id: string) => {
    const effect: ToolEffectRecord = {
      effectId: `eff-${id}`, invocationId: id, attemptId: 1, parentInvocationId: null,
      owner: { threadId: 't1', runId: 'run1', epoch: 1, accountBinding: 'a1', projectId: 'p1', workspaceId: 'w1' },
      threadId: 't1', toolId: 'fixture.read', definitionDigest: 'a'.repeat(64), privateArgumentCommitment: 'b'.repeat(64),
      publicRedactedSummary: id, targetPreconditions: [], approvalId: null, state: 'DISPATCHED', providerReceiptRef: null,
      createdAt: '2026-11-17T00:00:00Z', updatedAt: '2026-11-17T00:00:00Z', transitions: [],
    };
    store.internal('toolEffect.admitted', 't1', () => {
      store.put('toolEffect', id, 't1', effect);
      return { invocationId: id, state: effect.state };
    });
    return effect;
  };
  const update = (id: string, patch: Partial<ToolEffectRecord>, type = 'toolEffect.settled') => {
    const current = store.get<ToolEffectRecord>('toolEffect', id)!;
    store.internal(type, 't1', () => {
      store.put('toolEffect', id, 't1', { ...current, ...patch });
      return { invocationId: id, state: patch.state ?? current.state };
    });
  };
  for (let i = 1; i <= count; i++) add(`i${i}`);
  const context = reader.context({ threadId: 't1' });
  const read = () => reader.observations({ threadId: 't1', scopeKey: context.scopeKey, invocationId: 'i1' });
  return { store, reader, thread, context, add, update, read };
}
const resync = { code: 'RESYNC_REQUIRED' };

describe('tool effect immutable read snapshots', () => {
  it('does not replace a captured pending effect with a future settlement', () => {
    const x = fixture();
    x.update('i2', { state: 'SUCCEEDED', outcome: { value: 'future-only' } });
    const detail = x.reader.observations({ threadId: 't1', scopeKey: x.context.scopeKey, invocationId: 'i2' });
    assert.equal(detail.effect.state, 'DISPATCHED');
    assert.equal(detail.effect.outcome, undefined);
    assert.equal(detail.freshness, 'STALE');
    const fresh = x.reader.context({ threadId: 't1' });
    assert.equal(x.reader.observations({ threadId: 't1', scopeKey: fresh.scopeKey, invocationId: 'i2' }).effect.state, 'SUCCEEDED');
  });
  it('keeps an empty captured view empty when new effects arrive', () => {
    const x = fixture(0); x.add('late');
    assert.throws(() => x.reader.observations({ threadId: 't1', scopeKey: x.context.scopeKey, invocationId: 'late' }), { code: 'NOT_FOUND' });
  });
  it('does not expose mutable references into the saved snapshot', () => {
    const x = fixture(1), first = x.read();
    first.effect.publicRedactedSummary = 'caller changed it';
    first.effect.owner.workspaceId = 'caller-workspace';
    assert.equal(x.read().effect.publicRedactedSummary, 'i1');
    assert.equal(x.read().effect.owner.workspaceId, 'w1');
  });
  it('still revokes a view after its owner moves to another account', () => {
    const x = fixture();
    x.store.internal('fixture.move', 't1', () => x.store.put('thread', 't1', 't1', { ...x.thread, accountId: 'other' }));
    assert.throws(() => x.read(), resync);
  });
  it('still excludes a receipt whose current owner no longer matches the scope', () => {
    const x = fixture(1), current = x.store.get<ToolEffectRecord>('toolEffect', 'i1')!;
    x.update('i1', { owner: { ...current.owner, accountBinding: 'other' } });
    assert.throws(() => x.reader.observations({ threadId: 't1', scopeKey: x.context.scopeKey, invocationId: 'i1' }), { code: 'NOT_FOUND' });
  });
  it('pins approval metadata without turning a historical approval into current authority', () => {
    const x = fixture(1);
    const owner = x.store.get<ToolEffectRecord>('toolEffect', 'i1')!.owner;
    const approval = { approvalId: 'ap1', operationId: 'op1', actionCommitment: 'c'.repeat(64), owner,
      targetPreconditions: [], issuedAt: '2026-11-17T00:00:00Z', expiresAt: '2026-11-17T00:15:00Z',
      remainingUses: 1, issuer: 'authenticated_user' };
    x.store.internal('fixture.approval', 't1', () => x.store.put('approval', 'ap1', 't1', approval));
    x.update('i1', { approvalId: 'ap1' });
    const captured = x.reader.context({ threadId: 't1' });
    x.store.internal('fixture.consume', 't1', () => x.store.put('approval', 'ap1', 't1', { ...approval, remainingUses: 0 }));
    const old = x.reader.observations({ threadId: 't1', scopeKey: captured.scopeKey, invocationId: 'i1' });
    assert.equal(old.approval?.remainingUses, 1);
    assert.equal(old.freshness, 'STALE');
    const fresh = x.reader.context({ threadId: 't1' });
    assert.equal(x.reader.observations({ threadId: 't1', scopeKey: fresh.scopeKey, invocationId: 'i1' }).approval?.remainingUses, 0);
  });
  it('does not release a captured approval after its current owner binding changes', () => {
    const x = fixture(1), owner = x.store.get<ToolEffectRecord>('toolEffect', 'i1')!.owner;
    const approval = { approvalId: 'ap1', operationId: 'op1', actionCommitment: 'c'.repeat(64), owner,
      targetPreconditions: [], issuedAt: '', expiresAt: '', remainingUses: 0, issuer: 'authenticated_user' };
    x.store.internal('fixture.approval', 't1', () => x.store.put('approval', 'ap1', 't1', approval));
    x.update('i1', { approvalId: 'ap1' });
    const captured = x.reader.context({ threadId: 't1' });
    x.store.internal('fixture.moveApproval', 't1', () => x.store.put('approval', 'ap1', 't1', { ...approval, owner: { ...owner, accountBinding: 'other' } }));
    assert.equal(x.reader.observations({ threadId: 't1', scopeKey: captured.scopeKey, invocationId: 'i1' }).approval, null);
  });
  it('refuses an oversized snapshot explicitly instead of publishing a partial cut', () => {
    const x = fixture(1);
    x.update('i1', { outcome: { value: 'x'.repeat(16 * 1024 * 1024) } });
    assert.throws(() => x.reader.context({ threadId: 't1' }), { code: 'LEDGER_SNAPSHOT_LIMIT' });
    assert.equal(x.read().effect.outcome, undefined);
  });
  it.each(['event payload', 'effect body'])('fails closed with a controlled error for malformed durable JSON: %s', target => {
    const x = fixture(1);
    if (target === 'event payload') x.store.db.prepare("UPDATE events SET payload='{malformed' WHERE type LIKE 'toolEffect.%'").run();
    else x.store.db.prepare("UPDATE entities SET body='{malformed' WHERE kind='toolEffect' AND id='i1'").run();
    assert.throws(() => x.reader.context({ threadId: 't1' }), { code: 'TOOL_AUTHORITY_STORE_INVALID' });
  });
  it('expires evicted scopes and all scopes after dispose', () => {
    const x = fixture(1);
    for (let i = 0; i < 512; i++) x.reader.context({ threadId: 't1' });
    assert.throws(() => x.read(), resync);
    const fresh = x.reader.context({ threadId: 't1' });
    x.reader.dispose();
    assert.throws(() => x.reader.observations({ threadId: 't1', scopeKey: fresh.scopeKey, invocationId: 'i1' }), resync);
  });

});
