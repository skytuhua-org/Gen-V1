import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store, compactionOwnerKey, type CompactionAttemptRecord } from '../packages/storage/store.ts';
import { OperationExecutionAdviceHost } from '../packages/core/operation-execution-advice.ts';
import { withApprovedProjectContext } from '../packages/core/approved-project-context.ts';
import { readCompactionModelRequests } from '../packages/core/compaction-model-requests.ts';
import { ServiceContextResults } from '../packages/core/service-context-results.ts';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags.ts';
import type { Operation, ResourceGrant, StartRun, Thread } from '../packages/contracts/index.ts';

const cleanup: (() => void)[] = [];
afterEach(() => {
  __setCapabilityFlagForTests('context.compilerV1', undefined);
  __setCapabilityFlagForTests('tools.deferredV1', undefined);
  for (const close of cleanup.splice(0).reverse()) close();
});
function state() {
  const root = mkdtempSync(join(tmpdir(), 'execution-state-')), store = new Store(join(root, 'profile'));
  cleanup.push(() => { if (store.db.isOpen) store.close(); rmSync(root, { recursive: true, force: true }); });
  return { root, store };
}
const thread: Thread = { id: 'thread', title: 'Thread', projectName: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', status: 'working', epoch: 1, runId: 'run', modelId: 'model', sessionPath: '/session', accountId: null };
const operation: Operation = { id: 'operation', threadId: 'thread', revision: 1, kind: 'repository.test', description: 'Run test', args: {}, resourceIds: [], preconditions: {}, status: 'prepared', approved: false, createdAt: '2026-01-01T00:00:00Z' };

it('rejects malformed operation owner state before execution advice use', () => {
  const { store } = state();
  store.internal('fixture', 'thread', () => { store.put('thread', 'thread', 'thread', thread); store.put('operation', 'operation', 'thread', operation); });
  const host = new OperationExecutionAdviceHost(store, { assertHostActive: () => {}, sourceCommitment: () => 'commitment' });
  expect(host.read({ threadId: 'thread', operationId: 'operation', operationRevision: 1 }).advice).toMatchObject({ state: 'UNAVAILABLE', reason: 'NOT_RECORDED' });
  store.internal('corrupt', 'thread', () => store.put('operation', 'operation', 'thread', { ...operation, approved: 'yes' }));
  expect(() => host.read({ threadId: 'thread', operationId: 'operation', operationRevision: 1 })).toThrow(expect.objectContaining({ code: 'EXECUTION_CONTEXT_STORE_INVALID' }));
});

it('rejects malformed resource grants before approved project-context admission', async () => {
  const { store } = state(), grant: ResourceGrant = { id: 'project', threadId: 'thread', kind: 'project', path: 'C:/project', label: 'Project', writable: false, createdAt: '2026-01-01T00:00:00Z' };
  store.internal('fixture', 'thread', () => { store.put('thread', 'thread', 'thread', thread); store.put('resource', 'project', 'thread', { ...grant, writable: undefined }); });
  const input: StartRun = { threadId: 'thread', runId: 'run', epoch: 1, prompt: 'run', modelId: 'model', sessionPath: '/session', inputId: 'input', resources: [grant] };
  await expect(withApprovedProjectContext(store, input, new AbortController().signal, async () => 'done')).rejects.toMatchObject({ code: 'EXECUTION_CONTEXT_STORE_INVALID' });
});

it('rejects malformed compaction admission rows before usage evidence reads', () => {
  const { store } = state(), ownerKey = compactionOwnerKey(thread, 'model', null);
  const binding = { generation: 1, modelId: 'model', accountId: null, workspaceId: 'thread:thread', instructionDigest: 'a'.repeat(64), toolRegistryDigest: 'b'.repeat(64), sourceCut: 'c'.repeat(64) };
  const attempt: CompactionAttemptRecord = { id: 'candidate', threadId: 'thread', ownerKey, metadata: { version: 1, candidateId: 'candidate', binding, summaryRef: null, sourceInterval: null, usageObservationRef: null }, candidate: { binding, retained: [], toolPairs: [], status: 'FAILED' }, verdict: 'FAILED' };
  store.command({ id: 'compact', type: 'run.compact', threadId: 'thread', payload: {} }, () => {
    store.put('thread', 'thread', 'thread', thread); store.put('compactionAttempt', 'candidate', 'thread', attempt);
    return { threadId: 'thread', runId: 'compaction:candidate', epoch: 1, accountId: null };
  });
  expect(readCompactionModelRequests(store, 'thread', 'candidate')).toEqual([]);
  store.internal('corrupt', 'thread', () => store.put('compactionAttempt', 'candidate', 'thread', { ...attempt, ownerKey: 7 }));
  expect(() => readCompactionModelRequests(store, 'thread', 'candidate')).toThrow(expect.objectContaining({ code: 'EXECUTION_CONTEXT_STORE_INVALID' }));
});

it('rejects malformed thread custody before background output authority decisions', async () => {
  const { store } = state();
  store.internal('fixture', 'thread', () => store.put('thread', 'thread', 'thread', { ...thread, epoch: 'corrupt' }));
  __setCapabilityFlagForTests('context.compilerV1', true);
  __setCapabilityFlagForTests('tools.deferredV1', true);
  const context = new ServiceContextResults({ store, hostToolRegistryDigest: 'tools', isClosed: () => false, binding: () => ({ accountId: null, bound: true }) });
  await expect(context.publishOutput({ workId: 'work', owner: { threadId: 'thread', runId: 'run', epoch: 1, projectId: null, workspaceId: null, accountBinding: null }, effectId: null, bytes: new Uint8Array(), startByte: 0, omittedBytes: 0 })).rejects.toMatchObject({ code: 'EXECUTION_CONTEXT_STORE_INVALID' });
  context.dispose();
});
