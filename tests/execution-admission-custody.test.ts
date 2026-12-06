import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Service } from '../packages/core/service.ts';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags.ts';
import { Store } from '../packages/storage/store.ts';
import { checkpointScope, EditJournal, sha256hex } from '../packages/workspace/edit-journal.ts';
import type { Thread } from '../packages/contracts/index.ts';
import { recordingRuntime } from './fixtures/synthetic-runtime.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  __setCapabilityFlagForTests('context.compilerV1', undefined);
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function serviceFixture() {
  const base = mkdtempSync(join(tmpdir(), 'execution-admission-custody-'));
  const store = new Store(join(base, 'profile'));
  const { runtime, starts, callbacks } = recordingRuntime({ models: [{ id: 'test/model', provider: 'test', name: 'Fixture' }] });
  const service = new Service(store, runtime, { requestContextEnabled: true });
  __setCapabilityFlagForTests('context.compilerV1', true);
  const created = await service.command({ id: crypto.randomUUID(), type: 'thread.create', payload: {} });
  const thread = created.result as Thread;
  const send = (content: string) => service.command({ id: crypto.randomUUID(), type: 'message.send', threadId: thread.id, payload: { content, modelId: 'test/model' } });
  cleanups.push(async () => { await service.dispose(); store.close(); rmSync(base, { recursive: true, force: true }); });
  return { store, service, thread, send, starts, callbacks };
}

async function startedInput() {
  const f = await serviceFixture();
  await f.send('Inspect the current input');
  await vi.waitFor(() => expect(f.starts).toHaveLength(1));
  const started = f.starts[0]!;
  const admission = (sequence: number, inputIds: string[]) => f.callbacks().onBeforeInference!({
    ctx: { threadId: started.threadId, runId: started.runId, epoch: started.epoch },
    modelId: started.modelId,
    accountId: started.accountId ?? null,
    thinkingLevel: started.thinkingLevel ?? null,
    sequence,
    inputIds,
  });
  return { ...f, started, admission };
}

it('accepts canonical queued-input custody and rejects foreign SQL custody before inference', async () => {
  const f = await startedInput();
  f.admission(1, [f.started.inputId]);
  const saved = f.store.get<Record<string, unknown>>('outbox', f.started.inputId)!;
  f.store.internal('fixture.foreign-outbox-custody', 'foreign-thread', () => {
    f.store.put('outbox', f.started.inputId, 'foreign-thread', saved);
  });
  expect(() => f.admission(2, [f.started.inputId])).toThrow(expect.objectContaining({ code: 'REQUEST_CONTEXT_STORE_INVALID' }));
});

it('accepts canonical typed-input custody and rejects foreign SQL custody before inference', async () => {
  const f = await startedInput();
  const now = new Date().toISOString(), inputId = 'typed-input-1';
  const typed = {
    version: 1,
    inputId,
    taskId: f.thread.id,
    targetOwner: { threadId: f.thread.id, runId: f.started.runId, epoch: f.started.epoch },
    kind: 'FOLLOW_UP',
    textRef: { id: inputId, revision: 1 },
    sourceRefs: [],
    createdSeq: 0,
    order: 0,
    delivery: 'ENTERED_RUNTIME',
    dedupeKey: 'typed-fixture',
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
  f.store.internal('fixture.typed-input', f.thread.id, () => f.store.put('agentInputV1', inputId, f.thread.id, typed));
  f.admission(1, [inputId]);
  f.store.internal('fixture.foreign-typed-custody', 'foreign-thread', () => f.store.put('agentInputV1', inputId, 'foreign-thread', typed));
  expect(() => f.admission(2, [inputId])).toThrow(expect.objectContaining({ code: 'REQUEST_CONTEXT_STORE_INVALID' }));
});

async function journalFixture() {
  const root = mkdtempSync(join(tmpdir(), 'edit-journal-custody-'));
  const store = new Store(join(root, 'state'));
  const journal = new EditJournal(store);
  const owner = checkpointScope({ projectId: 'project', threadId: 'thread', workingCopyId: 'wc-1', binding: { path: '/w', family: 'f' } });
  cleanups.push(async () => { store.close(); rmSync(root, { recursive: true, force: true }); });
  return { store, journal, owner };
}

it('keeps canonical edit-journal custody readable and rejects foreign receipt custody', async () => {
  const { store, journal, owner } = await journalFixture();
  journal.recordProvenEdit({
    invocationId: 'inv-1', owner, workspaceIdentity: sha256hex('workspace'), repositoryId: 'repo', path: 'src/a.ts',
    beforeIdentity: null, beforeDigest: null, afterDigest: sha256hex('after'),
  });
  expect(journal.receipts(owner)).toHaveLength(1);
  const saved = store.get<Record<string, unknown>>('workspaceEditReceipt', journal.receipts(owner)[0]!.journalId)!;
  store.internal('fixture.foreign-receipt-custody', 'foreign-thread', () => {
    store.put('workspaceEditReceipt', saved.journalId as string, 'foreign-thread', saved);
  });
  expect(() => journal.receipts(owner)).toThrow(expect.objectContaining({ code: 'EDIT_JOURNAL_STORE_INVALID' }));
});

it('keeps canonical prepared-marker custody readable and rejects foreign marker custody', async () => {
  const { store, journal, owner } = await journalFixture();
  journal.prepareStructuredEdit({ invocationId: 'inv-crash', owner, repositoryId: 'repo', path: 'src/crashed.ts', beforeDigest: null });
  expect(journal.pendingPrepared(owner)).toHaveLength(1);
  const key = 'inv-crash|src/crashed.ts', saved = store.get<Record<string, unknown>>('workspaceEditPrepared', key)!;
  store.internal('fixture.foreign-prepared-custody', 'foreign-thread', () => {
    store.put('workspaceEditPrepared', key, 'foreign-thread', saved);
  });
  expect(() => journal.pendingPrepared(owner)).toThrow(expect.objectContaining({ code: 'EDIT_JOURNAL_STORE_INVALID' }));
});

it('ignores unrelated malformed journal residue while failing malformed residue in scope custody', async () => {
  const { store, journal, owner } = await journalFixture();
  journal.recordProvenEdit({
    invocationId: 'inv-1', owner, workspaceIdentity: sha256hex('workspace'), repositoryId: 'repo', path: 'src/a.ts',
    beforeIdentity: null, beforeDigest: null, afterDigest: sha256hex('after'),
  });
  store.internal('fixture.unrelated-malformed-receipt', 'foreign-thread', () => {
    store.put('workspaceEditReceipt', 'unrelated-malformed', 'foreign-thread', { malformed: true });
  });
  expect(journal.receipts(owner)).toHaveLength(1);
  store.internal('fixture.scoped-malformed-receipt', owner.threadId, () => {
    store.put('workspaceEditReceipt', 'scoped-malformed', owner.threadId, { malformed: true });
  });
  expect(() => journal.receipts(owner)).toThrow(expect.objectContaining({ code: 'EDIT_JOURNAL_STORE_INVALID' }));
});

it('ignores unrelated malformed prepared residue while failing malformed residue in scope custody', async () => {
  const { store, journal, owner } = await journalFixture();
  store.internal('fixture.unrelated-malformed-prepared', 'foreign-thread', () => {
    store.put('workspaceEditPrepared', 'foreign|src/a.ts', 'foreign-thread', { malformed: true });
  });
  expect(journal.pendingPrepared(owner)).toEqual([]);
  store.internal('fixture.scoped-malformed-prepared', owner.threadId, () => {
    store.put('workspaceEditPrepared', 'scoped|src/a.ts', owner.threadId, { malformed: true });
  });
  expect(() => journal.pendingPrepared(owner)).toThrow(expect.objectContaining({ code: 'EDIT_JOURNAL_STORE_INVALID' }));
});

it('rejects malformed foreign-custody residue that names the requested journal owner', async () => {
  const { store, journal, owner } = await journalFixture();
  store.internal('fixture.owner-malformed-receipt', 'foreign-thread', () => {
    store.put('workspaceEditReceipt', 'owner-malformed-receipt', 'foreign-thread', { owner, malformed: true });
    store.put('workspaceEditPrepared', 'owner-malformed|src/a.ts', 'foreign-thread', { owner, malformed: true });
  });
  expect(() => journal.receipts(owner)).toThrow(expect.objectContaining({ code: 'EDIT_JOURNAL_STORE_INVALID' }));
  expect(() => journal.pendingPrepared(owner)).toThrow(expect.objectContaining({ code: 'EDIT_JOURNAL_STORE_INVALID' }));
});
