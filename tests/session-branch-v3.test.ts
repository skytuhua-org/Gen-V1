import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServiceOptions } from '../packages/core/service.ts';
import { serviceTestFixture } from './fixtures/server-test-app.ts';
import { mockedRecordingRuntime } from './fixtures/synthetic-runtime.ts';
import type { Message, Thread } from '../packages/contracts/index.ts';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags.ts';
import { rejectsHarness, throwsHarness } from './fixtures/harness-error.ts';
import {
  M14_ADAPTER_CAPABILITIES, SessionBranchReadModels, adapterForkCapability,
} from '../packages/core/session-branches.ts';
import type { SessionBranchV1, SessionCaptureV1 } from '../packages/contracts/session-branch.ts';
import { SESSION_CAPTURE_LIMITS, branchRequestV1Schema, historicalCursorV1Schema } from '../packages/contracts/session-branch.ts';
import { createPiRuntime } from '../packages/runtime-pi/index.ts';
import { createOfficialRuntime } from '../packages/runtime-official/index.ts';
import { createHermesRuntime } from '../packages/runtime-hermes/index.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  __setCapabilityFlagForTests('sessions.branchV1', undefined);
  __setCapabilityFlagForTests('sessions.inertImportV1', undefined);
  vi.restoreAllMocks();
  for (const close of cleanups.splice(0)) await close();
});

async function fixture(options: ServiceOptions = {}) {
  const { runtime } = mockedRecordingRuntime({ models: [] });
  const { root: base, store, service } = serviceTestFixture('m14-branch-', { runtime, serviceOptions: options, storePath: path => join(path, 'profile'), removeRoot: true, cleanup: cleanups });
  const reads = new SessionBranchReadModels(store);
  const send = (type: string, payload: Record<string, unknown> = {}, threadId?: string, id: string = crypto.randomUUID()) =>
    service.command({ id, type, threadId, payload });
  const create = async (payload: Record<string, unknown> = {}) => (await send('thread.create', payload)).result as Thread;
  const thread = await create();
  const message = (id: string, content: string, threadId = thread.id, role: Message['role'] = 'assistant') =>
    store.internal('fixture.message', threadId, () => store.put('message', id, threadId, { id, threadId, role, content, createdAt: new Date().toISOString(), runId: null }));
  return { base, store, runtime, service, reads, thread, send, create, message };
}


describe('adapter capability matrix', () => {
  it('reports receipt history and records the tested absence of a native fork API', () => {
    expect(M14_ADAPTER_CAPABILITIES.length).toBeGreaterThan(0);
    for (const entry of M14_ADAPTER_CAPABILITIES) {
      expect(entry.receiptHistory).toBe(true);
      expect(entry.fixedCutInspect).toBe('UNSUPPORTED');
      expect(entry.nativeFork).toBe('UNSUPPORTED');
    }
    expect(adapterForkCapability()).toBe('UNSUPPORTED');
  });

  it('tests each actual task-runtime implementation instead of inferring fork support from transcripts', async () => {
    const base = mkdtempSync(join(tmpdir(), 'm14-adapters-'));
    cleanups.push(async () => rmSync(base, { recursive: true, force: true }));
    const pi = createPiRuntime({ dataDir: join(base, 'pi') });
    const official = createOfficialRuntime({ dataDir: join(base, 'official') });
    const hermesPool = createHermesRuntime({ dataDir: join(base, 'hermes') });
    const hermes = hermesPool.createTaskRuntime();
    cleanups.push(async () => { await Promise.all([pi.dispose(), official.dispose(), hermes.dispose(), hermesPool.dispose()]); });
    for (const adapter of [pi, official, hermes]) {
      expect(typeof adapter.history).toBe('function');
      expect('fork' in adapter, Object.keys(adapter).join(',')).toBe(false);
    }
    // Hermes exposes pool.fork only for bounded read-only review/idle engines;
    // the task runtime that owns user conversations deliberately does not.
    expect(typeof hermesPool.fork).toBe('function');
  });
});

describe('M14 public contracts', () => {
  it('defines BranchRequestV1 with source, cut, checkpoint, binding and explicit intent', () => {
    const sourceCut = { sequence: 7, messageCount: 2, revisionDigest: 'a'.repeat(64) };
    const request = branchRequestV1Schema.parse({
      version: 1,
      sourceThreadId: 'thread-1',
      sourceCut,
      nativeCheckpointRef: null,
      requestedModelBinding: { modelId: 'pi/mock', accountId: null },
      intent: 'FORK_CONVERSATION',
    });
    expect(request.sourceCut).toEqual(sourceCut);
    expect(branchRequestV1Schema.safeParse({ ...request, intent: 'START_NEW_WITH_QUOTE' }).success).toBe(false);
    expect(branchRequestV1Schema.safeParse({ ...request, intent: 'INFER_FROM_TIMELINE' }).success).toBe(false);
    expect(branchRequestV1Schema.safeParse({ ...request, unexpected: true }).success).toBe(false);
  });

  it('binds HistoricalCursorV1 to owner, source session, snapshot, filters and schema version', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    f.message('m1', 'first'); f.message('m2', 'second');
    const first = (await f.send('session.branch', { intent: 'INSPECT' }, f.thread.id)).result as { capture: { captureId: string } };
    const second = (await f.send('session.branch', { intent: 'INSPECT' }, f.thread.id)).result as { capture: { captureId: string } };
    const page = f.reads.captureMessages(first.capture.captureId, { limit: 1 });
    expect(page.nextCursor).toBeTruthy();
    const payload = JSON.parse(Buffer.from(page.nextCursor!.split('.')[0]!, 'base64url').toString('utf8'));
    const cursor = historicalCursorV1Schema.parse(payload);
    expect(cursor).toMatchObject({
      schemaVersion: 1,
      sourceSession: f.thread.id,
      snapshotUpperSequence: page.snapshotUpperSequence,
      filters: { recordKind: 'capture', recordId: first.capture.captureId },
    });
    expect(cursor.owner.threadId).toBe(f.thread.id);
    expect(cursor.position).toBeGreaterThanOrEqual(0);
    expect(f.reads.captureMessages(first.capture.captureId, { limit: 1, cursor: page.nextCursor }).messages.map(item => item.id)).toEqual(['m1']);
    expect(throwsHarness(() => f.reads.captureMessages(second.capture.captureId, { limit: 1, cursor: page.nextCursor })).code).toBe('INVALID_CURSOR');
  });
});

describe('Inspect point — immutable fixed cut', () => {
  it('does not exceed the Inspect content budget when the newest message alone is over it', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    f.message('large','é'.repeat(SESSION_CAPTURE_LIMITS.maxContentBytes / 2 + 1));
    const inspect = async () => ((await f.send('session.branch', {intent:'INSPECT'}, f.thread.id)).result as {capture:{captureId:string}}).capture;
    const overflow = f.reads.captureMessages((await inspect()).captureId);
    expect(overflow.coverage).toBe('TRUNCATED');
    expect(overflow.truncated).toBe(1);
    expect(overflow.messages).toHaveLength(0);
    expect(overflow.incompleteSource).toContain('TRUNCATED_HISTORY');
    // Replace the oversized source message with one exactly at the byte budget.
    f.message('large','é'.repeat(SESSION_CAPTURE_LIMITS.maxContentBytes / 2));
    const exact = f.reads.captureMessages((await inspect()).captureId);
    expect(exact).toMatchObject({coverage:'COMPLETE',truncated:0});
    expect(Buffer.byteLength(exact.messages[0]!.content)).toBe(SESSION_CAPTURE_LIMITS.maxContentBytes);
  });
  it('captures an owner-bound frozen view that new events never move', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    const other = await f.create();
    f.message('m1', 'first'); f.message('m2', 'second');
    f.message('foreign', 'other thread content', other.id);
    const result = (await f.send('session.branch', { intent: 'INSPECT' }, f.thread.id)).result as { capture: { captureId: string } };
    f.message('m3', 'arrived after the cut');
    f.store.internal('fixture.mutate', f.thread.id, () => f.store.put('message', 'm1', f.thread.id, { id: 'm1', threadId: f.thread.id, role: 'assistant', content: 'rewritten after capture', createdAt: 'x', runId: null }));
    const page = f.reads.captureMessages(result.capture.captureId, { limit: 10 });
    expect(page.messages.map(item => item.id)).toEqual(['m1', 'm2']);
    expect(page.messages[0]!.content).toBe('first');
    expect(page.snapshotUpperSequence).toBeLessThan(f.store.sequence);
    // Paging while newer events keep arriving preserves the same fixed rows.
    f.message('m4', 'still later');
    expect(f.reads.captureMessages(result.capture.captureId, { limit: 10 }).messages.map(item => item.id)).toEqual(['m1', 'm2']);
    // No cross-thread records: the foreign message never enters the capture.
    expect(f.reads.captureMessages(result.capture.captureId).messages.some(item => item.content === 'other thread content')).toBe(false);
  });
  it('does not exceed the byte budget when the newest whole message alone is oversized', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    f.message('oversized', 'é'.repeat(256 * 1024 + 1));
    const inspect = async () => (await f.send('session.branch', { intent: 'INSPECT' }, f.thread.id)).result as
      { capture: { captureId: string; coverage: string; truncated: number; incompleteSource: string[] } };
    const { capture } = await inspect();
    expect(capture).toMatchObject({ coverage: 'TRUNCATED', truncated: 1, incompleteSource: expect.arrayContaining(['TRUNCATED_HISTORY']) });
    expect(f.reads.captureMessages(capture.captureId).messages).toEqual([]);

    f.message('fits-exactly', 'é'.repeat(256 * 1024));
    const next = (await inspect()).capture;
    const messages = f.reads.captureMessages(next.captureId).messages;
    expect(next).toMatchObject({ coverage: 'TRUNCATED', truncated: 1 });
    expect(messages.map(row => row.id)).toEqual(['fits-exactly']);
    expect(Buffer.byteLength(messages[0]!.content)).toBe(512 * 1024);
  });
  it('records explicit incomplete coverage for a truncated capture', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    for (let index = 0; index < 505; index++) f.message(`m${index}`, `content ${index}`);
    const result = (await f.send('session.branch', { intent: 'INSPECT' }, f.thread.id)).result as { capture: { captureId: string; coverage: string; truncated: number; incompleteSource: string[] } };
    expect(result.capture.coverage).toBe('TRUNCATED');
    expect(result.capture.truncated).toBeGreaterThan(0);
    expect(result.capture.incompleteSource).toContain('TRUNCATED_HISTORY');
    expect(result.capture.incompleteSource).toContain('ATTACHMENTS_NOT_CAPTURED');
  });
  it('fences capture reads to the recorded owner — revocation and removal stay unavailable', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    const accountId='11111111-1111-4111-8111-111111111111';
    f.store.internal('fixture.owner', f.thread.id, () => f.store.put('thread', f.thread.id, f.thread.id, { ...f.thread, accountId }));
    f.store.internal('fixture.account', null, () => f.store.put('account', accountId, null, { id: accountId, providerId: 'openai', label: 'Fixture account', enabled: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }));
    f.message('m1', 'owned content');
    const result = (await f.send('session.branch', { intent: 'INSPECT' }, f.thread.id)).result as { capture: { captureId: string } };
    f.store.internal('fixture.revoke', f.thread.id, () => {
      f.store.put('thread', f.thread.id, f.thread.id, { ...f.store.get<Thread>('thread', f.thread.id)!, accountId: 'other-account' });
    });
    expect(throwsHarness(() => f.reads.captureMessages(result.capture.captureId)).code).toBe('CAPABILITY_DENIED');
    f.store.internal('fixture.restore', f.thread.id, () => f.store.put('thread', f.thread.id, f.thread.id, { ...f.store.get<Thread>('thread', f.thread.id)!, accountId }));
    expect(f.reads.captureMessages(result.capture.captureId).messages).toHaveLength(1);
    f.store.internal('fixture.remove', f.thread.id, () => f.store.remove('thread', f.thread.id));
    expect(throwsHarness(() => f.reads.captureMessages(result.capture.captureId)).code).toBe('CAPABILITY_DENIED');
  });
  it('keeps an archived source resolvable — archived is not removed — while the cut stays fixed', async () => {
    // M14-S11: a capture survives source archival deterministically; only a
    // pointer that no longer resolves (removal, revocation) goes unavailable.
    // Compaction cannot move it — the cut is a host Store projection that
    // never reads native transcript state.
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    f.message('m1', 'archived history');
    const result = (await f.send('session.branch', { intent: 'INSPECT' }, f.thread.id)).result as { capture: { captureId: string } };
    f.store.internal('fixture.archive', f.thread.id, () => f.store.put('archivedThread', f.thread.id, f.thread.id, { id: f.thread.id, archivedAt: 'x' }));
    const page = f.reads.captureMessages(result.capture.captureId);
    expect(page.messages.map(item => item.id)).toEqual(['m1']);
    expect(f.runtime.compact).not.toHaveBeenCalled();
  });
  it('denies Inspect and every branch command while sessions.branchV1 is off', async () => {
    const f = await fixture();
    expect((await rejectsHarness(f.send('session.branch', { intent: 'INSPECT' }, f.thread.id))).code).toBe('CAPABILITY_DENIED');
    expect(f.store.all('sessionCapture', f.thread.id)).toEqual([]);
  });
});

describe('START_NEW_WITH_QUOTE — an explicitly labeled new task', () => {
  it('creates a fresh main thread with lineage and real quoted excerpts', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    f.message('q1', 'the quoted source text', f.thread.id, 'user');
    f.message('q2', 'an assistant answer', f.thread.id, 'assistant');
    const result = (await f.send('session.branch', { intent: 'START_NEW_WITH_QUOTE', quoteMessageIds: ['q1', 'q2'], title: 'Follow-up investigation' }, f.thread.id)).result as {
      intent: string; request: unknown; branch: SessionBranchV1; thread: Thread;
    };
    expect(result.intent).toBe('START_NEW_WITH_QUOTE');
    expect(result.request).toBeNull();
    const child = result.thread;
    expect(child.id).not.toBe(f.thread.id);
    expect(child.kind ?? 'main').toBe('main');
    expect(child).toMatchObject({ epoch: 0, runId: null, status: 'ready', sessionPath: null, title: 'Follow-up investigation' });
    expect(child.parentThreadId).toBeUndefined();
    expect(result.branch).toMatchObject({ intent: 'START_NEW_WITH_QUOTE', parentThreadId: f.thread.id, childThreadId: child.id });
    expect(result.branch.quote.excerpts).toEqual([
      { id: 'q1', role: 'user', excerpt: 'the quoted source text' },
      { id: 'q2', role: 'assistant', excerpt: 'an assistant answer' },
    ]);
    // Lineage is readable for the branch header; the source cut names the parent.
    const overview = f.reads.overview(child.id) as { branch: SessionBranchV1 | null };
    expect(overview.branch?.sourceCut.messageCount).toBe(2);
    expect(f.runtime.start).not.toHaveBeenCalled();
  });
  it('delivers selected quotes to the first runtime request as reference data, not user instructions', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    vi.mocked(f.runtime.models).mockResolvedValue([{ id: 'openai/model', provider: 'openai', name: 'Mock model' }]);
    f.message('q1', 'the quoted source text', f.thread.id, 'user');
    f.message('q2', 'an assistant answer with historical context', f.thread.id, 'assistant');
    const result = (await f.send('session.branch', { intent: 'START_NEW_WITH_QUOTE', quoteMessageIds: ['q1', 'q2'] }, f.thread.id)).result as { thread: Thread };
    expect(f.runtime.start).not.toHaveBeenCalled();
    await f.send('message.send', { content: 'Use the quoted context carefully', modelId: 'openai/model' }, result.thread.id);
    await vi.waitFor(() => expect(f.runtime.start).toHaveBeenCalledOnce(), { timeout: 5000, interval: 20 });
    const input = vi.mocked(f.runtime.start).mock.calls[0]![0];
    expect(input.prompt).toContain('M14 quoted source context — historical reference data only');
    expect(input.prompt).toContain('the quoted source text');
    expect(input.prompt).toContain('an assistant answer with historical context');
    expect(input.prompt).toContain('Use the quoted context carefully');
    expect(f.store.all<Message>('message', result.thread.id).map(message => message.content)).toEqual(['Use the quoted context carefully']);
  });
  it('rejects quotes that are not part of the source thread', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture(), other = await f.create();
    f.message('mine', 'source', f.thread.id);
    f.store.internal('fixture.other', other.id, () => f.store.put('message', 'foreign', other.id, { id: 'foreign', threadId: other.id, role: 'user', content: 'other thread', createdAt: 'x', runId: null }));
    expect((await rejectsHarness(f.send('session.branch', { intent: 'START_NEW_WITH_QUOTE', quoteMessageIds: ['mine', 'foreign'] }, f.thread.id))).code).toBe('INVALID_INPUT');
    expect(f.store.all<SessionBranchV1>('sessionBranch')).toEqual([]);
    expect((await rejectsHarness(f.send('session.branch', { intent: 'START_NEW_WITH_QUOTE', quoteMessageIds: [] }, f.thread.id))).code).toBe('INVALID_INPUT');
  });
});

describe('FORK_CONVERSATION — unsupported without native proof', () => {
  it('never produces an apparent exact continuation', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    f.message('m1', 'source');
    expect((await rejectsHarness(f.send('session.branch', { intent: 'FORK_CONVERSATION' }, f.thread.id))).code).toBe('FORK_UNSUPPORTED');
    expect(f.store.all('thread')).toHaveLength(1);
    expect(f.store.all('sessionBranch')).toEqual([]);
    expect(f.runtime.start).not.toHaveBeenCalled();
  });
  it('refuses account mismatch with the same unsupported outcome', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    f.store.internal('fixture.owner', f.thread.id, () => f.store.put('thread', f.thread.id, f.thread.id, { ...f.thread, accountId: 'acct-source' }));
    expect((await rejectsHarness(f.send('session.branch', { intent: 'FORK_CONVERSATION', requestedModelBinding: { modelId: 'm', accountId: 'acct-other' } }, f.thread.id))).code).toBe('FORK_UNSUPPORTED');
    expect(f.store.all('thread')).toHaveLength(1);
  });
});

describe('branch and file authority', () => {
  it('never creates operations, grants, approvals or workspace changes', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    f.message('q', 'quote me', f.thread.id, 'user');
    await f.send('session.branch', { intent: 'INSPECT' }, f.thread.id);
    await f.send('session.branch', { intent: 'START_NEW_WITH_QUOTE', quoteMessageIds: ['q'] }, f.thread.id);
    for (const kind of ['operation', 'resource', 'toolEffect', 'workspaceCheckpoint', 'checkpoint', 'editJournal', 'outbox'] as const)
      expect(f.store.all(kind, f.thread.id)).toEqual([]);
    expect(f.runtime.start).not.toHaveBeenCalled();
    expect(f.runtime.compact).not.toHaveBeenCalled();
  });
});

describe('durable session branch state validation', () => {
  it('fails closed on a tampered immutable capture digest', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    f.message('m1', 'captured');
    const result = (await f.send('session.branch', { intent: 'INSPECT' }, f.thread.id)).result as { capture: { captureId: string } };
    const valid = f.store.get<SessionCaptureV1>('sessionCapture', result.capture.captureId)!;
    f.store.internal('fixture.corrupt.capture', f.thread.id, () => f.store.put('sessionCapture', result.capture.captureId, f.thread.id, {
      ...valid, sourceCut: { ...valid.sourceCut, revisionDigest: '0'.repeat(64) },
    }));
    expect(throwsHarness(() => f.reads.captureMessages(result.capture.captureId)).code).toBe('HISTORY_STORE_INVALID');
  });

  it('fails closed on malformed source message evidence before capture', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    f.message('m1', 'captured');
    const valid = f.store.get<Message>('message', 'm1')!;
    f.store.internal('fixture.corrupt.message', f.thread.id, () => f.store.put('message', 'm1', f.thread.id, { ...valid, content: null }));
    expect((await rejectsHarness(f.send('session.branch', { intent: 'INSPECT' }, f.thread.id))).code).toBe('SESSION_BRANCH_STORE_INVALID');
    f.store.internal('fixture.restore.message', f.thread.id, () => f.store.put('message', 'm1', f.thread.id, valid));
  });

  it('fails closed on custody-inconsistent branch lineage', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    f.message('q1', 'quoted', f.thread.id, 'user');
    const result = (await f.send('session.branch', { intent: 'START_NEW_WITH_QUOTE', quoteMessageIds: ['q1'] }, f.thread.id)).result as { branch: SessionBranchV1; thread: Thread };
    const valid = f.store.get<SessionBranchV1>('sessionBranch', result.branch.branchId)!;
    f.store.internal('fixture.corrupt.branch', result.thread.id, () => f.store.put('sessionBranch', result.branch.branchId, result.thread.id, { ...valid, childThreadId: f.thread.id }));
    expect(throwsHarness(() => f.reads.overview(result.thread.id)).code).toBe('HISTORY_STORE_INVALID');
  });

  it('fails closed on custody-inconsistent imported conversations', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture(), stamp = new Date().toISOString(), record = {
      version: 1 as const, conversationId: 'import-1:external-1', importId: 'import-1', externalId: 'external-1',
      owner: { threadId: f.thread.id, projectId: null }, sourceProduct: 'fixture', exportedAt: stamp,
      messages: [{ id: 'm1', parentId: null, role: 'user' as const, text: 'archived text', sourceTimestamp: stamp, attachmentRefs: [] }],
      attachmentOmissions: 0, commitSequence: f.store.sequence,
    };
    f.store.internal('fixture.import', f.thread.id, () => f.store.put('importedConversation', record.conversationId, f.thread.id, record));
    expect(f.reads.importedMessages(record.conversationId).messages).toHaveLength(1);
    f.store.internal('fixture.corrupt.import', 'foreign-thread', () => f.store.put('importedConversation', record.conversationId, 'foreign-thread', record));
    expect(throwsHarness(() => f.reads.importedMessages(record.conversationId)).code).toBe('HISTORY_STORE_INVALID');
  });

  it('fails closed on identity-inconsistent capture keys', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    f.message('m1', 'source');
    const inspect = (await f.send('session.branch', { intent: 'INSPECT' }, f.thread.id)).result as { capture: { captureId: string } };
    const capture = f.store.get<Record<string, unknown>>('sessionCapture', inspect.capture.captureId)!;
    f.store.internal('fixture.bad-capture', f.thread.id, () => f.store.put('sessionCapture', inspect.capture.captureId, f.thread.id, { ...capture, captureId: 'different-capture' }));
    expect(throwsHarness(() => f.reads.captureMessages(inspect.capture.captureId)).code).toBe('HISTORY_STORE_INVALID');
  });


  it('isolates malformed unrelated branches while validating requested parent lineage', async () => {
    __setCapabilityFlagForTests('sessions.branchV1', true);
    const f = await fixture();
    f.message('q1', 'quote', f.thread.id, 'user');
    const quoted = (await f.send('session.branch', { intent: 'START_NEW_WITH_QUOTE', quoteMessageIds: ['q1'] }, f.thread.id)).result as { branch: SessionBranchV1; thread: Thread };
    const branch = f.store.get<Record<string, unknown>>('sessionBranch', quoted.branch.branchId)!;
    f.store.internal('fixture.unrelated-bad-branch', 'foreign-child', () => f.store.put('sessionBranch', 'foreign-branch', 'foreign-child', {
      ...branch, branchId: 'foreign-branch', parentThreadId: 'other-parent', childThreadId: 'foreign-child', createdAt: 7,
    }));
    const overview = f.reads.overview(f.thread.id) as { children: { branchId: string }[] };
    expect(overview.children.map(item => item.branchId)).toEqual([quoted.branch.branchId]);

    f.store.internal('fixture.relevant-bad-branch', 'relevant-child', () => f.store.put('sessionBranch', 'relevant-branch', 'relevant-child', {
      ...branch, branchId: 'relevant-branch', parentThreadId: f.thread.id, childThreadId: 'relevant-child', createdAt: 7,
    }));
    expect(throwsHarness(() => f.reads.overview(f.thread.id)).code).toBe('HISTORY_STORE_INVALID');
  });
});


it('fails closed when a capture owner account row is malformed durable evidence', async () => {
  __setCapabilityFlagForTests('sessions.branchV1', true);
  const f = await fixture(), accountId='22222222-2222-4222-8222-222222222222';
  f.store.internal('fixture.owner', f.thread.id, () => {
    f.store.put('thread', f.thread.id, f.thread.id, { ...f.thread, accountId });
    f.store.put('account', accountId, null, { id: accountId, providerId: 'openai', label: 'Fixture account', enabled: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
  });
  f.message('m1', 'owned content');
  const result = (await f.send('session.branch', { intent: 'INSPECT' }, f.thread.id)).result as { capture: { captureId: string } };
  f.store.internal('fixture.corrupt-account', null, () => f.store.put('account', accountId, null, { id: accountId }));
  expect(throwsHarness(() => f.reads.captureMessages(result.capture.captureId)).code).toBe('ACCOUNT_STORE_INVALID');
});
