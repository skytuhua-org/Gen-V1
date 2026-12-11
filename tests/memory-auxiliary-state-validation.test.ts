import { expect, it } from 'vitest';
import { memoryFixture } from './project-memory-fixture.ts';
import { digest } from '../packages/storage/store.ts';
import { MemoryConsolidator } from '../packages/core/memory-consolidation.ts';
import { MemoryExtractionCoordinator } from '../packages/core/memory-extraction.ts';
import { ProjectMemoryHost } from '../packages/core/project-memory-host.ts';
import { storedMemoryAuxiliaryUsage } from '../packages/core/memory-state.ts';

const fixture = memoryFixture;
const stamp = '2026-11-15T12:00:00.000Z';
const scopeOf = (access: Awaited<ReturnType<typeof memoryFixture>>['access']) => ({ profileId: access.profileId, projectId: access.projectId, projectIdentity: access.projectIdentity, accountId: access.accountId });

function receipt(f: Awaited<ReturnType<typeof memoryFixture>>, itemId: string, revision: number) {
  return {
    ...f.access, runId: 'run-1', epoch: 1, inputId: 'input-1', requestId: 'request-1', contextGeneration: 1,
    recall: { requestId: 'request-1', projectIdentity: f.access.projectIdentity, contextGeneration: 1, queryDigest: 'c'.repeat(64), candidateIds: [itemId], selectedRevisions: [{ itemId, revision }], scores: [], exclusions: [], budgetBytes: 4096, producedAt: stamp, status: 'COMPLETE' },
    injectedBytes: 10, latencyMs: 1, expiresAt: '2026-11-15T13:00:00.000Z', accepted: true,
  };
}

it('rejects malformed prepared-memory receipts before captured recall reuse', async () => {
  const f = await fixture(), item = f.accept(), host = new ProjectMemoryHost(f.store, { memory: f.memory }), body = receipt(f, item.id, item.revision);
  f.store.internal('fixture.receipt', 'thread', () => f.store.put('projectMemoryPreparedReceipt', 'request-1', 'thread', body));
  expect(await host.latest('project', 'thread')).toMatchObject({ requestId: 'request-1', phase: 'CAPTURED' });
  f.store.internal('fixture.corrupt-receipt', 'thread', () => f.store.put('projectMemoryPreparedReceipt', 'request-1', 'thread', { ...body, requestId: 'other-request' }));
  await expect(host.latest('project', 'thread')).rejects.toMatchObject({ code: 'MEMORY_AUXILIARY_STORE_INVALID' });
  await host.dispose();
});

it.each(['{malformed', 'null'])('rejects invalid prepared-memory receipt JSON before captured recall reuse: %s', async body => {
  const f = await fixture(), item = f.accept(), host = new ProjectMemoryHost(f.store, { memory: f.memory });
  f.store.internal('fixture.receipt', 'thread', () => f.store.put('projectMemoryPreparedReceipt', 'request-1', 'thread', receipt(f, item.id, item.revision)));
  f.store.db.prepare('UPDATE entities SET body=? WHERE kind=? AND id=?').run(body, 'projectMemoryPreparedReceipt', 'request-1');
  await expect(host.latest('project', 'thread')).rejects.toMatchObject({ code: 'MEMORY_AUXILIARY_STORE_INVALID' });
  await host.dispose();
});

it('rejects malformed memory revisions before captured recall reuse', async () => {
  const f = await fixture(), item = f.accept(), host = new ProjectMemoryHost(f.store, { memory: f.memory });
  f.store.internal('fixture.receipt', 'thread', () => f.store.put('projectMemoryPreparedReceipt', 'request-1', 'thread', receipt(f, item.id, item.revision)));
  const key = `${item.id}@${item.revision}`, row = f.store.get<Record<string, unknown>>('projectMemoryRevision', key)!;
  f.store.internal('fixture.corrupt-revision', null, () => f.store.put('projectMemoryRevision', key, null, { ...row, profileId: 7 }));
  await expect(host.latest('project', 'thread')).rejects.toMatchObject({ code: 'MEMORY_AUXILIARY_STORE_INVALID' });
  await host.dispose();
});

it('treats legacy derived-index rows as recompute input but rejects malformed lease state', async () => {
  const f = await fixture(), item = f.accept(), consolidator = new MemoryConsolidator(f.store, { snapshot: access => f.memory.consolidationSnapshot(access) });
  expect(await consolidator.consolidate(f.access)).toMatchObject({ status: 'UPDATED' });
  const key = digest(scopeOf(f.access)), indexId = 'memory-index:' + key;
  const current = f.store.get<Record<string, unknown>>('projectMemoryDerived', indexId)!;
  f.store.internal('fixture.legacy-derived', null, () => f.store.put('projectMemoryDerived', indexId, null, { id: indexId, projectIdentity: f.access.projectIdentity, accountId: f.access.accountId, refs: [{ itemId: item.id, revision: item.revision }], valid: true }));
  expect(await consolidator.consolidate(f.access)).toMatchObject({ status: 'UPDATED', index: { id: indexId } });
  expect(f.store.get('projectMemoryDerived', indexId)).toMatchObject({ inputDigest: (current as { inputDigest?: string }).inputDigest });

  f.accept('Another durable decision');
  const leaseId = 'memory-consolidation:' + key;
  f.store.internal('fixture.bad-lease', null, () => f.store.put('projectMemoryLease', leaseId, null, { id: leaseId, expiresAt: Date.now() + 1000 }));
  await expect(consolidator.consolidate(f.access)).rejects.toMatchObject({ code: 'MEMORY_AUXILIARY_STORE_INVALID' });
});

it('round-trips provider cache usage through durable auxiliary validation', async () => {
  const f = await fixture();
  for (const cache of [
    { suffix: 'integer', cacheReadTokens: 24, cacheWriteTokens: 6 },
    { suffix: 'unknown', cacheReadTokens: null, cacheWriteTokens: null },
  ]) {
    const id = 'memory-usage-cache-roundtrip-' + cache.suffix;
    const row = {
      id, phase: 'EXTRACTION' as const, profileId: f.access.profileId, projectId: f.access.projectId, projectIdentity: f.access.projectIdentity, accountId: f.access.accountId,
      status: 'PUBLISHED', settled: true, startedAt: stamp, finishedAt: stamp,
      usage: { modelCalls: 1, inputBytes: 128, outputBytes: 64, inputTokens: 40, outputTokens: 12, cacheReadTokens: cache.cacheReadTokens, cacheWriteTokens: cache.cacheWriteTokens, cost: 0.002 },
    };
    f.store.internal('fixture.usage-cache-roundtrip-' + cache.suffix, null, () => f.store.put('projectMemoryAuxiliaryUsage', id, null, row));
    expect(storedMemoryAuxiliaryUsage(f.store, id)).toEqual(row);
  }
  const legacyId = 'memory-usage-cache-roundtrip-legacy';
  const legacyRow = {
    id: legacyId, phase: 'EXTRACTION' as const, profileId: f.access.profileId, projectId: f.access.projectId, projectIdentity: f.access.projectIdentity, accountId: f.access.accountId,
    status: 'PUBLISHED', settled: true, startedAt: stamp, finishedAt: stamp,
    usage: { modelCalls: 1, inputBytes: 128, outputBytes: 64, inputTokens: 40, outputTokens: 12, cost: 0.002 },
  };
  f.store.internal('fixture.usage-cache-roundtrip-legacy', null, () => f.store.put('projectMemoryAuxiliaryUsage', legacyId, null, legacyRow));
  expect(storedMemoryAuxiliaryUsage(f.store, legacyId)).toEqual(legacyRow);
  const invalidId = 'memory-usage-cache-roundtrip-invalid';
  f.store.internal('fixture.usage-cache-roundtrip-invalid', null, () => f.store.put('projectMemoryAuxiliaryUsage', invalidId, null, { ...legacyRow, id: invalidId, usage: { ...legacyRow.usage, cacheReadTokens: 1.5, cacheWriteTokens: null } }));
  expect(() => storedMemoryAuxiliaryUsage(f.store, invalidId)).toThrow('Durable project-memory auxiliary state is invalid.');
});

it('rejects malformed source-thread rows before extraction ownership decisions', async () => {
  const f = await fixture();
  f.store.internal('fixture.corrupt-thread', 'thread', () => f.store.put('thread', 'thread', 'thread', { ...f.store.get<Record<string, unknown>>('thread', 'thread')!, modelId: 7 }));
  const coordinator = new MemoryExtractionCoordinator(f.store, f.memory, { factory: () => { throw new Error('factory must not run'); } });
  await expect(coordinator.extract({ access: f.access, source: { threadId: 'thread', runId: 'run-1', epoch: 1 }, modelId: 'model' })).rejects.toMatchObject({ code: 'MEMORY_AUXILIARY_STORE_INVALID' });
  await coordinator.dispose();
});
