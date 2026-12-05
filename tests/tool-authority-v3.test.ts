import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { authorize, buildToolRegistry, ToolAuthority, TOOL_COVERAGE_NOTES } from '../packages/core/tool-authority.ts';
import { actionCommitment, privateArgumentCommitment, publicRedactedSummary, createToolEffectFlags, ToolEffectLedger } from '../packages/core/tool-effects.ts';
import { Store } from '../packages/storage/store.ts';
import { testEffectAuthenticator } from './fixtures/effect-authenticator.ts';
import { toolDefinitionSchema } from '../packages/contracts/tool-effects.ts';
import type { Operation, Thread } from '../packages/contracts/index.ts';
import type { ActorRole } from '../packages/contracts/tool-effects.ts';

afterEach(() => vi.restoreAllMocks());

const owner = { threadId: 't1', runId: 'r1', epoch: 1, projectId: 'p1', workspaceId: 'w1', accountBinding: 'acct-1' };
const current = { epoch: 1, runId: 'r1', accountId: 'acct-1', projectId: 'p1', workspaceId: 'w1' };

it('registers every classified host tool exactly once and rejects bad entries', () => {
  const registry = buildToolRegistry();
  const ids = registry.map(entry => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const name of ['repository_read', 'file_replace_prepare', 'task_delegate', 'integration_call', 'operation_execute', 'ui_present', 'task_finish', 'knowledge_publish'])
    expect(ids).toContain(name);
  expect(() => new ToolAuthority([...registry, registry[0]])).toThrowError(/Duplicate tool registration/);
  expect(() => toolDefinitionSchema.parse({ ...registry[0], allowedRoles: ['intruder'] })).toThrow();
  expect(() => toolDefinitionSchema.parse({ ...registry[0], risk: 'SOMETIMES' })).toThrow();
  expect(() => authority0().require('not_registered')).toThrowError(/UNREGISTERED_TOOL|not registered/i);
  function authority0() { return new ToolAuthority(registry); }
  expect(TOOL_COVERAGE_NOTES.some(note => note.includes('COVERAGE_GAP'))).toBe(true);
});

it('denies by role, owner revocation, account binding and scope drift', () => {
  const authority = new ToolAuthority(buildToolRegistry());
  const read = authority.require('repository_read');
  const ui = authority.require('ui_present');
  expect(authorize(ui, 'side', owner, current)).toEqual({ kind: 'DENY', reason: 'role_denied' });
  expect(authorize(read, 'run', { ...owner, epoch: 2 }, current)).toEqual({ kind: 'DENY', reason: 'owner_revoked' });
  expect(authorize(read, 'run', { ...owner, runId: 'r2' }, current)).toEqual({ kind: 'DENY', reason: 'owner_revoked' });
  expect(authorize(read, 'run', { ...owner, accountBinding: 'other' }, current)).toEqual({ kind: 'DENY', reason: 'account_mismatch' });
  expect(authorize(read, 'run', { ...owner, workspaceId: 'w2' }, current)).toEqual({ kind: 'DENY', reason: 'scope_changed' });
  expect(authorize(read, 'planning_child', owner, current)).toEqual({ kind: 'ALLOW' });
  expect(authorize(authority.require('agent_progress'), 'run', owner, current)).toEqual({ kind: 'DENY', reason: 'role_denied' });
});

it('requires explicit approval for mutating external bindings only', () => {
  const authority = new ToolAuthority(buildToolRegistry());
  expect(authorize(authority.require('task_delegate'), 'run', owner, current)).toEqual({ kind: 'REQUIRE_APPROVAL', reason: 'approval_required' });
  expect(authorize(authority.require('integration_call'), 'run', owner, current)).toEqual({ kind: 'REQUIRE_APPROVAL', reason: 'approval_required' });
  expect(authorize(authority.require('repository_read'), 'run', owner, current)).toEqual({ kind: 'ALLOW' });
  // Internal session-state writes and operation prepares stay admission-only;
  // the operation approval binds at the dispatch boundary.
  expect(authorize(authority.require('ui_present'), 'run', owner, current)).toEqual({ kind: 'ALLOW' });
  expect(authorize(authority.require('file_replace_prepare'), 'run', owner, current)).toEqual({ kind: 'ALLOW' });
});

it('binds the approval commitment to args, revision, account, workspace and epoch', () => {
  const operation: Operation = { id: 'op1', threadId: 't1', revision: 3, kind: 'file.replace', description: 'x', args: { path: 'a.txt' }, resourceIds: [], preconditions: { sha: 'abc' }, status: 'prepared', approved: true, createdAt: '' };
  const thread = { id: 't1', epoch: 1, runId: 'r1', accountId: 'acct-1', projectId: 'p1', workspaceId: 'w1' } as Thread;
  const base = actionCommitment(operation, thread);
  expect(actionCommitment({ ...operation, args: { path: 'b.txt' } }, thread)).not.toBe(base);
  expect(actionCommitment({ ...operation, revision: 4 }, thread)).not.toBe(base);
  expect(actionCommitment(operation, { ...thread, accountId: 'acct-2' })).not.toBe(base);
  expect(actionCommitment(operation, { ...thread, workspaceId: 'w2' })).not.toBe(base);
  expect(actionCommitment(operation, { ...thread, projectId: 'p2' })).not.toBe(base);
  expect(actionCommitment(operation, { ...thread, epoch: 2 })).not.toBe(base);
});

it('keeps rollout flags finite, host-owned and off by default', () => {
  const flags = createToolEffectFlags();
  expect(flags.snapshot()).toEqual({ 'audit.effectsV1': false, 'security.authorityV1': false });
  expect(() => flags.enabled('user.preferences' as never)).toThrow(/Unknown capability flag/);
  expect(() => createToolEffectFlags({ 'user.preferences': true } as never)).toThrow(/Unknown capability flag/);
});

it('commits arguments privately and redacts secret-looking values publicly', () => {
  const call = { name: 'file_replace_prepare', args: { resourceId: 'r', api_token: 's3cret-value', commandId: 'c1' } };
  const summary = publicRedactedSummary(call);
  expect(summary).not.toContain('s3cret-value');
  expect(summary).toContain('file_replace_prepare');
  expect(privateArgumentCommitment(call)).toBe(privateArgumentCommitment({ name: 'file_replace_prepare', args: { resourceId: 'r', api_token: 's3cret-value', commandId: 'different' } }));
});

it('builds a current per-entry host tool admission and lifecycle matrix', async () => {
  const registry = buildToolRegistry(), root = await mkdtemp(join(tmpdir(), 'tool-authority-matrix-'));
  const store = new Store(join(root, 'state'));
  const ledger = new ToolEffectLedger(store, new ToolAuthority(registry), createToolEffectFlags({ 'audit.effectsV1': true, 'security.authorityV1': true }), testEffectAuthenticator());
  const roles: ActorRole[] = ['user', 'run', 'planning_child', 'learning', 'side', 'background_read'];
  const matrixThread = { id: owner.threadId, epoch: owner.epoch, runId: owner.runId, accountId: owner.accountBinding, projectId: owner.projectId, workspaceId: owner.workspaceId } as Thread;
  try {
    const rows = [];
    for (const [index, entry] of registry.entries()) {
      const role = entry.allowedRoles[0], positive = authorize(entry, role, owner, current);
      const deniedRole = roles.find(candidate => !entry.allowedRoles.includes(candidate));
      expect(deniedRole).toBeDefined();
      expect(authorize(entry, deniedRole!, owner, current)).toEqual({ kind: 'DENY', reason: 'role_denied' });
      expect(authorize(entry, role, { ...owner, epoch: owner.epoch + 1 }, current)).toEqual({ kind: 'DENY', reason: 'owner_revoked' });

      const invocationId = 'matrix-' + index + '-' + entry.id;
      const invokeInput = { call: { name: entry.id, args: { commandId: invocationId } }, ctx: { threadId: owner.threadId, runId: owner.runId, epoch: owner.epoch }, thread: matrixThread, role };
      let lifecycle = 'SUCCEEDED_RECEIPT_PERSISTED';
      if (entry.approval === 'explicit') {
        await expect(ledger.invoke(invokeInput, async () => ({ unexpected: true }))).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
        expect(ledger.get(invocationId)?.state).toBe('PREPARED');
        lifecycle = 'NOT_RUN_APPROVAL_VEHICLE_MISSING';
      } else {
        await expect(ledger.invoke(invokeInput, async () => ({ tool: entry.id }))).resolves.toEqual({ tool: entry.id });
        expect(ledger.get(invocationId)?.state).toBe('SUCCEEDED');
      }

      const beforeRevocation = ledger.get(invocationId);
      await expect(ledger.invoke({ ...invokeInput, thread: { ...matrixThread, epoch: owner.epoch + 1 } }, async () => null)).rejects.toMatchObject({ code: 'AUTHORITY_DENIED' });
      expect(ledger.get(invocationId)).toEqual(beforeRevocation);

      let cancel = 'NOT_RUN_APPROVAL_VEHICLE_MISSING';
      if (entry.approval !== 'explicit') {
        const cancelId = invocationId + '-cancel';
        ledger.admit({ call: { name: entry.id, args: { commandId: cancelId } }, owner, definition: entry });
        ledger.settle(cancelId, { error: 'matrix cancellation' }, 'CANCELLED');
        const cancelled = ledger.get(cancelId);
        expect(cancelled?.state).toBe('CANCELLED');
        expect(cancelled?.transitions.map(transition => transition.to)).toEqual(['PREPARED', 'DISPATCHED', 'CANCELLED']);
        cancel = 'CANCELLED_RECEIPT_PERSISTED';
      }

      rows.push({
        tool: entry.id,
        risk: entry.risk,
        replayClass: entry.replayClass,
        executor: entry.executorBinding,
        approval: entry.approval,
        positiveAdmission: positive.kind,
        roleDeny: 'role_denied',
        ownerRevocation: 'owner_revoked',
        lifecycle,
        cancel,
        history: 'PRESERVED_AFTER_OWNER_REVOCATION',
      });
    }

    const coverageGaps = TOOL_COVERAGE_NOTES.filter(note => note.includes('COVERAGE_GAP'));
    const matrix = { generatedFrom: 'buildToolRegistry()', entries: rows, coverageGaps };
    expect(matrix.entries.map(row => row.tool)).toEqual(registry.map(entry => entry.id));
    expect(new Set(matrix.entries.map(row => row.tool)).size).toBe(registry.length);
    expect(matrix.coverageGaps.length).toBeGreaterThanOrEqual(2);
    for (const row of matrix.entries) {
      expect(row.positiveAdmission).toBe(row.approval === 'explicit' ? 'REQUIRE_APPROVAL' : 'ALLOW');
      expect(row.roleDeny).toBe('role_denied');
      expect(row.ownerRevocation).toBe('owner_revoked');
      expect(row.history).toBe('PRESERVED_AFTER_OWNER_REVOCATION');
      if (row.approval === 'explicit') expect(row.lifecycle).toBe('NOT_RUN_APPROVAL_VEHICLE_MISSING');
      else expect(row.cancel).toBe('CANCELLED_RECEIPT_PERSISTED');
    }
    console.info('TOOL_AUTHORITY_MATRIX ' + JSON.stringify(matrix));
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
