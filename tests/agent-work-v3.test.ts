import {afterEach, describe, expect, it, vi} from 'vitest';
import Ajv from 'ajv';
import {mkdtempSync, realpathSync, lstatSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../packages/storage/store.ts';
import type {ResourceGrant, RunContext, Thread} from '../packages/contracts/index.ts';
import {AgentWorkCoordinator, type AgentWorkChild, type AgentWorkSend} from '../packages/core/agent-work.ts';
import {agentResultJsonSchemaFor, CodeWorktreeResultV1Schema} from '../packages/contracts/agent-work.ts';
import {capabilityEnabled, __setCapabilityFlagForTests} from '../packages/core/capability-flags.ts';
import type {AgentWorkAdmissionV1, AgentWorkV1} from '../packages/contracts/agent-work.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  __setCapabilityFlagForTests('agents.workV1', undefined);
  __setCapabilityFlagForTests('workspace.writeDelegateV1', undefined);
  for (const close of cleanups.splice(0).reverse()) await close();
});

class FakeChild implements AgentWorkChild {
  sent: AgentWorkSend[] = [];
  cancelled = false;
  disposed = false;
  constructor(readonly supportsLiveSteer: boolean, private readonly onSend?: (input: AgentWorkSend) => Promise<void> | void) {}
  async send(input: AgentWorkSend) { this.sent.push(input); await this.onSend?.(input); return {inputId: input.inputId, owner: input.owner, receiptId: `fake:${input.inputId}`, entered: true as const}; }
  async cancel() { this.cancelled = true; }
  async dispose() { this.disposed = true; }
}

const outputSchema = {
  type: 'object',
  required: ['outcome', 'summary', 'evidenceRefs', 'requirementIds'],
  properties: {
    outcome: {enum: ['COMPLETED', 'INCOMPLETE', 'BLOCKED']},
    summary: {type: 'string'},
    evidenceRefs: {type: 'array'},
    requirementIds: {type: 'array'},
  },
};

function fixture(options: {
  steer?: boolean;
  flags?: Record<string, boolean>;
  roleProofs?: ConstructorParameters<typeof AgentWorkCoordinator>[0]['roleProofs'];
  roleHandlers?: ConstructorParameters<typeof AgentWorkCoordinator>[0]['roleHandlers'];
  resourceResolver?: ConstructorParameters<typeof AgentWorkCoordinator>[0]['resourceResolver'];
  globalBudget?: {tokens: number | null; ms: number | null};
  onSend?: (input: AgentWorkSend) => Promise<void> | void;
  grants?: Partial<ResourceGrant>[];
  runtimeFactory?: () => Promise<AgentWorkChild> | AgentWorkChild;
} = {}) {
  const base = realpathSync(tmpdir()), directory = mkdtempSync(join(base, 'agent-work-')), store = new Store(directory);
  const children: FakeChild[] = [];
  for (const [key, value] of Object.entries(options.flags ?? {'agents.workV1': true})) __setCapabilityFlagForTests(key as never, value as never);
  const coordinator = new AgentWorkCoordinator({
    store,
    assertRun: () => {},
    isEnabled: capabilityEnabled,
    roleProofs: options.roleProofs,
    roleHandlers: options.roleHandlers,
    resourceResolver: options.resourceResolver,
    globalBudget: options.globalBudget,
    runtimeFactory: options.runtimeFactory ?? (() => { const child = new FakeChild(options.steer ?? false, options.onSend); children.push(child); return child; }),
  });
  const parentThread: Thread = {id: 'parent-1', title: 'Parent', projectName: 'proj', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), status: 'working', epoch: 1, runId: 'run-1', modelId: 'test/model', sessionPath: null, accountId: 'acct-1', projectId: 'proj-1', workspaceId: 'ws-1'};
  const grants: ResourceGrant[] = (options.grants ?? [{}]).map((grant, i) => ({id: 'grant-' + i, threadId: parentThread.id, kind: 'project', path: 'C:/work/wt-' + i, label: 'g' + i, writable: true, createdAt: new Date().toISOString(), ...grant}));
  store.internal('fixture', parentThread.id, () => {
    store.put('thread', parentThread.id, parentThread.id, parentThread);
    for (const grant of grants) store.put('resource', grant.id, parentThread.id, grant);
  });
  cleanups.push(async () => {await coordinator.dispose(); store.close(); if (realpathSync(directory) !== resolve(directory) || !directory.startsWith(base + sep) || lstatSync(directory).isSymbolicLink()) throw Error('Unsafe fixture cleanup'); rmSync(directory, {recursive: true, force: true});});
  const ctx: RunContext = {threadId: parentThread.id, runId: 'run-1', epoch: 1};
  const admission = (over: Record<string, unknown> = {}, i = 0): AgentWorkAdmissionV1 => {
    const value: Record<string, unknown> = {
      commandId: 'admit-' + i + '-' + randomUUID().slice(0, 8), workId: 'work-' + i + '-' + randomUUID().slice(0, 8),
      role: 'PLAN_READ', childThreadId: 'child-' + i + '-' + randomUUID().slice(0, 8), prompt: 'Read and report.',
      expectedOutputSchema: outputSchema, grantSubset: grants.map(grant => grant.id), budget: {tokens: 100, ms: 5000}, ...over,
    };
    if (value.role === 'CODE_WORKTREE' && value.approvalId === undefined) value.approvalId = 'approval-fixture';
    return value as AgentWorkAdmissionV1;
  };
  return {store, coordinator, children, ctx, parentThread, grants, admission};
}

const validOutput = {outcome: 'COMPLETED', summary: 'done', evidenceRefs: [], requirementIds: ['r1']};

describe('AgentWorkV1 admission and role gates', () => {
  it('stays fully closed while agents.workV1 is off, including the registry default', async () => {
    expect(capabilityEnabled('agents.workV1')).toBe(false);
    const f = fixture({flags: {}});
    await expect(f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal)).rejects.toMatchObject({code: 'CAPABILITY_DENIED'});
    expect(f.store.all('agentWork')).toHaveLength(0);
  });
  it('admits read-only work, binds the child to parent grants with write rights stripped, and caps three slots', async () => {
    const f = fixture();
    const works: AgentWorkV1[] = [];
    for (let i = 0; i < 3; i++) works.push(await f.coordinator.admit(f.ctx, f.admission({}, i), new AbortController().signal));
    expect(works.map(work => work.state)).toEqual(['RUNNING', 'RUNNING', 'RUNNING']);
    expect(works[0].role).toBe('PLAN_READ');
    expect(f.children).toHaveLength(3);
    expect(f.children[0].sent[0]).toMatchObject({kind: 'START'});
    await expect(f.coordinator.admit(f.ctx, f.admission({}, 4), new AbortController().signal)).rejects.toMatchObject({code: 'AGENT_LIMIT'});
    // Read-only dispatch must not carry writable grants.
    const dispatched = f.coordinator.dispatchedGrants(works[0].workId)!;
    expect(dispatched.every(grant => grant.writable === false)).toBe(true);
  });
  it('rejects grant ids outside the parent thread and unknown grants before dispatch', async () => {
    const f = fixture();
    const other: ResourceGrant = {id: 'foreign', threadId: 'other-thread', kind: 'project', path: 'C:/elsewhere', label: 'x', writable: true, createdAt: new Date().toISOString()};
    f.store.internal('fixture', 'other-thread', () => f.store.put('resource', 'foreign', 'other-thread', other));
    await expect(f.coordinator.admit(f.ctx, f.admission({grantSubset: ['foreign']}), new AbortController().signal)).rejects.toMatchObject({code: 'CAPABILITY_DENIED'});
    await expect(f.coordinator.admit(f.ctx, f.admission({grantSubset: ['missing']}), new AbortController().signal)).rejects.toMatchObject({code: 'CAPABILITY_DENIED'});
    expect(f.children).toHaveLength(0);
  });
  it('exposes CODE_WORKTREE/QA as unavailable without their registered proofs while PLAN_READ continues', async () => {
    const f = fixture();
    expect(f.coordinator.roleAvailability(f.ctx, 'CODE_WORKTREE')).toMatchObject({available: false});
    expect(f.coordinator.roleAvailability(f.ctx, 'QA')).toMatchObject({available: false});
    expect(f.coordinator.roleAvailability(f.ctx, 'PLAN_READ')).toMatchObject({available: true});
    await expect(f.coordinator.admit(f.ctx, f.admission({role: 'CODE_WORKTREE'}), new AbortController().signal)).rejects.toMatchObject({code: 'ROLE_UNAVAILABLE'});
    await expect(f.coordinator.admit(f.ctx, f.admission({role: 'QA'}), new AbortController().signal)).rejects.toMatchObject({code: 'ROLE_UNAVAILABLE'});
    expect(await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal)).toMatchObject({state: 'RUNNING'});
  });
  it('admits CODE_WORKTREE only with the M08 write flag and a managed-worktree profile proof', async () => {
    __setCapabilityFlagForTests('agents.workV1', true);
    __setCapabilityFlagForTests('workspace.writeDelegateV1', true);
    const f = fixture({
      flags: {},
      roleProofs: {codeWorktree: () => ({worktreeId: 'wt-1', path: 'C:/work', profileDigest: 'a'.repeat(64)})},
    });
    const work = await f.coordinator.admit(f.ctx, f.admission({role: 'CODE_WORKTREE'}), new AbortController().signal);
    expect(work.role).toBe('CODE_WORKTREE');
    const dispatched = f.coordinator.dispatchedGrants(work.workId)!;
    expect(dispatched.some(grant => grant.writable)).toBe(true);
  });
  it('denies recursive spawn from a delegate child thread', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const childCtx: RunContext = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    await expect(f.coordinator.admit(childCtx, f.admission(), new AbortController().signal)).rejects.toMatchObject({code: 'CAPABILITY_DENIED'});
  });
  it('replays the durable receipt on a retried admit', async () => {
    const f = fixture();
    const spec = f.admission();
    const first = await f.coordinator.admit(f.ctx, spec, new AbortController().signal);
    const again = await f.coordinator.admit(f.ctx, spec, new AbortController().signal);
    expect(again.workId).toBe(first.workId);
    expect(f.children).toHaveLength(1);
  });
  it('refuses to overwrite an existing thread as a child', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    await expect(f.coordinator.admit(f.ctx, f.admission({childThreadId: work.childOwner.threadId}), new AbortController().signal))
      .rejects.toMatchObject({code: 'INVALID_AGENT_WORK'});
    expect(f.store.get<Thread>('thread', work.childOwner.threadId)).toMatchObject({kind: 'delegate'});
  });
  it('keeps the concurrent-slot cap per parent task, not store-wide', async () => {
    const f = fixture();
    for (let i = 0; i < 3; i++) await f.coordinator.admit(f.ctx, f.admission({}, i), new AbortController().signal);
    await expect(f.coordinator.admit(f.ctx, f.admission({}, 9), new AbortController().signal)).rejects.toMatchObject({code: 'AGENT_LIMIT'});
    // A different parent task still admits its own first child.
    const thread2: Thread = {...f.parentThread, id: 'parent-2'};
    f.store.internal('fixture.parent2', thread2.id, () => {
      f.store.put('thread', thread2.id, thread2.id, thread2);
      f.store.put('resource', 'g2', thread2.id, {...f.grants[0], id: 'g2', threadId: thread2.id});
    });
    const ctx2: RunContext = {threadId: thread2.id, runId: 'run-2', epoch: 1};
    const admitted = await f.coordinator.admit(ctx2, f.admission({grantSubset: ['g2']}, 7), new AbortController().signal);
    expect(admitted.state).toBe('RUNNING');
  });
  it('strips write rights on grants outside the proven worktree path', async () => {
    __setCapabilityFlagForTests('agents.workV1', true);
    __setCapabilityFlagForTests('workspace.writeDelegateV1', true);
    const f = fixture({
      flags: {},
      grants: [{}, {path: 'C:/elsewhere/sibling'}],
      roleProofs: {codeWorktree: () => ({worktreeId: 'wt-1', path: 'C:/work', profileDigest: 'a'.repeat(64)})},
    });
    const work = await f.coordinator.admit(f.ctx, f.admission({role: 'CODE_WORKTREE'}), new AbortController().signal);
    const dispatched = f.coordinator.dispatchedGrants(work.workId)!;
    expect(dispatched.find(grant => grant.id === f.grants[0].id)).toMatchObject({writable: true});
    expect(dispatched.find(grant => grant.id === f.grants[1].id)).toMatchObject({writable: false});
  });
});

describe('output schema, repair and verification', () => {
  it('compiles canonical role schemas with the coordinator Ajv and keeps their strict result fields', () => {
    const ajv = new Ajv({allErrors: true, strict: false, validateFormats: false});
    const result = {outcome: 'COMPLETED', summary: 'Fixture result', evidenceRefs: [], requirementIds: []};
    const roleFields = {
      PLAN_READ: {},
      RESEARCH_READ: {citationRefs: []},
      CODE_WORKTREE: {worktreeId: 'fixture-worktree', commits: []},
      QA: {observations: [{checkId: 'fixture-check', outcome: 'PASS', evidenceRef: null}]},
    } as const;
    for (const role of ['PLAN_READ', 'RESEARCH_READ', 'CODE_WORKTREE', 'QA'] as const) {
      const validate = ajv.compile(agentResultJsonSchemaFor(role));
      const output = {...result, ...roleFields[role]};
      expect(validate(output), role).toBe(true);
      expect(validate({...output, outcome: 'UNKNOWN'}), role).toBe(false);
      expect(validate({...output, extra: true}), role).toBe(false);
    }
  });

  it('settles the work even when child teardown is unconfirmed, then retries cleanup', async () => {
    const rejecting = new FakeChild(false);
    const cancel = vi.spyOn(rejecting, 'cancel').mockRejectedValueOnce(new Error('unconfirmed broker close'));
    const dispose = vi.spyOn(rejecting, 'dispose').mockRejectedValueOnce(new Error('unconfirmed broker close'));
    const f = fixture({runtimeFactory: () => rejecting});
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    f.coordinator.onChildEvent(work.workId, {type: 'error', threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch, message: 'upstream failed'});
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.coordinator.inspect(work.workId)).toMatchObject({state: 'FAILED', failureReason: 'RUNTIME_FAILURE'});
    await f.coordinator.dispose();
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(rejecting.disposed).toBe(true);
  });

  it('fails work when the child run settles without submitting a result', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    expect(work.state).toBe('RUNNING');
    f.coordinator.onChildEvent(work.workId, {type: 'settled', threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch});
    expect(f.coordinator.inspect(work.workId)).toMatchObject({state: 'FAILED', failureReason: 'RUNTIME_FAILURE'});
  });
  it('fails work on a runtime error event and keeps terminal work settled', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    f.coordinator.onChildEvent(work.workId, {type: 'error', threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch, message: 'upstream failed'});
    expect(f.coordinator.inspect(work.workId)).toMatchObject({state: 'FAILED', failureReason: 'RUNTIME_FAILURE'});
    // A second event for the already-terminal work is ignored, not re-failed.
    const revision = f.coordinator.inspect(work.workId)!.revision;
    f.coordinator.onChildEvent(work.workId, {type: 'error', threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch, message: 'late'});
    expect(f.coordinator.inspect(work.workId)!.revision).toBe(revision);
  });
  it('ignores child events whose run binding does not match the live run', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    f.coordinator.onChildEvent(work.workId, {type: 'settled', threadId: work.childOwner.threadId, runId: 'stale-run', epoch: work.childOwner.epoch});
    f.coordinator.onChildEvent(work.workId, {type: 'error', threadId: 'other-thread', runId: work.childOwner.runId!, epoch: work.childOwner.epoch, message: 'x'});
    expect(f.coordinator.inspect(work.workId)!.state).toBe('RUNNING');
  });

  it('repairs invalid output exactly once, then fails with OUTPUT_SCHEMA_INVALID and a private bounded artifact', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const child = f.children[0];
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    await f.coordinator.submitResult(work.workId, childRun, {outcome: 'DONE'});
    expect(f.coordinator.inspect(work.workId)).toMatchObject({state: 'RUNNING', repairAttempts: 1});
    expect(child.sent.filter(input => input.kind === 'REPAIR')).toHaveLength(1);
    expect(child.sent[1].text).toContain('outcome');
    await f.coordinator.submitResult(work.workId, childRun, {still: 'wrong'});
    const failed = f.coordinator.inspect(work.workId)!;
    expect(failed).toMatchObject({state: 'FAILED', failureReason: 'OUTPUT_SCHEMA_INVALID', repairAttempts: 1});
    const raw = f.coordinator.rawOutputArtifact(work.workId)!;
    expect(raw).toBeTruthy();
    expect(JSON.stringify(raw.value).length).toBeLessThanOrEqual(16 * 1024);
    expect(f.store.snapshot().data.some(record => String(record.id).includes(String(work.workId)))).toBe(false);
    await f.coordinator.submitResult(work.workId, childRun, validOutput);
    expect(f.coordinator.inspect(work.workId)!.state).toBe('FAILED');
  });
  it('records COMPLETED_REPORTED output and requires host evidence re-check for VERIFIED', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    // Trusted host verification record proving requirement r1.
    f.store.internal('fixture.evidence', f.parentThread.id, () => f.store.put('data', 'ev-ok', f.parentThread.id, {id: 'ev-ok', threadId: f.parentThread.id, revision: 1, value: {checkId: 'check-1', outcome: 'PASS', requirementId: 'r1'}, provenance: 'harness:verification', createdAt: new Date().toISOString()}));
    await f.coordinator.submitResult(work.workId, childRun, {...validOutput, evidenceRefs: [{id: 'ev-ok', revision: 1}]});
    expect(f.coordinator.inspect(work.workId)).toMatchObject({state: 'COMPLETED_REPORTED'});
    expect(f.coordinator.inspect(work.workId)!.outputRef).toMatchObject({revision: 1});
    await f.coordinator.verify(f.ctx, work.workId);
    expect(f.coordinator.inspect(work.workId)!.state).toBe('VERIFIED');
  });
  it('never upgrades fabricated evidence to VERIFIED', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    await f.coordinator.submitResult(work.workId, childRun, {...validOutput, evidenceRefs: [{id: 'invented', revision: 1}]});
    await expect(f.coordinator.verify(f.ctx, work.workId)).rejects.toMatchObject({code: 'INVALID_AGENT_EVIDENCE'});
    expect(f.coordinator.inspect(work.workId)!.state).toBe('COMPLETED_REPORTED');
  });
  it('verifies trusted evidence records belonging to the parent task', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    f.store.internal('fixture.evidence', f.parentThread.id, () => f.store.put('data', 'ev-1', f.parentThread.id, {id: 'ev-1', threadId: f.parentThread.id, revision: 1, value: {checkId: 'check-1', outcome: 'PASS', requirementId: 'r1'}, provenance: 'harness:verification', createdAt: new Date().toISOString()}));
    await f.coordinator.submitResult(work.workId, childRun, {...validOutput, evidenceRefs: [{id: 'ev-1', revision: 1}]});
    await f.coordinator.verify(f.ctx, work.workId);
    expect(f.coordinator.inspect(work.workId)!.state).toBe('VERIFIED');
  });
  // #2043 T02 fixtures: verify today only checks record existence, parent
  // thread and revision — trusted provenance, check outcome, nonempty
  // required evidence and evidence binding are unenforced. These
  // `it.fails` fixtures pin the desired contract; flip to `it` when the
  // typed evidence-verifier repair lands.
  const evidencePut = (f: ReturnType<typeof fixture>, id: string, value: unknown, provenance: string) =>
    f.store.internal('fixture.evidence', f.parentThread.id, () => f.store.put('data', id, f.parentThread.id, {id, threadId: f.parentThread.id, revision: 1, value, provenance, createdAt: new Date().toISOString()}));
  it('refuses to verify when required evidence is empty', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    await f.coordinator.submitResult(work.workId, childRun, {...validOutput, evidenceRefs: []});
    await expect(f.coordinator.verify(f.ctx, work.workId)).rejects.toMatchObject({code: 'INVALID_AGENT_EVIDENCE'});
    expect(f.coordinator.inspect(work.workId)!.state).toBe('COMPLETED_REPORTED');
  });
  it('refuses to verify on a model-authored evidence record', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    evidencePut(f, 'ev-model', {note: 'child wrote this itself'}, 'harness:agent-output');
    await f.coordinator.submitResult(work.workId, childRun, {...validOutput, evidenceRefs: [{id: 'ev-model', revision: 1}]});
    await expect(f.coordinator.verify(f.ctx, work.workId)).rejects.toMatchObject({code: 'INVALID_AGENT_EVIDENCE'});
    expect(f.coordinator.inspect(work.workId)!.state).toBe('COMPLETED_REPORTED');
  });
  it('refuses to verify on a failed or stale check result', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    evidencePut(f, 'ev-check', {checkId: 'check-1', outcome: 'FAIL', requirementId: 'r1'}, 'harness:verification');
    await f.coordinator.submitResult(work.workId, childRun, {...validOutput, evidenceRefs: [{id: 'ev-check', revision: 1}]});
    await expect(f.coordinator.verify(f.ctx, work.workId)).rejects.toMatchObject({code: 'INVALID_AGENT_EVIDENCE'});
    expect(f.coordinator.inspect(work.workId)!.state).toBe('COMPLETED_REPORTED');
  });
  it('refuses to verify a reported BLOCKED or INCOMPLETE outcome', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    evidencePut(f, 'ev-blocked', {note: 'host proof'}, 'harness:verification');
    await f.coordinator.submitResult(work.workId, childRun, {...validOutput, outcome: 'BLOCKED', evidenceRefs: [{id: 'ev-blocked', revision: 1}]});
    await expect(f.coordinator.verify(f.ctx, work.workId)).rejects.toMatchObject({code: 'INVALID_AGENT_EVIDENCE'});
    expect(f.coordinator.inspect(work.workId)!.state).toBe('COMPLETED_REPORTED');
  });
  it('refuses to verify evidence bound to a different requirement', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    // Real host verification record, but it proves 'r-other', not 'r1'.
    evidencePut(f, 'ev-other', {checkId: 'check-1', outcome: 'PASS', requirementId: 'r-other'}, 'harness:verification');
    await f.coordinator.submitResult(work.workId, childRun, {...validOutput, evidenceRefs: [{id: 'ev-other', revision: 1}]});
    await expect(f.coordinator.verify(f.ctx, work.workId)).rejects.toMatchObject({code: 'INVALID_AGENT_EVIDENCE'});
    expect(f.coordinator.inspect(work.workId)!.state).toBe('COMPLETED_REPORTED');
  });
});

describe('escalation, budget and authority', () => {
  it('denies direct, script, MCP and sibling-worktree escalation before any effect', async () => {
    const resolver = vi.fn();
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    for (const name of ['task_delegate', 'agent_work.admit', 'script.run', 'mcp.call', 'prepare_operation', 'fs.write', 'worktree.write']) {
      await expect(f.coordinator.invokeTool(work.workId, childRun, {name, args: {}})).rejects.toMatchObject({code: 'AGENT_TOOL_DENIED'});
    }
    // Naming a sibling run's context is denied before effects.
    await expect(f.coordinator.invokeTool(work.workId, {...childRun, runId: 'forged'}, {name: 'repository_read', args: {}})).rejects.toMatchObject({code: 'CANCELLED_RUN'});
    expect(resolver).not.toHaveBeenCalled();
  });
  it('permits read tools through the injected resolver without write rights', async () => {
    const resolver = vi.fn(async () => ({bytes: 4}));
    const f = fixture({resourceResolver: resolver});
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    const result = await f.coordinator.invokeTool(work.workId, childRun, {name: 'repository_read', args: {grantId: f.grants[0].id, path: 'a.txt'}});
    expect(result).toEqual({bytes: 4});
    expect(resolver).toHaveBeenCalledWith(expect.objectContaining({id: f.grants[0].id, writable: false}), false, {name: 'repository_read', args: {grantId: f.grants[0].id, path: 'a.txt', resourceId: f.grants[0].id}});
    await expect(f.coordinator.invokeTool(work.workId, childRun, {name: 'repository_read', args: {grantId: f.grants[0].id, path: 'a.txt', write: true}})).rejects.toMatchObject({code: 'AGENT_TOOL_DENIED'});
    expect(resolver).toHaveBeenCalledTimes(1);
  });
  it('rejects admission beyond the global reserved budget and counts failed and cancelled work', async () => {
    const f = fixture({globalBudget: {tokens: 150, ms: null}});
    await f.coordinator.admit(f.ctx, f.admission({budget: {tokens: 100, ms: null}}), new AbortController().signal);
    await expect(f.coordinator.admit(f.ctx, f.admission({budget: {tokens: 100, ms: null}}, 2), new AbortController().signal)).rejects.toMatchObject({code: 'AGENT_BUDGET_EXHAUSTED'});
    const ledger1 = f.coordinator.budgetLedger();
    expect(ledger1.reservedTokens).toBe(100);
    const work = f.coordinator.listForParent(f.ctx.threadId)[0];
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    await f.coordinator.submitResult(work.workId, childRun, {bad: 1});
    await f.coordinator.submitResult(work.workId, childRun, {bad: 2});
    expect(f.coordinator.inspect(work.workId)!.state).toBe('FAILED');
    const ledger2 = f.coordinator.budgetLedger();
    expect(ledger2.failed).toBe(1);
    expect(ledger2.reservedTokens).toBe(0);
  });
});

describe('stop, revocation, resume and restart', () => {
  it('revokes dispatch before cancelling children on parent stop and keeps late results historical', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    await f.coordinator.revokeForParent(f.ctx.threadId);
    expect(f.children[0].cancelled).toBe(true);
    expect(f.children[0].disposed).toBe(true);
    expect(f.coordinator.inspect(work.workId)!.state).toBe('CANCELLED');
    await f.coordinator.submitResult(work.workId, childRun, validOutput);
    expect(f.coordinator.inspect(work.workId)!.state).toBe('CANCELLED');
    expect(f.coordinator.lateArtifacts(work.workId)).toHaveLength(1);
  });
  it('resume creates a new child epoch and refuses stale account, project or grant bindings', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    await f.coordinator.stop(f.ctx, work.workId);
    expect(f.coordinator.inspect(work.workId)!.state).toBe('CANCELLED');
    const resumed = await f.coordinator.resume(f.ctx, work.workId);
    expect(resumed.childOwner.epoch).toBe(2);
    expect(resumed.childOwner.runId).not.toBe(work.childOwner.runId);
    expect(resumed.state).toBe('RUNNING');
    // Change the durable parent binding, then refuse resume as stale authority.
    await f.coordinator.stop(f.ctx, work.workId);
    f.store.internal('fixture.rebind', f.parentThread.id, () => {const t = f.store.get<Thread>('thread', f.parentThread.id)!; f.store.put('thread', t.id, t.id, {...t, accountId: 'other'});});
    await expect(f.coordinator.resume(f.ctx, work.workId)).rejects.toMatchObject({code: 'STALE_AGENT_AUTHORITY'});
    expect(f.coordinator.inspect(work.workId)!.state).toBe('CANCELLED');
    f.store.internal('fixture.rebind2', f.parentThread.id, () => {const t = f.store.get<Thread>('thread', f.parentThread.id)!; f.store.put('thread', t.id, t.id, {...t, accountId: 'acct-1', projectId: 'other-project'});});
    await expect(f.coordinator.resume(f.ctx, work.workId)).rejects.toMatchObject({code: 'STALE_AGENT_AUTHORITY'});
  });
  it('reconstructs the visible graph after restart from durable facts with interrupted non-terminal work', async () => {
    const f = fixture();
    const a = await f.coordinator.admit(f.ctx, f.admission({}, 1), new AbortController().signal);
    const b = await f.coordinator.admit(f.ctx, f.admission({}, 2), new AbortController().signal);
    const bRun = {threadId: b.childOwner.threadId, runId: b.childOwner.runId!, epoch: b.childOwner.epoch};
    await f.coordinator.submitResult(b.workId, bRun, validOutput);
    const recovered = new AgentWorkCoordinator({store: f.store, assertRun: () => {}, isEnabled: capabilityEnabled, runtimeFactory: () => new FakeChild(false)});
    recovered.recover();
    expect(f.coordinator.inspect(a.workId)!.state).toBe('INTERRUPTED');
    expect(f.coordinator.inspect(b.workId)!.state).toBe('COMPLETED_REPORTED');
    const graph = recovered.reconstruct(f.ctx.threadId);
    expect(graph.find(node => node.workId === a.workId)).toMatchObject({state: 'INTERRUPTED', childKnown: true});
    f.store.internal('fixture.remove-child', f.parentThread.id, () => f.store.remove('thread', a.childOwner.threadId));
    const graph2 = recovered.reconstruct(f.ctx.threadId);
    expect(graph2.find(node => node.workId === a.workId)!.childKnown).toBe(false);
    await recovered.dispose();
  });
  it('marks waiting human as an explicit state reachable only while live', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    f.coordinator.markWaitingHuman(f.ctx, work.workId);
    expect(f.coordinator.inspect(work.workId)!.state).toBe('WAITING_HUMAN');
    await f.coordinator.stop(f.ctx, work.workId);
    expect(() => f.coordinator.markWaitingHuman(f.ctx, work.workId)).toThrow();
  });
});

describe('live-steer semantics, revocation revalidation and dispatch race', () => {
  it('fences and tears down the live child when initial dispatch rejects', async () => {
    const child = new FakeChild(true, () => { throw new Error('synthetic START failure'); });
    const f = fixture({runtimeFactory: () => child});
    const spec = f.admission();
    await expect(f.coordinator.admit(f.ctx, spec, new AbortController().signal)).rejects.toMatchObject({code: 'RUNTIME_FAILURE'});
    expect(f.coordinator.inspect(spec.workId)).toMatchObject({state: 'FAILED', failureReason: 'RUNTIME_FAILURE'});
    expect(f.coordinator.supportsLiveSteer(spec.workId)).toBe(false);
    expect(child.cancelled).toBe(true);
    expect(child.disposed).toBe(true);
  });

  it('surfaces unconfirmed adapter cleanup and retains the child for shutdown retry', async () => {
    const child = new FakeChild(true);
    const cancelError = new Error('synthetic cancel failure');
    const disposeError = new Error('synthetic dispose failure');
    const cancel = vi.spyOn(child, 'cancel').mockRejectedValueOnce(cancelError);
    const dispose = vi.spyOn(child, 'dispose').mockRejectedValueOnce(disposeError);
    const f = fixture({runtimeFactory: vi.fn(() => new FakeChild(false)).mockReturnValueOnce(child)});
    const signal = new AbortController().signal;
    const work = await f.coordinator.admit(f.ctx, f.admission(), signal);
    await expect(f.coordinator.stop(f.ctx, work.workId)).rejects.toMatchObject({errors: [cancelError, disposeError]});
    expect(f.coordinator.inspect(work.workId)).toMatchObject({state: 'CANCELLED'});
    await expect(f.coordinator.resume(f.ctx, work.workId)).rejects.toMatchObject({errors: [cancelError, disposeError]});
    await f.coordinator.admit(f.ctx, f.admission({}, 1), signal);
    await f.coordinator.admit(f.ctx, f.admission({}, 2), signal);
    await expect(f.coordinator.admit(f.ctx, f.admission({}, 3), signal)).rejects.toMatchObject({code: 'AGENT_LIMIT'});
    await f.coordinator.dispose();
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it('treats cancellation failure as unconfirmed even when disposal succeeds', async () => {
    const child = new FakeChild(true), cancelError = Error('synthetic cancel failure');
    const cancel = vi.spyOn(child, 'cancel').mockRejectedValueOnce(cancelError);
    const f = fixture({runtimeFactory: () => child});
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    await expect(f.coordinator.stop(f.ctx, work.workId)).rejects.toMatchObject({errors: [cancelError]});
    await f.coordinator.dispose();
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(child.disposed).toBe(true);
  });

  it('keeps a resumed epoch live when the previous START acknowledgement rejects late', async () => {
    let rejectStart!: (error: Error) => void;
    const initialStart = new Promise<void>((_resolve, reject) => { rejectStart = reject; });
    const first = new FakeChild(true, () => initialStart);
    const next = new FakeChild(true);
    const f = fixture({runtimeFactory: vi.fn(() => next).mockReturnValueOnce(first)});
    const spec = f.admission();
    const pending = f.coordinator.admit(f.ctx, spec, new AbortController().signal);
    const observed = pending.then(() => null, error => error);
    await vi.waitFor(() => expect(first.sent).toHaveLength(1));
    await f.coordinator.stop(f.ctx, spec.workId);
    const resumed = await f.coordinator.resume(f.ctx, spec.workId);
    rejectStart(new Error('synthetic late START failure'));
    expect(await observed).toMatchObject({code: 'RUNTIME_FAILURE'});
    expect(f.coordinator.inspect(spec.workId)).toEqual(resumed);
    expect(next.cancelled).toBe(false);
    expect(next.disposed).toBe(false);
  });

  it.each(['stop', 'revoke'] as const)('does not acknowledge %s before a late child is closed', async action => {
    let resolveFactory!: (child: AgentWorkChild) => void;
    const factory = vi.fn(() => new Promise<AgentWorkChild>(resolve => { resolveFactory = resolve; }));
    const f = fixture({runtimeFactory: factory}), spec = f.admission();
    const admission = f.coordinator.admit(f.ctx, spec, new AbortController().signal);
    await vi.waitFor(() => expect(factory).toHaveBeenCalledOnce());
    const child = new FakeChild(false), disposeError = Error('synthetic late adapter disposal failure');
    vi.spyOn(child, 'dispose').mockRejectedValueOnce(disposeError);
    const stopping = action === 'stop' ? f.coordinator.stop(f.ctx, spec.workId) : f.coordinator.revokeForParent(f.ctx.threadId);
    const outcome = stopping.catch(error => error);
    resolveFactory(child);
    await admission;
    expect(child.sent).toHaveLength(0);
    expect(await outcome).toMatchObject({errors: [disposeError]});
    await f.coordinator.dispose();
    expect(child.disposed).toBe(true);
  });

  it('drains a child that arrives after coordinator shutdown without sending START', async () => {
    let resolveFactory!: (child: AgentWorkChild) => void;
    const factory = vi.fn(() => new Promise<AgentWorkChild>(resolve => { resolveFactory = resolve; }));
    const f = fixture({runtimeFactory: factory});
    const admission = f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    await vi.waitFor(() => expect(factory).toHaveBeenCalledOnce());
    const child = new FakeChild(false);
    let closed = false;
    const closing = f.coordinator.dispose().then(() => { closed = true; });
    await Promise.resolve();
    const waitedForOwner = !closed;
    resolveFactory(child);
    await admission;
    await closing;
    expect(waitedForOwner).toBe(true);
    expect(child.sent).toHaveLength(0);
    expect(child.disposed).toBe(true);
  });

  it('keeps steering queued-after-current when the adapter cannot live-steer', async () => {
    const f = fixture({steer: false});
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const record = await f.coordinator.sendInput(f.ctx, {inputId: 'in-steer', workId: work.workId, kind: 'STEER', text: 'go left', dedupeKey: 'k-steer'});
    expect(record.delivery).toBe('ACCEPTED');
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(f.children[0].sent.filter(input => input.kind === 'STEER')).toHaveLength(0);
    expect(f.coordinator.inbox.inspect('in-steer')).toMatchObject({delivery: 'ACCEPTED'});
  });
  it('live-steer adapter delivers steering into the active run and marks it ENTERED_RUNTIME', async () => {
    const f = fixture({steer: true});
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    await f.coordinator.sendInput(f.ctx, {inputId: 'in-steer2', workId: work.workId, kind: 'STEER', text: 'go left', dedupeKey: 'k-steer2'});
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(f.children[0].sent.filter(input => input.kind === 'STEER')).toHaveLength(1);
    expect(f.coordinator.inbox.inspect('in-steer2')).toMatchObject({delivery: 'ENTERED_RUNTIME'});
  });
  it('rejects a follow-up whose work is already terminal instead of returning a stale ACCEPTED snapshot', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    await f.coordinator.stop(f.ctx, work.workId);
    const record = await f.coordinator.sendInput(f.ctx, {inputId: 'in-late', workId: work.workId, kind: 'FOLLOW_UP', text: 'still there?', dedupeKey: 'k-late'});
    expect(record.delivery).toBe('REJECTED');
    expect(f.coordinator.inbox.inspect('in-late')).toMatchObject({delivery: 'REJECTED'});
  });
  it('never dispatches work cancelled while the runtime was still starting', async () => {
    let resolveFactory!: (child: AgentWorkChild) => void;
    const f = fixture({runtimeFactory: () => new Promise<AgentWorkChild>(resolve => { resolveFactory = resolve; })});
    const spec = f.admission();
    const pending = f.coordinator.admit(f.ctx, spec, new AbortController().signal);
    await vi.waitFor(() => expect(f.coordinator.inspect(spec.workId)).toBeTruthy());
    const revoking = f.coordinator.revokeForParent(f.ctx.threadId);
    const child = new FakeChild(false);
    resolveFactory(child);
    const work = await pending;
    await revoking;
    expect(work.state).toBe('CANCELLED');
    expect(child.disposed).toBe(true);
    expect(child.sent).toHaveLength(0);
  });
  it('keeps input ACCEPTED while startup is pending, then enters the same identity after adapter acknowledgment', async () => {
    let resolveFactory!: (child: AgentWorkChild) => void;
    const child = new FakeChild(false);
    const f = fixture({runtimeFactory: () => new Promise<AgentWorkChild>(resolve => { resolveFactory = resolve; })});
    const spec = f.admission();
    const admission = f.coordinator.admit(f.ctx, spec, new AbortController().signal);
    await vi.waitFor(() => expect(f.coordinator.inspect(spec.workId)).toBeTruthy());
    const record = await f.coordinator.sendInput(f.ctx, {inputId: 'in-starting', workId: spec.workId, kind: 'FOLLOW_UP', text: 'after current', dedupeKey: 'k-starting'});
    expect(record.delivery).toBe('ACCEPTED');
    resolveFactory(child);
    await admission;
    await vi.waitFor(() => expect(f.coordinator.inbox.inspect('in-starting')).toMatchObject({delivery: 'ENTERED_RUNTIME'}));
    expect(child.sent.filter(input => input.inputId === 'in-starting')).toHaveLength(1);
    expect(f.coordinator.inbox.text('in-starting')).toBe('after current');
  });

  it('marks entered input HANDLED only from the native input-processing boundary', async () => {
    const f = fixture();
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    await f.coordinator.sendInput(f.ctx, {inputId: 'in-native', workId: work.workId, kind: 'FOLLOW_UP', text: 'continue', dedupeKey: 'k-native'});
    await vi.waitFor(() => expect(f.coordinator.inbox.inspect('in-native')).toMatchObject({delivery: 'ENTERED_RUNTIME'}));
    expect(f.coordinator.inbox.inspect('in-native')!.delivery).not.toBe('HANDLED');
    f.coordinator.onChildEvent(work.workId, {type: 'input.processing', threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch, inputIds: ['in-native']});
    expect(f.coordinator.inbox.inspect('in-native')).toMatchObject({delivery: 'HANDLED'});
  });

  it('reconciles UNKNOWN from a native processing receipt without resending the prompt', async () => {
    const child = new FakeChild(false, input => { if (input.inputId === 'in-ambiguous') throw new Error('synthetic ambiguous acknowledgement'); });
    const f = fixture({runtimeFactory: () => child});
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    await f.coordinator.sendInput(f.ctx, {inputId: 'in-ambiguous', workId: work.workId, kind: 'FOLLOW_UP', text: 'continue', dedupeKey: 'k-ambiguous'});
    await vi.waitFor(() => expect(f.coordinator.inbox.inspect('in-ambiguous')).toMatchObject({delivery: 'UNKNOWN'}));
    f.coordinator.onChildEvent(work.workId, {type: 'input.processing', threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch, inputIds: ['in-ambiguous']});
    expect(f.coordinator.inbox.inspect('in-ambiguous')).toMatchObject({delivery: 'HANDLED'});
    expect(child.sent.filter(input => input.inputId === 'in-ambiguous')).toHaveLength(1);
  });

  it('denies cancellation after native dispatch begins and preserves adapter entry', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const child = new FakeChild(false, input => input.inputId === 'in-race' ? gate : undefined);
    const f = fixture({runtimeFactory: () => child});
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    await f.coordinator.sendInput(f.ctx, {inputId: 'in-race', workId: work.workId, kind: 'FOLLOW_UP', text: 'continue', dedupeKey: 'k-race'});
    await vi.waitFor(() => expect(child.sent.map(input => input.inputId)).toContain('in-race'));
    expect(() => f.coordinator.cancelInput(work.childOwner.threadId, 'in-race')).toThrow(/entered native dispatch/);
    release();
    await vi.waitFor(() => expect(f.coordinator.inbox.inspect('in-race')).toMatchObject({delivery: 'ENTERED_RUNTIME'}));
  });

  it('edits and reorders only ACCEPTED queue entries with exact revisions', async () => {
    let resolveFactory!: (child: AgentWorkChild) => void;
    const child = new FakeChild(false);
    const f = fixture({runtimeFactory: () => new Promise<AgentWorkChild>(resolve => { resolveFactory = resolve; })});
    const spec = f.admission();
    const admission = f.coordinator.admit(f.ctx, spec, new AbortController().signal);
    await vi.waitFor(() => expect(f.coordinator.inspect(spec.workId)).toBeTruthy());
    await f.coordinator.sendInput(f.ctx, {inputId: 'in-a', workId: spec.workId, kind: 'FOLLOW_UP', text: 'first', dedupeKey: 'k-a'});
    await f.coordinator.sendInput(f.ctx, {inputId: 'in-b', workId: spec.workId, kind: 'FOLLOW_UP', text: 'second', dedupeKey: 'k-b'});
    const edited = f.coordinator.editInput(spec.childThreadId, 'in-a', 'first edited', 1);
    expect(edited.textRef.revision).toBe(2);
    f.coordinator.reorderInputs(spec.childThreadId, ['in-b', 'in-a']);
    expect(f.coordinator.inbox.queue(spec.childThreadId).map(record => record.inputId)).toEqual(['in-b', 'in-a']);
    f.coordinator.reorderInputs(spec.childThreadId, ['in-a', 'in-b']);
    expect(f.coordinator.inbox.queue(spec.childThreadId).map(record => record.inputId)).toEqual(['in-a', 'in-b']);
    expect(() => f.coordinator.editInput(spec.childThreadId, 'in-a', 'stale edit', 1)).toThrow(/revision/);
    resolveFactory(child);
    await admission;
    await vi.waitFor(() => expect(f.coordinator.inbox.inspect('in-b')).toMatchObject({delivery: 'ENTERED_RUNTIME'}));
    await vi.waitFor(() => expect(f.coordinator.inbox.inspect('in-a')).toMatchObject({delivery: 'ENTERED_RUNTIME'}));
    expect(child.sent.map(input => input.inputId)).toEqual([`start:${spec.workId}`, 'in-a', 'in-b']);
    expect(child.sent.find(input => input.inputId === 'in-a')?.text).toBe('first edited');
  });

  it('denies child calls on grants the parent no longer holds', async () => {
    const resolver = vi.fn(async () => ({bytes: 4}));
    const f = fixture({resourceResolver: resolver});
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    f.store.internal('fixture.revoke', f.parentThread.id, () => f.store.remove('resource', f.grants[0].id));
    await expect(f.coordinator.invokeTool(work.workId, childRun, {name: 'repository_read', args: {grantId: f.grants[0].id, path: 'a.txt'}}))
      .rejects.toMatchObject({code: 'PERMISSION_REVOKED'});
    expect(resolver).not.toHaveBeenCalled();
  });
  it('re-derives write rights on resume instead of replaying the stale admission grants', async () => {
    __setCapabilityFlagForTests('agents.workV1', true);
    __setCapabilityFlagForTests('workspace.writeDelegateV1', true);
    const f = fixture({
      flags: {},
      roleProofs: {codeWorktree: () => ({worktreeId: 'wt-1', path: 'C:/work', profileDigest: 'a'.repeat(64)})},
    });
    const work = await f.coordinator.admit(f.ctx, f.admission({role: 'CODE_WORKTREE'}), new AbortController().signal);
    expect(f.coordinator.dispatchedGrants(work.workId)!.some(grant => grant.writable)).toBe(true);
    await f.coordinator.stop(f.ctx, work.workId);
    // The parent loses write rights on the grant between stop and resume.
    f.store.internal('fixture.dewrite', f.parentThread.id, () => {
      const grant = f.store.get<ResourceGrant>('resource', f.grants[0].id)!;
      f.store.put('resource', grant.id, f.parentThread.id, {...grant, writable: false});
    });
    const resumed = await f.coordinator.resume(f.ctx, work.workId);
    expect(resumed.state).toBe('RUNNING');
    expect(f.coordinator.dispatchedGrants(resumed.workId)!.every(grant => grant.writable === false)).toBe(true);
  });
});

describe('result contract and lifetime budget', () => {
  it('accepts real 40-hex git commits in code-worktree results', () => {
    expect(() => CodeWorktreeResultV1Schema.parse({...validOutput, worktreeId: 'wt-1', commits: ['a'.repeat(40)]})).not.toThrow();
    expect(() => CodeWorktreeResultV1Schema.parse({...validOutput, worktreeId: 'wt-1', commits: ['a'.repeat(64)]})).toThrow();
  });
  it('counts completed work against the lifetime global budget', async () => {
    const f = fixture({globalBudget: {tokens: 150, ms: null}});
    const work = await f.coordinator.admit(f.ctx, f.admission({budget: {tokens: 100, ms: null}}), new AbortController().signal);
    const childRun = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
    await f.coordinator.submitResult(work.workId, childRun, validOutput);
    expect(f.coordinator.budgetLedger()).toMatchObject({spentTokens: 100, reservedTokens: 0});
    await expect(f.coordinator.admit(f.ctx, f.admission({budget: {tokens: 60, ms: null}}, 2), new AbortController().signal))
      .rejects.toMatchObject({code: 'AGENT_BUDGET_EXHAUSTED'});
  });
});

describe('M09-04 atomic admission and resume budgets', () => {
  it('rechecks the three-slot cap after awaited proof validation, so concurrent admits cannot exceed it', async () => {
    __setCapabilityFlagForTests('agents.workV1', true);
    __setCapabilityFlagForTests('workspace.writeDelegateV1', true);
    let release!: () => void, calls = 0;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const proof = {worktreeId: 'wt-1', path: 'C:/work', profileDigest: 'a'.repeat(64)};
    const f = fixture({flags: {}, roleProofs: {codeWorktree: async () => { if (++calls === 4) release(); await barrier; return proof; }}});
    const admits = await Promise.allSettled(
      Array.from({length: 4}, (_, i) => f.coordinator.admit(f.ctx, f.admission({role: 'CODE_WORKTREE'}, i), new AbortController().signal)),
    );
    const dispatched = admits.filter(result => result.status === 'fulfilled');
    expect(dispatched).toHaveLength(3);
    expect(f.children).toHaveLength(3);
    expect(admits.filter(result => result.status === 'rejected').map(result => (result as PromiseRejectedResult).reason?.code)).toEqual(['AGENT_LIMIT']);
  });
  it('rejects a racing admit whose reservation would over-commit the token budget', async () => {
    __setCapabilityFlagForTests('agents.workV1', true);
    __setCapabilityFlagForTests('workspace.writeDelegateV1', true);
    let release!: () => void, calls = 0;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const proof = {worktreeId: 'wt-1', path: 'C:/work', profileDigest: 'a'.repeat(64)};
    const f = fixture({flags: {}, globalBudget: {tokens: 15, ms: null}, roleProofs: {codeWorktree: async () => { if (++calls === 2) release(); await barrier; return proof; }}});
    // Both admits pass the pre-await budget check (0 + 10 <= 15) while the
    // barrier holds; only the inner transaction re-verification can stop the
    // second one from over-reserving.
    const admits = await Promise.allSettled(
      Array.from({length: 2}, (_, i) => f.coordinator.admit(f.ctx, f.admission({role: 'CODE_WORKTREE', budget: {tokens: 10, ms: null}}, i), new AbortController().signal)),
    );
    expect(admits.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(admits.filter(result => result.status === 'rejected').map(result => (result as PromiseRejectedResult).reason?.code)).toEqual(['AGENT_BUDGET_EXHAUSTED']);
    expect(f.coordinator.budgetLedger()).toMatchObject({reservedTokens: 10});
  });
  it('reserves the wall-time budget again on resume, refusing an exhausted-ms ledger', async () => {
    const f = fixture({globalBudget: {tokens: 1000, ms: 15}});
    const work = await f.coordinator.admit(f.ctx, f.admission({budget: {tokens: 10, ms: 10}}), new AbortController().signal);
    await f.coordinator.stop(f.ctx, work.workId);
    expect(f.coordinator.budgetLedger()).toMatchObject({spentTokens: 10, spentMs: 10, reservedMs: 0});
    // Tokens still fit (10+10 <= 1000) but wall-time is exhausted (10+10 > 15):
    // the resume reservation must reject instead of silently exceeding the cap.
    await expect(f.coordinator.resume(f.ctx, work.workId)).rejects.toMatchObject({code: 'AGENT_BUDGET_EXHAUSTED'});
    expect(f.coordinator.inspect(work.workId)!.state).toBe('CANCELLED');
  });
});
