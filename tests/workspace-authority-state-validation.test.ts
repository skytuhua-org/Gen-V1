import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { Store } from '../packages/storage/store.ts';
import { readAgentFilePolicy, saveAgentFilePolicy } from '../packages/core/agent-file-policy-store.ts';
import { SplitWorkspaceRepository } from '../packages/core/split-workspace.ts';
import { createSplitWorkspaceLayout } from '../packages/core/split-workspace-layout.ts';
import { inspectTask } from '../packages/core/task-inspection.ts';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'workspace-authority-state-'));
  const store = new Store(root);
  cleanup.push(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  return store;
}

const invalid = expect.objectContaining({ code: 'WORKSPACE_AUTHORITY_STORE_INVALID' });

it('fails closed rather than weakening a malformed or miscustodied deny policy', () => {
  const store = fixture();
  store.internal('fixture', null, () => store.put('agentFilePolicy', 'global', null, { revision: 'corrupt', rules: '*.pem' }));
  expect(() => readAgentFilePolicy(store, 'global')).toThrow(invalid);
  expect(saveAgentFilePolicy(store, 'global', 0, '*.pem')).toMatchObject({ revision: 1 });
  expect(readAgentFilePolicy(store, 'global')).toMatchObject({ revision: 1, rules: ['*.pem'] });

  const isolated = fixture();
  isolated.internal('fixture', null, () => isolated.put('agentFilePolicy', 'global', 'thread-one', { revision: 1, rules: ['*.pem'] }));
  expect(() => readAgentFilePolicy(isolated, 'global')).toThrow(invalid);
});

it('rejects miscustodied personal split layout and history rows before use', () => {
  const store = fixture(), repository = new SplitWorkspaceRepository(store), layout = createSplitWorkspaceLayout('workspace');
  store.internal('fixture', null, () => {
    store.put('splitWorkspaceLayout', 'workspace', 'thread-one', layout);
    store.put('splitWorkspaceHistory', 'workspace', null, { undo: [], redo: [] });
  });
  expect(() => repository.read()).toThrow(invalid);

  const isolated = fixture(), isolatedRepository = new SplitWorkspaceRepository(isolated);
  isolated.internal('fixture', null, () => {
    isolated.put('splitWorkspaceLayout', 'workspace', null, layout);
    isolated.put('splitWorkspaceHistory', 'workspace', null, { undo: 'corrupt', redo: [] });
  });
  expect(() => isolatedRepository.read()).toThrow(invalid);
});

it('rejects forged thread ownership rows used to authorize split views', () => {
  const store = fixture(), repository = new SplitWorkspaceRepository(store);
  store.internal('fixture', null, () => store.put('thread', 'one', 'other', { id: 'one', projectId: 'project' }));
  expect(() => repository.command({
    id: 'open', type: 'split-workspace.view.open',
    payload: { workspaceId: 'workspace', baseRevision: 0, view: { id: 'chat', kind: 'thread', binding: { authority: { kind: 'local' }, threadId: 'one', projectId: 'project' } } },
  })).toThrow(invalid);
});

it('fails closed on malformed direct inspection rows and omits mismatched positive metadata', () => {
  const store = fixture();
  const operation = { id: 'operation', threadId: 'mine', revision: 1, kind: 'test', description: 'Inspect', status: 'succeeded', approved: true };
  store.internal('fixture', 'mine', () => {
    store.put('operation', 'operation', 'mine', { ...operation, approved: 'corrupt' });
    store.put('operation', 'mismatched', 'mine', { ...operation, id: 'different-body' });
  });
  expect(() => inspectTask(store, { id: 'mine' } as never, undefined, { operationId: 'operation' })).toThrow(invalid);

  const isolated = fixture();
  isolated.internal('fixture', 'mine', () => {
    isolated.put('operation', 'mismatched', 'mine', { ...operation, id: 'different-body' });
    isolated.put('operation', 'corrupt-summary', 'mine', { ...operation, id: 'corrupt-summary', approved: 'corrupt' });
    isolated.put('operation', 'numeric-approved', 'mine', { ...operation, id: 'numeric-approved', approved: 1 });
    isolated.put('operation', 'zero-revision', 'mine', { ...operation, id: 'zero-revision', revision: 0 });
    isolated.put('operation', 'valid-summary', 'mine', { ...operation, id: 'valid-summary' });
  });
  const summary = inspectTask(isolated, { id: 'mine' } as never, undefined, {});
  expect(summary).toHaveProperty('counts.operations', 1);
  expect(summary).toHaveProperty('operations[0].id', 'valid-summary');
});

it('fails closed with a controlled error for malformed inspection metadata JSON', () => {
  const store = fixture();
  const operation = { id: 'operation', threadId: 'mine', revision: 1, kind: 'test', description: 'Inspect', status: 'succeeded', approved: true };
  store.internal('fixture', 'mine', () => store.put('operation', 'operation', 'mine', operation));
  store.db.prepare('UPDATE entities SET body=? WHERE kind=? AND id=?').run('{malformed', 'operation', 'operation');
  expect(() => inspectTask(store, { id: 'mine' } as never, undefined, {})).toThrow(invalid);
});
