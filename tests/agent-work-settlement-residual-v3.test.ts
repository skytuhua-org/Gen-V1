import {afterEach, describe, expect, it, vi} from 'vitest';
import {mkdtempSync, realpathSync, lstatSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../packages/storage/store.ts';
import type {ResourceGrant, RunContext, Thread} from '../packages/contracts/index.ts';
import {AgentWorkCoordinator, type AgentWorkChild, type AgentWorkSend} from '../packages/core/agent-work.ts';
import {capabilityEnabled, __setCapabilityFlagForTests} from '../packages/core/capability-flags.ts';
import type {AgentWorkAdmissionV1} from '../packages/contracts/agent-work.ts';

// #1860 R03/R09 residual settlement lanes — synthetic fake-runtime fixtures only,
// per the plan's "separate synthetic from native platform evidence". Lane mapping
// (interpretation documented honestly): "manual compaction followed by completion"
// is exercised through the session-event path rotation a compaction produces, since
// RuntimeEvent carries no dedicated compaction type; "rejection of one cleanup step"
// is the asymmetric case (one of cancel/dispose rejects) complementing the existing
// both-reject lane in agent-work-v3.test.ts; "model-only exit" is already covered by
// 'fails work when the child run settles without submitting a result' there and is
// not duplicated; "result without queue count" has no distinct shape in the current
// submitResult contract (raw output only, no queue-count parameter exists) — the lane
// is covered by the ordinary completion path here, which submits output carrying no
// queue count and settles exactly once.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  __setCapabilityFlagForTests('agents.workV1', undefined);
  for (const close of cleanups.splice(0).reverse()) await close();
});

class FakeChild implements AgentWorkChild {
  sent: AgentWorkSend[] = [];
  cancelled = false;
  disposed = false;
  constructor(readonly supportsLiveSteer: boolean) {}
  async send(input: AgentWorkSend) { this.sent.push(input); return {inputId: input.inputId, owner: input.owner, receiptId: `fake:${input.inputId}`, entered: true as const}; }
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

function fixture(options: {runtimeFactory?: () => AgentWorkChild} = {}) {
  const base = realpathSync(tmpdir()), directory = mkdtempSync(join(base, 'agent-work-residual-')), store = new Store(directory);
  const children: FakeChild[] = [];
  __setCapabilityFlagForTests('agents.workV1', true);
  const coordinator = new AgentWorkCoordinator({
    store,
    assertRun: () => {},
    isEnabled: capabilityEnabled,
    runtimeFactory: options.runtimeFactory ?? (() => { const child = new FakeChild(false); children.push(child); return child; }),
  });
  const parentThread: Thread = {id: 'parent-1', title: 'Parent', projectName: 'proj', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), status: 'working', epoch: 1, runId: 'run-1', modelId: 'test/model', sessionPath: null, accountId: 'acct-1', projectId: 'proj-1', workspaceId: 'ws-1'};
  const grants: ResourceGrant[] = [{id: 'grant-0', threadId: parentThread.id, kind: 'project', path: 'C:/work/wt-0', label: 'g0', writable: true, createdAt: new Date().toISOString()}];
  store.internal('fixture', parentThread.id, () => {
    store.put('thread', parentThread.id, parentThread.id, parentThread);
    for (const grant of grants) store.put('resource', grant.id, parentThread.id, grant);
  });
  cleanups.push(async () => {await coordinator.dispose(); store.close(); if (realpathSync(directory) !== resolve(directory) || !directory.startsWith(base + sep) || lstatSync(directory).isSymbolicLink()) throw Error('Unsafe fixture cleanup'); rmSync(directory, {recursive: true, force: true});});
  const ctx: RunContext = {threadId: parentThread.id, runId: 'run-1', epoch: 1};
  const admission = (over: Record<string, unknown> = {}, i = 0): AgentWorkAdmissionV1 => ({
    commandId: 'admit-' + i + '-' + randomUUID().slice(0, 8), workId: 'work-' + i + '-' + randomUUID().slice(0, 8),
    role: 'PLAN_READ', childThreadId: 'child-' + i + '-' + randomUUID().slice(0, 8), prompt: 'Read and report.',
    expectedOutputSchema: outputSchema, grantSubset: grants.map(grant => grant.id), budget: {tokens: 100, ms: 5000}, ...over,
  } as AgentWorkAdmissionV1);
  return {store, coordinator, children, ctx, parentThread, grants, admission};
}

const validOutput = {outcome: 'COMPLETED', summary: 'done', evidenceRefs: [], requirementIds: ['r1']};

async function admittedFixture(options: Parameters<typeof fixture>[0] = {}, index = 0) {
  const f = fixture(options);
  const work = await f.coordinator.admit(f.ctx, f.admission({}, index), new AbortController().signal);
  const childRun: RunContext = {threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch};
  return {f, work, childRun};
}

describe('AgentWork R03/R09 residual settlement lanes', () => {
  it('manual compaction followed by completion: a mid-run session-path rotation does not disturb result settlement', async () => {
    const {f, work, childRun} = await admittedFixture();
    expect(work.state).toBe('RUNNING');
    // Compaction rotates the child session path; the coordinator records it and
    // must keep the live run fully functional for a later completion.
    f.coordinator.onChildEvent(work.workId, {type: 'session', threadId: childRun.threadId, runId: childRun.runId, epoch: childRun.epoch, sessionPath: 'C:/sessions/post-compaction.jsonl'});
    expect(f.coordinator.inspect(work.workId)!.state).toBe('RUNNING');
    const settled = await f.coordinator.submitResult(work.workId, childRun, validOutput);
    expect(settled.state).toBe('COMPLETED_REPORTED');
    const thread = f.store.get<Thread>('thread', work.childOwner.threadId)!;
    expect(thread.sessionPath).toBe('C:/sessions/post-compaction.jsonl');
  });

  it('rejection of one cleanup step: cancel rejection alone still settles and leaves disposal honest', async () => {
    const rejecting = new FakeChild(false);
    const cancel = vi.spyOn(rejecting, 'cancel').mockRejectedValueOnce(new Error('unconfirmed cancel'));
    const dispose = vi.spyOn(rejecting, 'dispose');
    const {f, work} = await admittedFixture({runtimeFactory: () => rejecting});
    f.coordinator.onChildEvent(work.workId, {type: 'error', threadId: work.childOwner.threadId, runId: work.childOwner.runId!, epoch: work.childOwner.epoch, message: 'upstream failed'});
    // One macrotask drain is the exact causal settle for the failure-transition chain.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.coordinator.inspect(work.workId)).toMatchObject({state: 'FAILED', failureReason: 'RUNTIME_FAILURE'});
    // Dispose succeeded on the first pass even though cancel rejected.
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(rejecting.disposed).toBe(true);
    // Coordinator teardown retries the unconfirmed cleanup rather than dropping it.
    await f.coordinator.dispose();
    expect(cancel.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('stale callbacks after new ownership: post-resume events under the old run binding are ignored end to end', async () => {
    const {f, work, childRun} = await admittedFixture();
    await f.coordinator.stop(f.ctx, work.workId);
    expect(f.coordinator.inspect(work.workId)!.state).toBe('CANCELLED');
    const resumed = await f.coordinator.resume(f.ctx, work.workId);
    expect(resumed.state).toBe('RUNNING');
    expect(resumed.childOwner.epoch).toBe(2);
    // Stale error/settled events under the old run binding must not touch the new epoch.
    f.coordinator.onChildEvent(work.workId, {type: 'error', threadId: childRun.threadId, runId: childRun.runId, epoch: childRun.epoch, message: 'stale failure'});
    f.coordinator.onChildEvent(work.workId, {type: 'settled', threadId: childRun.threadId, runId: childRun.runId, epoch: childRun.epoch});
    expect(f.coordinator.inspect(work.workId)!.state).toBe('RUNNING');
    // A stale result submission under the old binding is rejected; the work stays live.
    const revision = f.coordinator.inspect(work.workId)!.revision;
    await expect(f.coordinator.submitResult(work.workId, childRun, validOutput)).rejects.toMatchObject({code: 'CANCELLED_RUN'});
    expect(f.coordinator.inspect(work.workId)!.state).toBe('RUNNING');
    expect(f.coordinator.inspect(work.workId)!.revision).toBe(revision);
    // The live epoch can still complete normally.
    const liveRun: RunContext = {threadId: resumed.childOwner.threadId, runId: resumed.childOwner.runId!, epoch: resumed.childOwner.epoch};
    const settled = await f.coordinator.submitResult(work.workId, liveRun, validOutput);
    expect(settled.state).toBe('COMPLETED_REPORTED');
  });

  it('repeated stop is idempotent: a second stop neither re-cancels nor corrupts settlement', async () => {
    const {f, work} = await admittedFixture();
    await f.coordinator.stop(f.ctx, work.workId);
    expect(f.coordinator.inspect(work.workId)!.state).toBe('CANCELLED');
    const child = f.children[0];
    const cancelSpy = vi.spyOn(child, 'cancel');
    const revision = f.coordinator.inspect(work.workId)!.revision;
    await f.coordinator.stop(f.ctx, work.workId);
    expect(f.coordinator.inspect(work.workId)!.state).toBe('CANCELLED');
    expect(f.coordinator.inspect(work.workId)!.revision).toBe(revision);
    expect(cancelSpy).not.toHaveBeenCalled();
  });

  it('normal completion followed by next-run progress: a completed work releases its slot for later admissions', async () => {
    const {f, work, childRun} = await admittedFixture({}, 1);
    const settled = await f.coordinator.submitResult(work.workId, childRun, validOutput);
    expect(settled.state).toBe('COMPLETED_REPORTED');
    // Three more admissions fit the per-parent cap of three live slots because the
    // completed child no longer occupies one; the fourth must hit AGENT_LIMIT.
    for (let i = 2; i <= 4; i++) {
      const next = await f.coordinator.admit(f.ctx, f.admission({}, i), new AbortController().signal);
      expect(next.state).toBe('RUNNING');
    }
    await expect(f.coordinator.admit(f.ctx, f.admission({}, 5), new AbortController().signal)).rejects.toMatchObject({code: 'AGENT_LIMIT'});
  });
});
