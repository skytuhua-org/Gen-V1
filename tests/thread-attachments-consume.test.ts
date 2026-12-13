import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Service } from '../packages/core/service.ts';
import { Store } from '../packages/storage/store.ts';
import type { Message, ResourceGrant, RuntimeAdapter, StartRun, Thread } from '../packages/contracts/index.ts';
import { createSharedAgentComposers, type ConversationComposerTarget, type ParentSend } from '../apps/web/src/agents-workspace/composer.ts';

const journalRecords = vi.hoisted(() => new Map<string, { value: unknown; generation: string }>());
vi.mock('../apps/web/src/journal', () => ({
  journalEntries: async () => [...journalRecords].map(([key, record]) => ({ key, record })),
  journalReadRecord: async (key: string) => journalRecords.get(key),
  journalWrite: async (key: string, value: unknown) => {
    const generation = crypto.randomUUID();
    journalRecords.set(key, { value, generation });
    return generation;
  },
  journalGeneration: (key: string) => journalRecords.get(key)?.generation,
  journalSubscribe: () => () => {},
  journalCompareAndSwap: async (key: string, generation: string, value: unknown) => {
    if (journalRecords.get(key)?.generation !== generation) return false;
    journalRecords.set(key, { value, generation: crypto.randomUUID() });
    return true;
  },
}));

const cleanups: (() => Promise<void>)[] = [];
beforeEach(() => { journalRecords.clear(); });
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setupService() {
  const base = mkdtempSync(join(tmpdir(), 'harness-attach-'));
  const store = new Store(join(base, 'state'));
  const runs: StartRun[] = [];
  const runtime: RuntimeAdapter = {
    configure: () => {},
    models: async () => [{ id: 'test/model', provider: 'test', name: 'Test model' }],
    start: async run => { runs.push(run); },
    followUp: async () => {},
    cancel: async () => {},
    compact: async () => {},
    history: async () => [],
    dispose: async () => {},
  };
  const service = new Service(store, runtime);
  await service.recover();
  cleanups.push(async () => {
    await service.dispose();
    store.close();
    rmSync(base, { recursive: true, force: true });
  });
  const send = (type: string, payload: Record<string, unknown> = {}, threadId?: string, id = crypto.randomUUID()) =>
    service.command({ id, type, payload, threadId });
  const thread = (await send('thread.create', { title: 'Attachments' })).result as Thread;
  const upload = async (name: string, body: string, targetThreadId = thread.id) =>
    (await send('resource.upload', { name, base64: Buffer.from(body).toString('base64') }, targetThreadId)).result as ResourceGrant;
  return { base, store, service, send, threadId: thread.id, upload, runs };
}

describe('thread attachment send transaction (#2232)', () => {
  it('consumes accepted attachments atomically, persists message metadata, keeps grants readable and pins runtime resources', async () => {
    const x = await setupService();
    const projectFile = join(x.base, 'notes.txt');
    writeFileSync(projectFile, 'persistent file');
    const persistent = (await x.send('resource.grant', { path: projectFile, kind: 'file', writable: false }, x.threadId)).result as ResourceGrant;
    const first = await x.upload('agreement.pdf', '%PDF-1.4');
    const second = await x.upload('mark.png', 'PNG');
    const late = await x.upload('next-draft.txt', 'for next message');

    const commandId = crypto.randomUUID();
    const receipt = await x.send('message.send', {
      content: 'Review these files',
      modelId: 'test/model',
      attachmentIds: [first.id, second.id],
    }, x.threadId, commandId);

    const { messageId } = receipt.result as { messageId: string; inputId: string };
    const message = x.store.get<Message>('message', messageId);
    expect(message?.attachments).toEqual([
      { id: first.id, label: 'agreement.pdf', writable: false },
      { id: second.id, label: 'mark.png', writable: false },
    ]);

    expect(x.store.get<ResourceGrant>('resource', first.id)?.consumedByInputId).toBe(commandId);
    expect(x.store.get<ResourceGrant>('resource', second.id)?.consumedByInputId).toBe(commandId);
    expect(x.store.get<ResourceGrant>('resource', late.id)?.consumedByInputId).toBeUndefined();
    expect(x.store.get<ResourceGrant>('resource', persistent.id)?.consumedByInputId).toBeUndefined();

    // Underlying grants remain readable for the sent message / download route.
    await expect(x.service.resolveResource(x.threadId, first.id)).resolves.toBe(first.path);
    await expect(x.service.resolveResource(x.threadId, second.id)).resolves.toBe(second.path);

    // Exact replay returns the original receipt without failing on consumed IDs or duplicating messages.
    const replay = await x.send('message.send', {
      content: 'Review these files',
      modelId: 'test/model',
      attachmentIds: [first.id, second.id],
    }, x.threadId, commandId);
    expect(replay.result).toEqual(receipt.result);
    expect(x.store.all<Message>('message', x.threadId).filter(m => m.role === 'user')).toHaveLength(1);

    // Runtime receives persistent grants + consumed attachments, but not unsubmitted late draft attachments.
    await expect.poll(() => x.runs.length).toBe(1);
    const runIds = x.runs[0]!.resources.map(r => r.id);
    expect(runIds).toContain(persistent.id);
    expect(runIds).toContain(first.id);
    expect(runIds).toContain(second.id);
    expect(runIds).not.toContain(late.id);
  });

  it('accepts an explicit empty attachmentIds list without consuming pending attachments', async () => {
    const x = await setupService();
    const pending = await x.upload('later.txt', 'later');
    const receipt = await x.send('message.send', {
      content: 'No files attached here',
      modelId: 'test/model',
      attachmentIds: [],
    }, x.threadId);
    const { messageId } = receipt.result as { messageId: string };
    expect(x.store.get<Message>('message', messageId)?.attachments).toBeUndefined();
    expect(x.store.get<ResourceGrant>('resource', pending.id)?.consumedByInputId).toBeUndefined();
  });

  it('rejects foreign, consumed, persistent-kind, duplicate and missing attachment IDs without mutating valid drafts', async () => {
    const x = await setupService();
    const otherThread = (await x.send('thread.create', { title: 'Other' })).result as Thread;
    const valid = await x.upload('valid.txt', 'ok');
    const foreign = await x.upload('foreign.txt', 'nope', otherThread.id);
    const consumed = await x.upload('used.txt', 'used');
    const fileGrantPath = join(x.base, 'grant.txt');
    writeFileSync(fileGrantPath, 'grant');
    const fileGrant = (await x.send('resource.grant', { path: fileGrantPath, kind: 'file', writable: false }, x.threadId)).result as ResourceGrant;

    await x.send('message.send', { content: 'Consume first', modelId: 'test/model', attachmentIds: [consumed.id] }, x.threadId);

    for (const badIds of [
      [valid.id, foreign.id],
      [valid.id, consumed.id],
      [valid.id, fileGrant.id],
      [valid.id, valid.id],
      [valid.id, 'missing-attachment-id'],
    ]) {
      await expect(x.send('message.send', {
        content: 'Should reject',
        modelId: 'test/model',
        attachmentIds: badIds,
      }, x.threadId)).rejects.toMatchObject({ code: 'INVALID_INPUT', details: { sendAccepted: false } });
      expect(x.store.get<ResourceGrant>('resource', valid.id)?.consumedByInputId).toBeUndefined();
    }
  });

  it('preserves legacy behavior when attachmentIds is omitted', async () => {
    const x = await setupService();
    const pending = await x.upload('legacy.txt', 'legacy');
    const receipt = await x.send('message.send', { content: 'Legacy caller', modelId: 'test/model' }, x.threadId);
    const { messageId } = receipt.result as { messageId: string };
    expect(x.store.get<Message>('message', messageId)?.attachments).toBeUndefined();
    expect(x.store.get<ResourceGrant>('resource', pending.id)?.consumedByInputId).toBeUndefined();
    await expect.poll(() => x.runs.length).toBe(1);
    expect(x.runs[0]!.resources.map(r => r.id)).toContain(pending.id);
  });

  it('retains exact attachmentIds in the shared composer journal across loss-of-receipt retries', async () => {
    const threadId = `attach-journal-${crypto.randomUUID()}`;
    const target: ConversationComposerTarget = { kind: 'conversation', threadId, modelId: 'test/model', working: false };
    const sent: ParentSend[] = [];
    let shouldFail = true;
    const composers = createSharedAgentComposers({
      sendParent: async input => {
        sent.push(input);
        if (shouldFail) throw new Error('network dropped');
      },
      stopParent: async () => {},
    });
    cleanups.push(async () => { composers.dispose(); });

    await composers.prepare(target);
    await composers.edit(target, 'Send with files');
    await composers.submit(target, {
      submission: { content: 'Send with files', generation: undefined, attachmentIds: ['att-1', 'att-2'], skills: [] },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.attachmentIds).toEqual(['att-1', 'att-2']);
    expect(composers.getSnapshot(target).retry).toBe(true);

    const persisted = journalRecords.get(`agents-pending:${threadId}`)?.value as { commandId: string; attachmentIds?: string[] } | undefined;
    expect(persisted?.commandId).toBe(sent[0]!.commandId);
    expect(persisted?.attachmentIds).toEqual(['att-1', 'att-2']);

    // Simulate reload: a fresh composer instance restores the frozen commandId + attachmentIds.
    shouldFail = false;
    const restored = createSharedAgentComposers({
      sendParent: async input => { sent.push(input); },
      stopParent: async () => {},
    });
    cleanups.push(async () => { restored.dispose(); });
    await restored.prepare(target);
    expect(restored.getSnapshot(target).retry).toBe(true);
    await restored.submit(target, {
      submission: { content: 'Ignored', generation: undefined, attachmentIds: ['att-3'], skills: [] },
    });
    expect(sent).toHaveLength(2);
    expect(sent[1]!.commandId).toBe(sent[0]!.commandId);
    expect(sent[1]!.attachmentIds).toEqual(['att-1', 'att-2']);
    expect(restored.getSnapshot(target).retry).toBe(false);
    expect(journalRecords.get(`agents-pending:${threadId}`)?.value).toBeNull();
  });
});
