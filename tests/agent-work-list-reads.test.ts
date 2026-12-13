import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { registerAgentWorkRoutes } from '../apps/server/agent-work-routes.ts';
import {
  readServerAgentInputs,
  readServerDataRecordsByIds,
  readServerThreadsByIds,
  readServerWorkspaceBindingsByIds,
  readServerWorkspaceProjectsByIds,
} from '../apps/server/server-durable-state.ts';
import type { RuntimeAdapter } from '../packages/contracts/index.ts';
import { Service } from '../packages/core/service.ts';
import { Store } from '../packages/storage/store.ts';

const roots: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 5 })));
});

const AT = '2026-01-01T00:00:00Z';
const HEX = 'a'.repeat(64);
const noopRuntime: RuntimeAdapter = {
  configure() {},
  models: async () => [],
  start: async () => {},
  followUp: async () => {},
  cancel: async () => {},
  compact: async () => {},
  history: async () => [],
  dispose: async () => {},
};

async function createRouteFixture() {
  const root = await mkdtemp(join(tmpdir(), 'agent-work-list-reads-'));
  roots.push(root);
  const store = new Store(join(root, 'state'));
  const service = new Service(store, noopRuntime);
  const app = Fastify();
  registerAgentWorkRoutes(app, service);
  cleanups.push(async () => {
    await app.close();
    store.close();
  });
  return { store, service, app };
}

function seedTask(
  store: Store,
  taskId: string,
  counts: { works: number; inputs: number; messages: number },
) {
  store.internal('fixture.seed', taskId, () => {
    store.put('thread', taskId, taskId, {
      id: taskId, title: `Task ${taskId}`, kind: 'main', projectId: `proj-${taskId}`, projectName: `Repo ${taskId}`, workspaceId: null,
    });
    store.put('workspaceProject', `proj-${taskId}`, null, { id: `proj-${taskId}`, name: `Repo ${taskId}` });
    for (let i = 0; i < counts.works; i++) {
      const workId = `${taskId}-w${i}`;
      const childId = `${taskId}-c${i}`;
      const bindingId = `${taskId}-b${i}`;
      const outId = `agent-output:${workId}`;
      const evId = `ev:${workId}`;
      store.put('thread', childId, childId, {
        id: childId, title: `Child ${i}`, kind: 'delegate', projectId: `proj-${taskId}`, projectName: `Repo ${taskId}`, workspaceId: bindingId,
      });
      store.put('workspaceBinding', bindingId, childId, {
        id: bindingId, threadId: childId, projectId: `proj-${taskId}`, path: `/tmp/${bindingId}`, branch: `branch-${i}`,
      });
      store.put('managedChildWorkspace', `alloc-${workId}`, taskId, {
        version: 1, allocationId: `alloc-${workId}`, workId, parentThreadId: taskId, childThreadId: childId,
        projectId: `proj-${taskId}`, workspaceId: bindingId, branch: `branch-${i}`, path: `/tmp/${bindingId}`,
        owner: { threadId: childId, runId: 'run-1', epoch: 1, projectId: `proj-${taskId}`, workspaceId: bindingId, accountBinding: null },
        approvalId: 'app-1', approvalCommitment: 'commit', backendProofRef: 'proof-1', profileDigest: HEX,
        state: 'ALLOCATED', createdAt: AT, updatedAt: AT, revision: 1,
      });
      store.put('data', evId, taskId, {
        id: evId, threadId: taskId, revision: 1, value: { outcome: 'PASS', requirementId: 'R1' }, provenance: 'harness:verification', createdAt: AT,
      });
      store.put('data', outId, taskId, {
        id: outId, threadId: taskId, revision: 1,
        value: { outcome: 'COMPLETED', evidenceRefs: [{ id: evId, revision: 1 }], requirementIds: ['R1'] },
        provenance: 'harness:agent-output', createdAt: AT,
      });
      store.put('agentWork', workId, taskId, {
        version: 1, workId, parentOwner: { threadId: taskId, runId: 'run-1', epoch: 1 },
        childOwner: { threadId: childId, runId: `run-c${i}`, epoch: 1 },
        role: 'CODE_WORKTREE', inputContractDigest: HEX, expectedOutputSchema: { type: 'object' }, grantSubset: [],
        budget: { tokens: 1000, ms: 10000 }, state: 'COMPLETED_REPORTED', outputRef: { id: outId, revision: 1 },
        repairAttempts: 0, createdSeq: i + 1, createdAt: AT, updatedAt: AT, revision: 1,
      });
      store.put('agentWorkAdmission', workId, taskId, {
        workId, commandId: `cmd-${workId}`,
        admission: {
          commandId: `cmd-${workId}`, workId, role: 'CODE_WORKTREE', childThreadId: childId, prompt: 'run',
          expectedOutputSchema: { type: 'object' }, grantSubset: [], budget: { tokens: 1000, ms: 10000 },
        },
        bindingDigest: HEX, grants: [], proofMeta: {}, createdAt: AT,
      });
    }
    for (let i = 0; i < counts.inputs; i++) {
      const inputId = `${taskId}-in-${i}`;
      store.put('agentInputV1', inputId, taskId, {
        version: 1, sourceRefs: [], createdSeq: i + 1, inputId, taskId,
        targetOwner: { threadId: `${taskId}-c0`, runId: 'run-c0', epoch: 1 }, kind: 'FOLLOW_UP',
        textRef: { id: inputId, revision: 1 }, order: i + 1, delivery: 'ACCEPTED', dedupeKey: `dk-${inputId}`,
        createdAt: AT, updatedAt: AT, revision: 1,
      });
      store.put('agentInputText', inputId, taskId, { id: inputId, text: `input text ${i}` });
    }
    for (let i = 0; i < counts.messages; i++) {
      const msgId = `${taskId}-m-${i}`;
      store.put('agentMessageV1', msgId, taskId, {
        version: 1, messageId: msgId, taskId,
        senderOwner: { threadId: taskId, runId: 'run-1', epoch: 1 },
        recipientOwner: { threadId: `${taskId}-c0`, runId: 'run-c0', epoch: 1 },
        topic: 'update', text: `msg ${i}`, artifactRef: null, replyTo: null,
        expiresAt: '2099-01-01T00:00:00Z', receipt: { status: 'POSTED', at: AT }, createdSeq: i + 1, createdAt: AT,
      });
    }
  });
}

function instrumentDb(store: Store) {
  const originalPrepare = store.db.prepare.bind(store.db);
  const stats = { queries: 0, rows: 0, byKind: {} as Record<string, number>, sqls: [] as string[] };
  store.db.prepare = ((sql: string) => {
    const stmt = originalPrepare(sql);
    const wrapAll = stmt.all.bind(stmt);
    const wrapGet = stmt.get.bind(stmt);
    stmt.all = ((...args: Parameters<typeof wrapAll>) => {
      const res = wrapAll(...args) as unknown[];
      stats.queries++;
      stats.rows += res.length;
      stats.sqls.push(sql);
      const kind = String(args[0] ?? 'other');
      stats.byKind[kind] = (stats.byKind[kind] ?? 0) + res.length;
      return res;
    }) as typeof stmt.all;
    stmt.get = ((...args: Parameters<typeof wrapGet>) => {
      const res = wrapGet(...args);
      stats.queries++;
      if (res !== undefined) stats.rows++;
      stats.sqls.push(sql);
      const kind = String(args[0] ?? 'other');
      stats.byKind[kind] = (stats.byKind[kind] ?? 0) + (res !== undefined ? 1 : 0);
      return res;
    }) as typeof stmt.get;
    return stmt;
  }) as typeof store.db.prepare;
  return { stats, restore: () => { store.db.prepare = originalPrepare; } };
}

describe('Agent Work durable list read paths (#3718)', () => {
  it('keeps query counts and parsed-row counts bounded as unrelated tasks grow and uses SQLite indexes', async () => {
    const { store, app } = await createRouteFixture();
    seedTask(store, 'task-target', { works: 10, inputs: 5, messages: 10 });

    const measure = async (url: string) => {
      const { stats, restore } = instrumentDb(store);
      try {
        const res = await app.inject({ method: 'GET', url });
        expect(res.statusCode).toBe(200);
        return { stats, body: res.json() };
      } finally {
        restore();
      }
    };

    const cleanWork = await measure('/api/agent-work?taskId=task-target');
    const cleanInputs = await measure('/api/agent-work/inputs?taskId=task-target&targetThreadId=task-target-c0');
    const cleanMessages = await measure('/api/agent-work/messages?taskId=task-target');

    // Add 20 unrelated tasks (80 works, 80 allocations, 120 inputs, 40 messages).
    for (let u = 0; u < 20; u++) seedTask(store, `task-noise-${u}`, { works: 4, inputs: 6, messages: 2 });

    const noisyWork = await measure('/api/agent-work?taskId=task-target');
    const noisyInputs = await measure('/api/agent-work/inputs?taskId=task-target&targetThreadId=task-target-c0');
    const noisyMessages = await measure('/api/agent-work/messages?taskId=task-target');

    // Result parity across noise growth.
    expect(noisyWork.body).toEqual(cleanWork.body);
    expect(noisyInputs.body).toEqual(cleanInputs.body);
    expect(noisyMessages.body).toEqual(cleanMessages.body);

    // /api/agent-work: constant query count, zero unrelated rows scanned, no per-work managedChildWorkspace rescan.
    expect(noisyWork.stats.queries).toBe(cleanWork.stats.queries);
    expect(noisyWork.stats.rows).toBe(cleanWork.stats.rows);
    expect(noisyWork.stats.queries).toBeLessThanOrEqual(11);
    expect(noisyWork.stats.byKind.managedChildWorkspace).toBe(10);
    expect(noisyWork.stats.byKind.agentWork).toBe(10);
    expect(noisyWork.stats.byKind.workspaceProject).toBe(1);
    expect(noisyWork.stats.byKind.data).toBe(20);

    // /api/agent-work/inputs: constant query count, zero unrelated task inputs scanned.
    expect(noisyInputs.stats.queries).toBe(3);
    expect(noisyInputs.stats.rows).toBe(11);
    expect(noisyInputs.stats.byKind.agentInputV1).toBe(5);
    expect(noisyInputs.stats.byKind.agentInputText).toBe(5);

    // /api/agent-work/messages: deduplicated thread title lookup (3 queries total regardless of message count).
    expect(noisyMessages.stats.queries).toBe(3);
    expect(noisyMessages.stats.byKind.thread).toBe(3);

    // Verify SQLite uses indexes (no full table SCAN entities) on the scoped and bulk-ID queries.
    const planThread = store.db.prepare(
      'EXPLAIN QUERY PLAN SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid',
    ).all('agentInputV1', 'task-target') as { detail: string }[];
    expect(planThread.some(row => /USING INDEX entities_thread/i.test(row.detail))).toBe(true);
    expect(planThread.some(row => /^SCAN entities\b/i.test(row.detail))).toBe(false);

    const planBulk = store.db.prepare(
      'EXPLAIN QUERY PLAN SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND id IN (?,?)',
    ).all('thread', 'task-target-c0', 'task-target-c1') as { detail: string }[];
    expect(planBulk.some(row => /USING INDEX sqlite_autoindex_entities_1/i.test(row.detail))).toBe(true);
    expect(planBulk.some(row => /^SCAN entities\b/i.test(row.detail))).toBe(false);
  });

  it('preserves tie-breaking, last-24 cap, first-allocation precedence, missing related records, and empty matches', async () => {
    const { store, app } = await createRouteFixture();
    seedTask(store, 'task-edge', { works: 1, inputs: 0, messages: 0 });
    store.internal('fixture.edge', 'task-edge', () => {
      // Second managedChildWorkspace allocation for the same workId: first in rowid order must win.
      store.put('managedChildWorkspace', 'alloc-task-edge-w0-second', 'task-edge', {
        version: 1, allocationId: 'alloc-task-edge-w0-second', workId: 'task-edge-w0', parentThreadId: 'task-edge',
        childThreadId: 'task-edge-c0', projectId: 'proj-task-edge', workspaceId: 'task-edge-b0', branch: 'branch-0',
        path: '/tmp/task-edge-b0',
        owner: { threadId: 'task-edge-c0', runId: 'run-1', epoch: 1, projectId: 'proj-task-edge', workspaceId: 'task-edge-b0', accountBinding: null },
        approvalId: 'app-2', approvalCommitment: 'commit', backendProofRef: 'proof-2', profileDigest: HEX,
        state: 'RELEASED', createdAt: AT, updatedAt: AT, revision: 9,
      });

      // Work with missing child thread, missing output record, and no allocation.
      store.put('agentWork', 'task-edge-w-missing', 'task-edge', {
        version: 1, workId: 'task-edge-w-missing', parentOwner: { threadId: 'task-edge', runId: 'run-1', epoch: 1 },
        childOwner: { threadId: 'missing-child-thread', runId: null, epoch: 0 },
        role: 'RESEARCH_READ', inputContractDigest: HEX, expectedOutputSchema: { type: 'object' }, grantSubset: [],
        budget: { tokens: 500, ms: 5000 }, state: 'COMPLETED_REPORTED', outputRef: { id: 'missing-output', revision: 1 },
        repairAttempts: 0, createdSeq: 2, createdAt: AT, updatedAt: AT, revision: 1,
      });

      // Stale evidence on w0: bump evidence revision to 2 while output still references revision 1.
      store.put('data', 'ev:task-edge-w0', 'task-edge', {
        id: 'ev:task-edge-w0', threadId: 'task-edge', revision: 2,
        value: { outcome: 'PASS', requirementId: 'R1' }, provenance: 'harness:verification', createdAt: AT,
      });

      // 26 inputs with equal-order ties and one REJECTED input without text row.
      for (let i = 0; i < 26; i++) {
        const idSuffix = String(25 - i).padStart(2, '0');
        const inputId = `tie-in-${idSuffix}`;
        const rejected = i === 0;
        store.put('agentInputV1', inputId, 'task-edge', {
          version: 1, sourceRefs: [], createdSeq: i + 1, inputId, taskId: 'task-edge',
          targetOwner: { threadId: 'task-edge-c0', runId: 'run-c0', epoch: 1 }, kind: 'FOLLOW_UP',
          textRef: { id: inputId, revision: 1 }, order: Math.floor(i / 2), delivery: rejected ? 'REJECTED' : 'ACCEPTED',
          dedupeKey: `dk-${inputId}`, createdAt: AT, updatedAt: AT, revision: 1,
          ...(rejected ? { error: 'duplicate' } : {}),
        });
        if (!rejected) store.put('agentInputText', inputId, 'task-edge', { id: inputId, text: `body-${idSuffix}` });
      }

      // Empty task with zero works, inputs, or messages.
      store.put('thread', 'task-empty', 'task-empty', {
        id: 'task-empty', title: 'Empty', kind: 'main', projectId: null, projectName: null, workspaceId: null,
      });
    });

    const workRes = await app.inject({ method: 'GET', url: '/api/agent-work?taskId=task-edge' });
    expect(workRes.statusCode).toBe(200);
    const works = workRes.json().works as Array<Record<string, unknown>>;
    expect(works).toHaveLength(2);
    expect(works[0]).toMatchObject({
      workId: 'task-edge-w0',
      workspace: { allocationState: 'ALLOCATED', allocationRevision: 1 },
      evidence: { refs: 1, stale: 1, outputRevision: 1 },
    });
    expect(works[1]).toMatchObject({
      workId: 'task-edge-w-missing',
      outputStatus: 'missing',
      workspace: { repository: 'unknown repository', ownerKind: 'missing', worktreeId: null },
      evidence: { refs: 0, stale: 0, outputRevision: null },
    });
    expect((works[1]!.workspace as Record<string, unknown>).allocationState).toBeUndefined();

    const inputsRes = await app.inject({ method: 'GET', url: '/api/agent-work/inputs?taskId=task-edge&targetThreadId=task-edge-c0' });
    expect(inputsRes.statusCode).toBe(200);
    const inputs = inputsRes.json().inputs as Array<{ inputId: string; order: number; text: string | null }>;
    expect(inputs).toHaveLength(24);
    for (let i = 1; i < inputs.length; i++) {
      const prev = inputs[i - 1]!;
      const cur = inputs[i]!;
      expect(prev.order < cur.order || (prev.order === cur.order && prev.inputId.localeCompare(cur.inputId) < 0)).toBe(true);
    }

    // Empty task triggers no bulk IN queries and returns empty lists cleanly.
    const { stats, restore } = instrumentDb(store);
    try {
      const emptyWork = await app.inject({ method: 'GET', url: '/api/agent-work?taskId=task-empty' });
      expect(emptyWork.statusCode).toBe(200);
      expect(emptyWork.json().works).toEqual([]);
      const emptyInputs = await app.inject({ method: 'GET', url: '/api/agent-work/inputs?taskId=task-empty&targetThreadId=none' });
      expect(emptyInputs.statusCode).toBe(200);
      expect(emptyInputs.json().inputs).toEqual([]);
      const emptyMessages = await app.inject({ method: 'GET', url: '/api/agent-work/messages?taskId=task-empty' });
      expect(emptyMessages.statusCode).toBe(200);
      expect(emptyMessages.json().messages).toEqual([]);
    } finally {
      restore();
    }
    expect(stats.sqls.some(sql => sql.includes('id IN'))).toBe(false);
  });

  it('fails closed on corrupt rows, contradictory custody, and unauthorized delegate taskId', async () => {
    const { store, app } = await createRouteFixture();
    seedTask(store, 'task-sec', { works: 1, inputs: 1, messages: 1 });

    // Delegate thread cannot be queried as a parent taskId.
    const delegateRes = await app.inject({ method: 'GET', url: '/api/agent-work?taskId=task-sec-c0' });
    expect(delegateRes.statusCode).toBeGreaterThanOrEqual(400);
    expect(delegateRes.json().code).toBe('NOT_FOUND');

    // Corrupt managedChildWorkspace JSON fails closed with AGENT_WORK_READ_STORE_INVALID.
    store.db.prepare('UPDATE entities SET body=? WHERE kind=? AND id=?').run('{bad json', 'managedChildWorkspace', 'alloc-task-sec-w0');
    const corruptAlloc = await app.inject({ method: 'GET', url: '/api/agent-work?taskId=task-sec' });
    expect(corruptAlloc.statusCode).toBe(500);
    expect(corruptAlloc.json().code).toBe('AGENT_WORK_READ_STORE_INVALID');

    // Contradictory custody on bulk readers fails closed with SERVER_STORE_INVALID.
    store.db.prepare('UPDATE entities SET thread_id=? WHERE kind=? AND id=?').run('foreign', 'thread', 'task-sec-c0');
    expect(() => readServerThreadsByIds(store, ['task-sec-c0'])).toThrowError(expect.objectContaining({ code: 'SERVER_STORE_INVALID' }));
    store.db.prepare('UPDATE entities SET thread_id=? WHERE kind=? AND id=?').run('foreign', 'workspaceBinding', 'task-sec-b0');
    expect(() => readServerWorkspaceBindingsByIds(store, ['task-sec-b0'])).toThrowError(expect.objectContaining({ code: 'SERVER_STORE_INVALID' }));
    store.db.prepare('UPDATE entities SET thread_id=? WHERE kind=? AND id=?').run('foreign', 'workspaceProject', 'proj-task-sec');
    expect(() => readServerWorkspaceProjectsByIds(store, ['proj-task-sec'])).toThrowError(expect.objectContaining({ code: 'SERVER_STORE_INVALID' }));
    store.db.prepare('UPDATE entities SET thread_id=? WHERE kind=? AND id=?').run('foreign', 'data', 'ev:task-sec-w0');
    expect(() => readServerDataRecordsByIds(store, ['ev:task-sec-w0'])).toThrowError(expect.objectContaining({ code: 'SERVER_STORE_INVALID' }));
    store.db.prepare('UPDATE entities SET thread_id=? WHERE kind=? AND id=?').run('foreign', 'agentInputV1', 'task-sec-in-0');
    expect(() => readServerAgentInputs(store, 'foreign')).toThrowError(expect.objectContaining({ code: 'SERVER_STORE_INVALID' }));

    // Non-REJECTED input with missing text row fails closed with AGENT_INBOX_STORE_INVALID.
    store.db.prepare('UPDATE entities SET thread_id=? WHERE kind=? AND id=?').run('task-sec', 'agentInputV1', 'task-sec-in-0');
    store.db.prepare('DELETE FROM entities WHERE kind=? AND id=?').run('agentInputText', 'task-sec-in-0');
    const missingText = await app.inject({ method: 'GET', url: '/api/agent-work/inputs?taskId=task-sec&targetThreadId=task-sec-c0' });
    expect(missingText.statusCode).toBe(500);
    expect(missingText.json().code).toBe('AGENT_INBOX_STORE_INVALID');
  });
});
