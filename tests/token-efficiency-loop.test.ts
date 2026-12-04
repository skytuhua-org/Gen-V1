import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ArtifactRecord, RuntimeAdapter, RuntimeCallbacks, ToolCall } from '../packages/contracts/index.ts';
import type { AttemptUsageInputV1 } from '../packages/contracts/token-efficiency.ts';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags.ts';
import { Service } from '../packages/core/service.ts';
import {
  createTokenEfficiencyLoop, type LoopScope, type LoopState, type ToolLoopFact,
} from '../packages/core/token-efficiency-loop.ts';
import { routeToolCall } from '../packages/runtime-pi/ipc.ts';
import { UI_TOOLS } from '../packages/runtime-pi/tool-definitions.ts';
import { Store, digest } from '../packages/storage/store.ts';
import { testEffectAuthenticator } from './fixtures/effect-authenticator.ts';

const hash = (digit: string) => digit.repeat(64);
const scope: LoopScope = {
  owner: { threadId: 'thread', runId: 'run', epoch: 2, projectId: 'project', workspaceId: 'workspace', accountBinding: 'account' },
  providerId: 'openai', modelId: 'openai/model', configDigest: hash('a'),
};
const current: LoopState = { scope, verifiedProgress: hash('b'), gate: 'clear', budget: 'available' };
const definition = { id: 'repository_read', schemaDigest: hash('e'), risk: 'READ', replayClass: 'READ_RETRYABLE',
  allowedRoles: ['run'], executorBinding: 'read' } as const;

function read(id: string, sourceDigest: string | null = hash('c')): ToolLoopFact {
  return {
    scope, role: 'run', definition, sourceDigest,
    effect: { invocationId: id, attemptId: 1, owner: scope.owner, toolId: definition.id,
      definitionDigest: definition.schemaDigest, privateArgumentCommitment: 'host-owned-argument-commitment', state: 'SUCCEEDED' },
    result: { kind: 'read', digest: hash('d') },
  };
}

function stale(id: string, sourceDigest: string | null = hash('c')): ToolLoopFact {
  const receipt = read(id, sourceDigest);
  return {
    ...receipt,
    effect: { ...receipt.effect, state: 'FAILED' },
    result: { kind: 'rejected', code: 'STALE_REVISION' },
  };
}

function attempt(id: string, patch: Partial<AttemptUsageInputV1> = {}): AttemptUsageInputV1 {
  return {
    version: 1, taskKey: 'thread', requestId: 'request', attemptId: id, parentAttemptId: null,
    owner: { threadId: 'thread', runId: 'run', epoch: 2 },
    binding: { providerId: scope.providerId, modelId: scope.modelId, accountId: scope.owner.accountBinding, configDigest: scope.configDigest },
    phase: 'foreground', attemptScope: 'physical_attempt', dispatch: 'dispatched', source: 'provider_response',
    outcome: 'completed', format: 'openai-responses',
    raw: { input: 50, output: 3, cacheRead: null, cacheWrite: null, reasoning: null, reportedCost: null },
    reportedCurrency: null, pricing: null, estimate: null, measurementRef: null, ...patch,
  };
}

describe('host-observed no-progress diagnostics', () => {
  it('reports repeated, independently completed read evidence with no default recommendation', () => {
    const loop = createTokenEfficiencyLoop(scope);
    expect(loop.observeTool(read('first'), current)).toBeNull();
    expect(loop.observeTool(read('first'), current)).toBeNull();
    expect(loop.observeTool(read('second'), current)).toEqual({
      reason: 'REPEATED_READ', toolId: 'repository_read', count: 2, recovery: null,
    });
  });

  it('proposes one distinct recovery for independently proven, unchanged rejection only after qualification', () => {
    const loop = createTokenEfficiencyLoop(scope, { qualifiedCandidate: true });
    expect(loop.observeTool(stale('first'), current)).toBeNull();
    expect(loop.observeTool(stale('second'), current)).toEqual({
      reason: 'REPEATED_REJECTION', toolId: 'repository_read', code: 'STALE_REVISION', count: 2, recovery: 'REFRESH_SOURCE',
    });
    expect(loop.observeTool(stale('third'), current)).toMatchObject({ count: 3, recovery: null });
    expect(loop.observeTool(stale('new-source', hash('9')), current)).toBeNull();
    expect(loop.observeTool(stale('new-source-repeat', hash('9')), current)).toMatchObject({ count: 2, recovery: 'REFRESH_SOURCE' });
  });

  it('starts fresh on changed input, exact result, source, or verified progress', () => {
    const loop = createTokenEfficiencyLoop(scope);
    expect(loop.observeTool(read('old'), current)).toBeNull();
    const changed = read('changed');
    expect(loop.observeTool({ ...changed, effect: { ...changed.effect, privateArgumentCommitment: 'new-args' } }, current)).toBeNull();
    expect(loop.observeTool({ ...read('changed-result'), result: { kind: 'read', digest: hash('1') } }, current)).toBeNull();
    expect(loop.observeTool(read('more-progress'), { ...current, verifiedProgress: hash('2') })).toBeNull();
  });

  it('breaks every prior repetition on independently observed progress between targets', () => {
    const loop = createTokenEfficiencyLoop(scope, { qualifiedCandidate: true });
    expect(loop.observeTool(read('first'), current)).toBeNull();
    const other = read('other');
    expect(loop.observeTool({ ...other, effect: { ...other.effect, privateArgumentCommitment: 'other-target' } },
      { ...current, verifiedProgress: hash('2') })).toBeNull();
    expect(loop.observeTool(read('returned-state'), current)).toBeNull();
    expect(loop.observeTool(read('unchanged-state'), current)).toMatchObject({ count: 2 });
  });

  it('does not use a missing source as equivalent to unchanged evidence', () => {
    const loop = createTokenEfficiencyLoop(scope, { qualifiedCandidate: true });
    expect(loop.observeTool(read('first'), current)).toBeNull();
    expect(loop.observeTool(read('unreported', null), current)).toBeNull();
    expect(loop.observeTool(read('next'), current)).toBeNull();
  });

  it('keeps budget and approval gates, and never promotes an unverified state to a recovery recommendation', () => {
    for (const patch of [
      { budget: 'exhausted' }, { budget: 'unverified' }, { gate: 'approval_pending' },
      { gate: 'unresolved_effect' }, { verifiedProgress: null },
    ] as const) {
      const loop = createTokenEfficiencyLoop(scope, { qualifiedCandidate: true });
      const live = { ...current, ...patch };
      expect(loop.observeTool(stale('first'), live)).toBeNull();
      expect(loop.observeTool(stale('second'), live)).toMatchObject({ reason: 'REPEATED_REJECTION', recovery: null });
    }
  });

  it('rejects cancel, role change and cross-owner/model/schema measurements', () => {
    const loop = createTokenEfficiencyLoop(scope, { qualifiedCandidate: true });
    const first = read('first');
    loop.observeTool(first, current);
    const drift = { ...scope, owner: { ...scope.owner, epoch: 3 } };
    expect(loop.observeTool(read('canceled'), { ...current, signal: AbortSignal.abort() })).toBeNull();
    expect(loop.observeTool({ ...read('other-run'), scope: drift }, current)).toBeNull();
    expect(loop.observeTool(read('other-model'), { ...current, scope: { ...scope, modelId: 'openai/other' } })).toBeNull();
    expect(loop.observeTool({ ...read('side'), role: 'side' }, current)).toBeNull();
    expect(loop.observeTool({ ...read('mismatch'), definition: { ...definition, schemaDigest: hash('7') } }, current)).toBeNull();
    expect(loop.observeTool(read('actual'), current)).toMatchObject({ reason: 'REPEATED_READ', count: 2 });
  });

  it('preserves pending and unresolved effect status and ignores a write success as read progress', () => {
    const loop = createTokenEfficiencyLoop(scope, { qualifiedCandidate: true });
    const example = read('pending');
    expect(loop.observeTool({ ...example, effect: { ...example.effect, state: 'DISPATCHED' } }, current)).toBeNull();
    const pending = { ...read('unknown'), result: { kind: 'unresolved' as const } };
    expect(loop.observeTool({ ...pending, effect: { ...pending.effect, state: 'UNKNOWN_EXTERNAL_OUTCOME' } }, current)).toEqual({
      reason: 'RECONCILIATION_REQUIRED', recovery: null,
    });
    expect(loop.observeTool({ ...read('write'), definition: { ...definition, risk: 'WORKSPACE_WRITE' } }, current)).toBeNull();
  });

  it('allows a long productive trace without a cap on task execution', () => {
    const loop = createTokenEfficiencyLoop(scope, { qualifiedCandidate: true });
    for (let index = 0; index < 320; index++) {
      expect(loop.observeTool(read('productive-' + index, index.toString(16).padStart(64, '0')), current)).toBeNull();
    }
  });
});

describe('exact attempt receipts', () => {
  it('reports explicit physical retry once and never infers retry from multiple foreground attempts or an SDK aggregate', () => {
    const loop = createTokenEfficiencyLoop(scope, { qualifiedCandidate: true });
    expect(loop.observeAttempt(attempt('first'), current)).toBeNull();
    expect(loop.observeAttempt(attempt('second'), current)).toBeNull();
    const actual = attempt('retry', { phase: 'retry' });
    expect(loop.observeAttempt(actual, current)).toEqual({ reason: 'PROVIDER_RETRY', recovery: null });
    expect(loop.observeAttempt(actual, current)).toBeNull();
    expect(loop.observeAttempt(attempt('aggregate', { phase: 'retry', attemptScope: 'unresolved', source: 'sdk_session_aggregate' }), current)).toBeNull();
  });

  it('leaves an uncertain dispatch to existing reconciliation and only reflects explicit predispatch retry policy', () => {
    const loop = createTokenEfficiencyLoop(scope, { qualifiedCandidate: true });
    const timeout = attempt('timeout', { dispatch: 'dispatch_uncertain', outcome: 'timeout', source: 'unavailable', format: 'unknown' });
    expect(loop.observeAttempt(timeout, current, true)).toEqual({ reason: 'RECONCILIATION_REQUIRED', recovery: null });
    const rejected = attempt('queued', { dispatch: 'not_dispatched', outcome: 'failed', source: 'unavailable', format: 'unknown' });
    expect(loop.observeAttempt(rejected, current, true)).toEqual({
      reason: 'PRE_DISPATCH_TRANSIENT', recovery: 'USE_EXISTING_RETRY_POLICY',
    });
    expect(loop.observeAttempt({ ...rejected, attemptId: 'unapproved' }, current)).toBeNull();
    expect(loop.observeAttempt({ ...rejected, attemptId: 'blocked' }, { ...current, budget: 'exhausted' }, true)).toMatchObject({ recovery: null });
    expect(loop.observeAttempt({ ...rejected, attemptId: 'cancelled', outcome: 'cancelled' }, current, true)).toBeNull();
  });

  it('refuses an attempt under the wrong run, account, provider or configuration', () => {
    const loop = createTokenEfficiencyLoop(scope);
    const receipt = attempt('retry', { phase: 'retry' });
    expect(loop.observeAttempt({ ...receipt, owner: { ...receipt.owner, epoch: 3 } }, current)).toBeNull();
    for (const patch of [{ accountId: 'other' }, { providerId: 'other' }, { configDigest: hash('3') }]) {
      expect(loop.observeAttempt({ ...receipt, binding: { ...receipt.binding, ...patch } }, current)).toBeNull();
    }
    expect(loop.observeAttempt(receipt, current)?.reason).toBe('PROVIDER_RETRY');
  });
});

describe('private stale-revision observation at the owned Service tool boundary', () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    try { for (const cleanup of cleanups.splice(0)) await cleanup(); }
    finally {
      __setCapabilityFlagForTests('context.compilerV1', undefined);
      __setCapabilityFlagForTests('tools.deferredV1', undefined);
    }
  });

  async function fixture(options: { audited?: boolean; observe?: false | ((fact: ToolLoopFact) => void) } = {}) {
    __setCapabilityFlagForTests('context.compilerV1', true);
    __setCapabilityFlagForTests('tools.deferredV1', true);
    const directory = mkdtempSync(join(tmpdir(), 'token-loop-'));
    const store = new Store(directory);
    const observer = vi.fn<(fact: ToolLoopFact) => void>();
    let callbacks!: RuntimeCallbacks;
    const runtime: RuntimeAdapter = {
      configure(value) { callbacks = value; },
      models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {},
      compact: async () => {}, history: async () => [], dispose: async () => {},
    };
    const audited = options.audited !== false;
    const service = new Service(store, runtime, {
      toolEffectFlags: { 'audit.effectsV1': audited, 'security.authorityV1': audited },
      toolEffectAuthenticator: testEffectAuthenticator(),
      ...(options.observe !== false && { onToolLoopFact: options.observe ?? observer }),
    });
    cleanups.push(async () => {
      try { await service.dispose(); } finally { store.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 5 }); }
    });
    const ctx = { threadId: 'fixture-thread', runId: 'fixture-run', epoch: 1 };
    store.internal('fixture.loop-owner', ctx.threadId, () => store.put('thread', ctx.threadId, ctx.threadId, {
      id: ctx.threadId, title: 'Fixture', status: 'working', modelId: 'openai/model', accountId: 'fixture-account', ...ctx,
    }));
    const spec = { root: 'display', elements: { display: { type: 'Text', props: { text: 'fixture source text' } } } };
    const original = await service.tool({ name: 'ui_present', args: { spec } }, ctx) as { artifactId: string };
    await service.tool({ name: 'ui_present', args: { artifactId: original.artifactId, baseRevision: 1, spec } }, ctx);
    const artifact = () => store.get<ArtifactRecord>('artifact', original.artifactId)!;
    const call = (invocationId?: string): ToolCall => ({ name: 'ui_present', args: {
      artifactId: original.artifactId, baseRevision: 1, spec, title: 'fixture proposed content',
      ...(invocationId && { commandId: invocationId }),
    } });
    const model = (receipt: ToolCall) => callbacks.onTool(receipt, ctx);
    const pi = (receipt: ToolCall, wireId: string) => routeToolCall({
      type: 'tool.call', requestId: 'request-' + wireId, toolCallId: wireId, ctx, name: receipt.name, args: receipt.args,
    }, ctx, new Set(['ui_present']), callbacks.onTool);
    return { store, service, ctx, observer, artifact, call, model, pi };
  }

  it('reports exact current source and terminal M02 authority while preserving the original rejection', async () => {
    const f = await fixture();
    f.observer.mockImplementation(() => { throw Error('observer failure'); });
    await expect(f.model(f.call('stale-1'))).rejects.toMatchObject({ code: 'STALE_REVISION', details: { currentRevision: 2 } });
    expect(f.observer).toHaveBeenCalledOnce();
    const [fact] = f.observer.mock.calls[0];
    expect(fact).toMatchObject({
      role: 'run', scope: { owner: { ...f.ctx, accountBinding: 'fixture-account' }, providerId: 'openai', modelId: 'openai/model' },
      effect: { invocationId: 'stale-1', state: 'FAILED' },
      sourceDigest: digest([f.artifact().id, 2]), result: { kind: 'rejected', code: 'STALE_REVISION' },
    });
    expect(fact.effect.privateArgumentCommitment).toBe(f.store.get<ToolLoopFact['effect']>('toolEffect', 'stale-1')?.privateArgumentCommitment);
    expect(JSON.stringify(fact)).not.toContain('fixture proposed content');
    expect(f.artifact().revision).toBe(2);
    await expect(f.model(f.call('stale-1'))).rejects.toMatchObject({ code: 'EFFECT_FAILED' });
    expect(f.observer).toHaveBeenCalledOnce();
  });

  it('does not leak an asynchronous observer rejection or change the original error', async () => {
    const leaked: unknown[] = [];
    const failure = Error('asynchronous observer failure');
    let observed = 0;
    const f = await fixture({ observe: async () => { observed++; throw failure; } });
    const onUnhandled = (reason: unknown) => { if (reason === failure) leaked.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      await expect(f.model(f.call('async-observer'))).rejects.toMatchObject({
        code: 'STALE_REVISION', details: { currentRevision: 2 },
      });
      await new Promise<void>(resolve => setImmediate(resolve));
    } finally { process.off('unhandledRejection', onUnhandled); }
    expect(leaked).toEqual([]);
    expect(observed).toBe(1);
  });

  it('joins two independently settled, schema-valid Pi calls into a report-only repetition', async () => {
    const f = await fixture();
    const before = f.artifact();
    const reports: unknown[] = [];
    let loop: ReturnType<typeof createTokenEfficiencyLoop> | undefined;
    f.observer.mockImplementation(fact => {
      loop ??= createTokenEfficiencyLoop(fact.scope);
      reports.push(loop.observeTool(fact, { scope: fact.scope, verifiedProgress: null, gate: 'clear', budget: 'unverified' }));
    });
    const schema = UI_TOOLS.find(tool => tool.name === 'ui_present')!.parameters as TSchema;
    for (const commandId of ['repeat-1', 'repeat-2']) {
      const request = f.call(commandId);
      expect(Value.Check(schema, request.args)).toBe(true);
      await expect(f.pi(request, 'wire-' + commandId)).rejects.toMatchObject({ code: 'STALE_REVISION' });
    }
    expect(reports).toEqual([null, {
      reason: 'REPEATED_REJECTION', toolId: 'ui_present', code: 'STALE_REVISION', count: 2, recovery: null,
    }]);
    expect(f.observer.mock.calls.map(([fact]) => fact.effect.invocationId)).toEqual(['repeat-1', 'repeat-2']);
    expect(f.artifact()).toEqual(before);
  });

  it('suppresses non-model calls, unlinked effects, and default-disabled observation', async () => {
    const f = await fixture();
    await expect(f.service.tool(f.call('direct'), f.ctx)).rejects.toMatchObject({ code: 'STALE_REVISION' });
    await expect(f.pi(f.call(), 'unlinked-provider-id')).rejects.toMatchObject({ code: 'STALE_REVISION' });
    const unaudited = await fixture({ audited: false });
    await expect(unaudited.model(unaudited.call('no-effect'))).rejects.toMatchObject({ code: 'STALE_REVISION' });
    const disabled = await fixture({ observe: false });
    await expect(disabled.model(disabled.call('default'))).rejects.toMatchObject({ code: 'STALE_REVISION' });
    expect(f.observer).not.toHaveBeenCalled();
    expect(unaudited.observer).not.toHaveBeenCalled();
    expect(disabled.observer).not.toHaveBeenCalled();
  });

  it.each(['revision', 'owner', 'lifecycle'] as const)('suppresses a stale fact if the %s changes at effect settlement', async changed => {
    const f = await fixture();
    const unsubscribe = f.store.subscribe(event => {
      if (event.type !== 'toolEffect.settled') return;
      unsubscribe();
      f.store.internal('fixture.change-after-settlement', f.ctx.threadId, () => {
        if (changed === 'owner') {
          const thread = f.service.thread(f.ctx.threadId);
          f.store.put('thread', thread.id, thread.id, { ...thread, epoch: thread.epoch + 1 });
        } else {
          const artifact = f.artifact();
          const update = changed === 'revision' ? { revision: 3 } : { lifecycle: 'archived' };
          f.store.put('artifact', artifact.id, f.ctx.threadId, { ...artifact, ...update });
        }
      });
    });
    try { await expect(f.model(f.call('race'))).rejects.toMatchObject({ code: 'STALE_REVISION', details: { currentRevision: 2 } }); }
    finally { unsubscribe(); }
    expect(f.observer).not.toHaveBeenCalled();
  });
});
