import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Operation, Thread } from '../packages/contracts/index.ts';
import { Store } from '../packages/storage/store.ts';
import { ServiceMemory, type ServiceMemoryHost } from '../packages/core/service-memory.ts';

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'service-memory-owner-'));
  const store = new Store(join(root, 'profile'));
  cleanups.push(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const stamp = '2026-12-07T00:00:00.000Z';
  const thread: Thread = {
    id: 'thread-a', title: 'Learning source', projectName: null, createdAt: stamp, updatedAt: stamp,
    status: 'ready', epoch: 1, runId: null, modelId: 'openai/test', accountId: null, sessionPath: null,
  };
  store.internal('fixture.thread', thread.id, () => {
    store.put('thread', thread.id, thread.id, thread);
    store.put('message', 'message-a', thread.id, { id: 'message-a', threadId: thread.id, role: 'assistant', content: 'Completed the requested work.', createdAt: stamp, runId: 'run-a' });
  });
  const start = vi.fn(async () => true);
  const host: ServiceMemoryHost = {
    store,
    sourceWorkbench: {} as ServiceMemoryHost['sourceWorkbench'],
    learning: { busy: false, start } as unknown as ServiceMemoryHost['learning'],
    learningCalls: new Map(),
    isClosed: () => false,
    isClosing: () => false,
    reviewing: () => false,
    cancelReview: async () => {},
    preferences: () => ({ learningEnabled: true, skillCurator: true }) as ReturnType<ServiceMemoryHost['preferences']>,
    lastActivity: () => 0,
    markActivity: () => {},
    learningSupported: () => true,
    predictionMutations: () => 0,
    hasGate: () => false,
    source: () => undefined,
    background: () => {},
    prepareRequest: async () => { throw new Error('unused'); },
    getPreparation: () => { throw new Error('unused'); },
    releaseRequest: () => {},
  };
  return { store, thread, start, memory: new ServiceMemory(host, {}) };
}

it('uses validated durable thread owner evidence before idle learning admission', async () => {
  const x = fixture();
  await expect(x.memory.reviewAfter({ threadId: x.thread.id, runId: 'run-a', epoch: 1 }, true)).resolves.toBe(true);
  expect(x.start).toHaveBeenCalledOnce();
  x.start.mockClear();

  x.store.internal('fixture.corrupt-owner', x.thread.id, () => x.store.put('thread', x.thread.id, x.thread.id, { ...x.thread, epoch: '1' }));
  await expect(x.memory.reviewAfter({ threadId: x.thread.id, runId: 'run-a', epoch: 1 }, true)).rejects.toMatchObject({ code: 'EXECUTION_CONTEXT_STORE_INVALID' });
  expect(x.start).not.toHaveBeenCalled();
});

it('rejects custody-inconsistent durable thread owner evidence before idle learning admission', async () => {
  const x = fixture();
  x.store.internal('fixture.miscustodied-owner', x.thread.id, () => x.store.put('thread', x.thread.id, 'foreign-thread', x.thread));
  await expect(x.memory.reviewAfter({ threadId: x.thread.id, runId: 'run-a', epoch: 1 }, true)).rejects.toMatchObject({ code: 'EXECUTION_CONTEXT_STORE_INVALID' });
  expect(x.start).not.toHaveBeenCalled();
});

it('uses validated stored thread evidence before idle curation admission', () => {
  const valid = fixture();
  expect(() => valid.memory.curateIdle()).not.toThrow();
  expect(valid.store.get<{ lastCuratedAt?: string }>('learningStatus', 'global')?.lastCuratedAt).toEqual(expect.any(String));

  const corrupt = fixture();
  corrupt.store.internal('fixture.corrupt-idle-scan', corrupt.thread.id, () => corrupt.store.put('thread', corrupt.thread.id, corrupt.thread.id, { ...corrupt.thread, epoch: '1' }));
  expect(() => corrupt.memory.curateIdle()).not.toThrow();
  expect(corrupt.store.get<{ lastCuratedAt?: string }>('learningStatus', 'global')?.lastCuratedAt).toBeUndefined();
});

it('validates operation and outbox admission evidence before idle learning admission', async () => {
  const operationCase = fixture();
  const operation: Operation = {
    id: 'operation-a', threadId: operationCase.thread.id, revision: 1, kind: 'repository.test', description: 'fixture', args: {}, resourceIds: [], preconditions: {},
    status: 'prepared', approved: false, createdAt: '2026-12-07T00:00:00.000Z',
  };
  operationCase.store.internal('fixture.corrupt-operation', operationCase.thread.id, () => operationCase.store.put('operation', operation.id, operationCase.thread.id, { ...operation, status: 7 }));
  await expect(operationCase.memory.reviewAfter({ threadId: operationCase.thread.id, runId: 'run-a', epoch: 1 }, true)).rejects.toMatchObject({ code: 'EXECUTION_CONTEXT_STORE_INVALID' });
  expect(operationCase.start).not.toHaveBeenCalled();

  const outboxCase = fixture();
  outboxCase.store.internal('fixture.corrupt-outbox', outboxCase.thread.id, () => outboxCase.store.put('outbox', 'outbox-a', outboxCase.thread.id, { threadId: outboxCase.thread.id, status: 'handled' }));
  await expect(outboxCase.memory.reviewAfter({ threadId: outboxCase.thread.id, runId: 'run-a', epoch: 1 }, true)).rejects.toMatchObject({ code: 'MEMORY_AUXILIARY_STORE_INVALID' });
  expect(outboxCase.start).not.toHaveBeenCalled();
});

it('rejects custody-inconsistent message evidence before idle learning admission', async () => {
  const x = fixture();
  x.store.internal('fixture.miscustodied-message', x.thread.id, () => x.store.put('message', 'message-a', x.thread.id, {
    id: 'message-a', threadId: 'foreign-thread', role: 'assistant', content: 'Completed the requested work.', createdAt: '2026-12-07T00:00:00.000Z', runId: 'run-a',
  }));
  await expect(x.memory.reviewAfter({ threadId: x.thread.id, runId: 'run-a', epoch: 1 }, true)).rejects.toMatchObject({ code: 'MEMORY_ADMISSION_STORE_INVALID' });
  expect(x.start).not.toHaveBeenCalled();
});
