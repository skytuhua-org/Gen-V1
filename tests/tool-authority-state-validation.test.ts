import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { Store, digest } from '../packages/storage/store.ts';
import { createRepositoryMapReader } from '../packages/core/repository-map-host.ts';
import { ToolDisclosure } from '../packages/core/tool-disclosure.ts';
import { ToolAuthority } from '../packages/core/tool-authority.ts';
import { ToolEffectReadModels } from '../packages/core/tool-effect-read-models.ts';
import { toolSchemas } from '../packages/capabilities/schemas.ts';
import type { ToolEffectRecord } from '../packages/contracts/tool-effects.ts';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });
function state() {
  const root = mkdtempSync(join(tmpdir(), 'tool-authority-state-')), store = new Store(join(root, 'profile'));
  cleanup.push(() => { if (store.db.isOpen) store.close(); rmSync(root, { recursive: true, force: true }); });
  return store;
}
const owner = { threadId: 'thread', runId: 'run', epoch: 1, projectId: null, workspaceId: null, accountBinding: null };

it('rejects malformed resource rows before repository-map custody decisions', async () => {
  const store = state();
  store.internal('fixture', 'thread', () => store.put('resource', 'project', 'thread', { id: 'project', threadId: 'thread', kind: 'project', path: 'C:/project', label: 'Project', writable: 'yes', createdAt: '2026-01-01T00:00:00Z' }));
  await expect(createRepositoryMapReader().read({ store, ctx: { threadId: 'thread', runId: 'run', epoch: 1 }, signal: new AbortController().signal, owner: () => ({ id: 'thread', runId: 'run', epoch: 1, status: 'working' }) as never }, { resourceId: 'project', paths: ['index.ts'] }, value => value)).rejects.toMatchObject({ code: 'TOOL_AUTHORITY_STORE_INVALID' });
});

it('rejects malformed disclosure records before program tool authority use', () => {
  const store = state(), parameters = z.toJSONSchema(toolSchemas.repository_read) as Record<string, unknown>;
  const authority = new ToolAuthority([{ id: 'repository_read', version: 1, schemaDigest: digest(parameters), risk: 'READ', replayClass: 'READ_RETRYABLE', allowedRoles: ['run'], executorBinding: 'read', approval: 'none' }]);
  const disclosure = new ToolDisclosure(store, authority, { currentOwner: () => owner });
  store.internal('corrupt', 'thread', () => store.put('programToolDisclosure', digest(owner), 'thread', { version: 1, owner: 'corrupt', definitions: {} }));
  expect(() => disclosure.require(owner, 'repository_read')).toThrow(expect.objectContaining({ code: 'TOOL_AUTHORITY_STORE_INVALID' }));
});

it('rejects malformed tool-effect evidence before read-model exposure', () => {
  const store = state(), reader = new ToolEffectReadModels(store);
  cleanup.push(() => reader.dispose());
  const thread = { id: 'thread', accountId: null, projectId: null, workspaceId: null };
  const effect: ToolEffectRecord = { effectId: 'effect', invocationId: 'inv', attemptId: 1, parentInvocationId: null, owner, threadId: 'thread', toolId: 'repository_read', definitionDigest: 'a'.repeat(64), privateArgumentCommitment: 'b'.repeat(64), publicRedactedSummary: 'fixture', targetPreconditions: [], approvalId: null, state: 'DISPATCHED', providerReceiptRef: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', transitions: [] };
  store.internal('fixture', 'thread', () => store.put('thread', 'thread', 'thread', thread));
  store.internal('toolEffect.admitted', 'thread', () => { store.put('toolEffect', 'inv', 'thread', effect); return { invocationId: 'inv', state: 'DISPATCHED' }; });
  expect(reader.context({ threadId: 'thread' }).threadId).toBe('thread');
  store.internal('corrupt', 'thread', () => store.put('toolEffect', 'inv', 'thread', { ...effect, attemptId: 'corrupt' }));
  expect(() => reader.context({ threadId: 'thread' })).toThrow(expect.objectContaining({ code: 'TOOL_AUTHORITY_STORE_INVALID' }));
});


it.each(['event payload', 'effect body'])('rejects invalid durable JSON before ledger capture: %s', target => {
  const store = state(), reader = new ToolEffectReadModels(store);
  cleanup.push(() => reader.dispose());
  const thread = { id: 'thread', accountId: null, projectId: null, workspaceId: null };
  const effect: ToolEffectRecord = { effectId: 'effect', invocationId: 'inv', attemptId: 1, parentInvocationId: null, owner, threadId: 'thread', toolId: 'repository_read', definitionDigest: 'a'.repeat(64), privateArgumentCommitment: 'b'.repeat(64), publicRedactedSummary: 'fixture', targetPreconditions: [], approvalId: null, state: 'DISPATCHED', providerReceiptRef: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', transitions: [] };
  store.internal('fixture', 'thread', () => store.put('thread', 'thread', 'thread', thread));
  store.internal('toolEffect.admitted', 'thread', () => { store.put('toolEffect', 'inv', 'thread', effect); return { invocationId: 'inv', state: 'DISPATCHED' }; });
  if (target === 'event payload') store.db.prepare('UPDATE events SET payload=? WHERE thread_id=?').run('{malformed', 'thread');
  else store.db.prepare('UPDATE entities SET body=? WHERE kind=? AND id=?').run('{malformed', 'toolEffect', 'inv');
  expect(() => reader.context({ threadId: 'thread' })).toThrow(expect.objectContaining({ code: 'TOOL_AUTHORITY_STORE_INVALID' }));
});


it('keeps ledger capture available when malformed effect rows have no positive admission witness', () => {
  const store = state(), reader = new ToolEffectReadModels(store);
  cleanup.push(() => reader.dispose());
  const thread = { id: 'thread', accountId: null, projectId: null, workspaceId: null };
  const effect: ToolEffectRecord = { effectId: 'effect', invocationId: 'inv', attemptId: 1, parentInvocationId: null, owner, threadId: 'thread', toolId: 'repository_read', definitionDigest: 'a'.repeat(64), privateArgumentCommitment: 'b'.repeat(64), publicRedactedSummary: 'fixture', targetPreconditions: [], approvalId: null, state: 'DISPATCHED', providerReceiptRef: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', transitions: [] };
  store.internal('fixture', 'thread', () => store.put('thread', 'thread', 'thread', thread));
  store.internal('toolEffect.admitted', 'thread', () => { store.put('toolEffect', 'inv', 'thread', effect); return { invocationId: 'inv', state: 'DISPATCHED' }; });
  store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('toolEffect', 'orphan', 'thread', '{malformed');
  expect(reader.context({ threadId: 'thread' }).threadId).toBe('thread');
});
