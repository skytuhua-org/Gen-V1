import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Service } from '../packages/core/service';
import { Store } from '../packages/storage/store';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags';
import { ContextAuxiliaryCoordinator } from '../packages/core/context-auxiliary';
import { createPrecomputeExperiment } from '../packages/core/context-compaction';
import type { RuntimeAdapter, RuntimeCallbacks, StartRun } from '../packages/contracts';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  __setCapabilityFlagForTests('context.compilerV1', undefined);
  __setCapabilityFlagForTests('context.precomputeExperimentV1', undefined);
  for (const close of cleanup.splice(0)) await close();
});
async function eventually(check: () => boolean, message: string) {
  for (let index = 0; index < 100; index++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(message);
}
function auxiliaryRuntime(text: string, starts: StartRun[], toolCalls: unknown[]): () => RuntimeAdapter {
  return () => {
    let callbacks!: RuntimeCallbacks;
    return {
      configure: next => { callbacks = { onEvent: next.onEvent, onTool: async call => { toolCalls.push(call); throw new Error('tool denied'); } }; },
      models: async () => [],
      start: async input => {
        starts.push({ ...input, resources: [...input.resources] });
        callbacks.onEvent({ ...input, type: 'usage', usage: { contextTokens: null, contextWindow: null, inputTokens: 11, outputTokens: 2, cost: null, activity: 'idle', sessionPercent: null, weeklyPercent: null } });
        callbacks.onEvent({ ...input, type: 'assistant.message', messageId: 'reply', content: text, inputIds: input.inputIds });
        callbacks.onEvent({ ...input, type: 'settled', aborted: false });
      },
      followUp: async () => { throw new Error('followUp denied'); },
      cancel: async () => {}, compact: async () => { throw new Error('compact denied'); }, history: async () => { throw new Error('history denied'); },
      dispose: async () => {},
    };
  };
}
function outerRuntime(capture: { callbacks?: RuntimeCallbacks }): RuntimeAdapter {
  return { configure: next => { capture.callbacks = next; }, models: async () => [], start: async () => {}, followUp: async () => {},
    cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };
}

it('runs one approved shadow observer through the Service context.request path without foreground mutation', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'm04-aux-service-')), store = new Store(directory);
  const outer: { callbacks?: RuntimeCallbacks } = {}, starts: StartRun[] = [], toolCalls: unknown[] = [];
  const service = new Service(store, outerRuntime(outer), {
    contextAuxiliaryApproval: purpose => purpose === 'shadow-relevance' ? { modelId: 'openai/gpt-test', accountId: null, budgetCalls: 2 } : null,
    contextAuxiliaryRuntimeFactory: auxiliaryRuntime('{"candidateIds":["host-result:1"],"estimatedSavingsBytes":1216}', starts, toolCalls),
    contextAuxiliaryAdmission: async () => () => {},
  });
  cleanup.push(async () => { await service.dispose(); store.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 5 }); });
  __setCapabilityFlagForTests('context.compilerV1', true);
  const ctx = { threadId: 'thread', runId: 'run', epoch: 2 };
  store.internal('fixture', ctx.threadId, () => store.put('thread', ctx.threadId, ctx.threadId, {
    id: ctx.threadId, epoch: ctx.epoch, runId: ctx.runId, title: 'Fixture', status: 'working', modelId: 'test/model', accountId: null,
  }));
  const emit = (sequence: number) => outer.callbacks!.onEvent({ ...ctx, type: 'context.request', provider: 'hermes', sequence, promptBytes: 100 + sequence, knownInputs: 1 });
  emit(1);
  await service.tool({ name: 'ui_discover', args: { query: 'thread', limit: 1 } }, ctx);
  emit(4);
  const usage = () => store.get<{ value: { lastRequest?: any } }>('usage', ctx.threadId)?.value?.lastRequest;
  expect(usage()).toMatchObject({ sequence: 4, promptBytes: 104, relevance: { source: 'HOST_READ_RESULTS' } });
  await eventually(() => usage()?.relevance?.shadow?.status === 'COMPLETED', 'shadow observation did not publish');
  expect(starts).toHaveLength(1);
  expect(starts[0]).toMatchObject({ modelId: 'openai/gpt-test', accountId: null, sessionPath: null, resources: [] });
  expect(starts[0].prompt).not.toContain('ui_discover');
  expect(toolCalls).toEqual([]);
  expect(usage()).toMatchObject({ sequence: 4, promptBytes: 104, relevance: { shadow: { status: 'COMPLETED', candidateIds: ['host-result:1'], estimatedSavingsBytes: 1216, measurement: 'BYTE_ONLY', requestObservationRef: expect.stringMatching(/^contextAuxiliaryRequest:/) } } });
  const records = store.all<any>('contextAuxiliaryRequest', ctx.threadId);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ purpose: 'shadow-relevance', status: 'COMPLETED', settled: true, inputBytes: expect.any(Number), outputBytes: expect.any(Number) });
  expect(records[0].modelRequest).toMatchObject({ usageConvention: 'provider-reported', outcome: 'completed', binding: { modelId: 'openai/gpt-test', accountId: null }, usage: { inputTokens: 11, outputTokens: 2 } });
  emit(5);
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(starts).toHaveLength(1);
});

it('without explicit approval the Service shadow path dispatches zero model calls', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'm04-aux-denied-')), store = new Store(directory);
  const outer: { callbacks?: RuntimeCallbacks } = {}, starts: StartRun[] = [], toolCalls: unknown[] = [];
  const service = new Service(store, outerRuntime(outer), {
    contextAuxiliaryApproval: () => null,
    contextAuxiliaryRuntimeFactory: auxiliaryRuntime('{"candidateIds":[],"estimatedSavingsBytes":0}', starts, toolCalls),
  });
  cleanup.push(async () => { await service.dispose(); store.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 5 }); });
  __setCapabilityFlagForTests('context.compilerV1', true);
  const ctx = { threadId: 'thread', runId: 'run', epoch: 2 };
  store.internal('fixture', ctx.threadId, () => store.put('thread', ctx.threadId, ctx.threadId, {
    id: ctx.threadId, epoch: ctx.epoch, runId: ctx.runId, title: 'Fixture', status: 'working', modelId: 'test/model', accountId: null,
  }));
  outer.callbacks!.onEvent({ ...ctx, type: 'context.request', provider: 'hermes', sequence: 1, promptBytes: 10, knownInputs: 1 });
  await service.tool({ name: 'ui_discover', args: { query: 'thread', limit: 1 } }, ctx);
  outer.callbacks!.onEvent({ ...ctx, type: 'context.request', provider: 'hermes', sequence: 4, promptBytes: 20, knownInputs: 1 });
  await new Promise(resolve => setTimeout(resolve, 40));
  expect(starts).toEqual([]);
  const relevance = store.get<{ value: { lastRequest?: any } }>('usage', ctx.threadId)?.value?.lastRequest?.relevance;
  expect(relevance?.shadow?.status).toBe('OBSERVER_UNAVAILABLE');
  expect(store.all('contextAuxiliaryRequest', ctx.threadId)).toEqual([]);
});

it('stores precompute summaries in private artifact custody and records measured cost', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'm04-aux-precompute-')), store = new Store(directory);
  const starts: StartRun[] = [], toolCalls: unknown[] = [];
  const coordinator = new ContextAuxiliaryCoordinator(store, {
    approval: purpose => purpose === 'compaction-precompute' ? { modelId: 'openai/gpt-test', accountId: 'account', budgetCalls: 1 } : null,
    factory: auxiliaryRuntime('{"summary":"retain the unresolved migration constraint and its evidence references"}', starts, toolCalls),
    admit: async () => () => {},
  });
  cleanup.push(async () => { coordinator.dispose(); store.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 5 }); });
  const binding = { generation: 3, modelId: 'test/model', accountId: null, workspaceId: 'workspace', instructionDigest: 'a'.repeat(64), toolRegistryDigest: 'b'.repeat(64), sourceCut: 'c'.repeat(64) };
  const sourceText = 'user required the migration constraint; tool call call-1 pairs with result result-1';
  const first = await coordinator.summarizePrecompute({ threadId: 'thread', epoch: 2, binding, prefixDigest: 'd'.repeat(64), sourceText });
  const second = await coordinator.summarizePrecompute({ threadId: 'thread', epoch: 2, binding, prefixDigest: 'd'.repeat(64), sourceText });
  expect(first?.summaryRef).toMatch(/^context-auxiliary-summary:/);
  expect(first?.costBytes).toBeGreaterThan(0);
  expect(second).toBeNull();
  expect(starts).toHaveLength(1);
  expect(starts[0].prompt).toContain(sourceText);
  expect(JSON.stringify(store.all<any>('contextAuxiliaryRequest', 'thread'))).not.toContain(sourceText);
  const artifact = store.all<any>('contextAuxiliaryArtifact', 'thread');
  expect(artifact).toHaveLength(1);
  expect(artifact[0]).toMatchObject({ purpose: 'compaction-precompute', prefixDigest: 'd'.repeat(64), text: 'retain the unresolved migration constraint and its evidence references' });
  const record = store.all<any>('contextAuxiliaryRequest', 'thread');
  expect(record).toHaveLength(1);
  expect(record[0]).toMatchObject({ purpose: 'compaction-precompute', status: 'COMPLETED', settled: true });
  expect(record[0].modelRequest.usage).toMatchObject({ inputTokens: 11, outputTokens: 2 });
});

it('prepares precompute from the exact admitted Service source cut without delaying foreground dispatch', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'm04-aux-service-precompute-')), store = new Store(directory);
  let foregroundPrompt = '';
  const outer: RuntimeAdapter = {
    configure: () => {}, models: async () => [{ id: 'test/model', name: 'Fixture model', provider: 'test' }],
    start: async input => { foregroundPrompt = input.prompt; }, followUp: async () => {}, cancel: async () => {},
    compact: async () => {}, history: async () => [], dispose: async () => {},
  };
  const starts: StartRun[] = [], toolCalls: unknown[] = [];
  const service = new Service(store, outer, {
    contextAuxiliaryApproval: purpose => purpose === 'compaction-precompute' ? { modelId: 'openai/gpt-test', accountId: null, budgetCalls: 1 } : null,
    contextAuxiliaryRuntimeFactory: auxiliaryRuntime('{"summary":"preserve the migration constraint and tool pair"}', starts, toolCalls),
    contextAuxiliaryAdmission: async () => () => {},
  });
  cleanup.push(async () => { await service.dispose(); store.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 5 }); });
  __setCapabilityFlagForTests('context.compilerV1', true);
  __setCapabilityFlagForTests('context.precomputeExperimentV1', true);
  store.internal('fixture', 'thread-precompute', () => {
    store.put('thread', 'thread-precompute', 'thread-precompute', { id: 'thread-precompute', title: 'Fixture', runId: null, epoch: 1,
      status: 'ready', modelId: 'test/model', sessionPath: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });
    store.put('outbox', 'fixed-input', 'thread-precompute', { id: 'fixed-input', threadId: 'thread-precompute', content: 'migration constraint must remain', status: 'persisted', runId: null });
  });
  const deliver = Reflect.get(service, 'deliverOutbox') as (id: string) => Promise<void>;
  await deliver.call(service, 'thread-precompute');
  expect(foregroundPrompt).toContain('migration constraint must remain');
  await eventually(() => store.all('contextAuxiliaryArtifact', 'thread-precompute').length === 1, 'precompute summary was not stored');
  expect(starts).toHaveLength(1);
  expect(starts[0]).toMatchObject({ sessionPath: null, resources: [], modelId: 'openai/gpt-test' });
  expect(starts[0].prompt).toContain('migration constraint must remain');
  const artifact = store.all<any>('contextAuxiliaryArtifact', 'thread-precompute');
  expect(artifact[0]).toMatchObject({ purpose: 'compaction-precompute', text: 'preserve the migration constraint and tool pair' });
  const records = store.all<any>('contextAuxiliaryRequest', 'thread-precompute');
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ purpose: 'compaction-precompute', status: 'COMPLETED', settled: true });
  expect(JSON.stringify(records)).not.toContain('migration constraint must remain');
});

function deferredAuxiliaryRuntime(text: string, starts: StartRun[]): { factory: () => RuntimeAdapter; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  return {
    release,
    factory: () => {
      let callbacks!: RuntimeCallbacks;
      return {
        configure: next => { callbacks = next; },
        models: async () => [],
        start: async input => {
          starts.push({ ...input, resources: [...input.resources] });
          await gate;
          callbacks.onEvent({ ...input, type: 'usage', usage: { contextTokens: null, contextWindow: null, inputTokens: 13, outputTokens: 4, cost: null, activity: 'idle', sessionPercent: null, weeklyPercent: null } });
          callbacks.onEvent({ ...input, type: 'assistant.message', messageId: 'reply', content: text, inputIds: input.inputIds });
          callbacks.onEvent({ ...input, type: 'settled', aborted: false });
        },
        followUp: async () => { throw new Error('followUp denied'); },
        cancel: async () => {}, compact: async () => { throw new Error('compact denied'); }, history: async () => { throw new Error('history denied'); },
        dispose: async () => {},
      };
    },
  };
}

it('cancels shadow publication when a new foreground owner takes over during await while retaining late usage', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'm04-aux-owner-race-')), store = new Store(directory);
  const outer: { callbacks?: RuntimeCallbacks } = {}, starts: StartRun[] = [];
  const deferred = deferredAuxiliaryRuntime('{"candidateIds":["host-result:1"],"estimatedSavingsBytes":1216}', starts);
  const service = new Service(store, outerRuntime(outer), {
    contextAuxiliaryApproval: purpose => purpose === 'shadow-relevance' ? { modelId: 'openai/gpt-test', accountId: null, budgetCalls: 1 } : null,
    contextAuxiliaryRuntimeFactory: deferred.factory,
    contextAuxiliaryAdmission: async () => () => {},
  });
  cleanup.push(async () => { deferred.release(); await service.dispose(); store.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 5 }); });
  __setCapabilityFlagForTests('context.compilerV1', true);
  const ctx = { threadId: 'thread', runId: 'run-1', epoch: 2 };
  store.internal('fixture', ctx.threadId, () => store.put('thread', ctx.threadId, ctx.threadId, {
    id: ctx.threadId, epoch: ctx.epoch, runId: ctx.runId, title: 'Fixture', status: 'working', modelId: 'test/model', accountId: null,
  }));
  outer.callbacks!.onEvent({ ...ctx, type: 'context.request', provider: 'hermes', sequence: 1, promptBytes: 101, knownInputs: 1 });
  await service.tool({ name: 'ui_discover', args: { query: 'thread', limit: 1 } }, ctx);
  outer.callbacks!.onEvent({ ...ctx, type: 'context.request', provider: 'hermes', sequence: 4, promptBytes: 104, knownInputs: 1 });
  await eventually(() => starts.length === 1, 'shadow request did not start');
  store.internal('fixture', ctx.threadId, () => store.put('thread', ctx.threadId, ctx.threadId, {
    id: ctx.threadId, epoch: ctx.epoch + 1, runId: 'run-2', title: 'Fixture', status: 'working', modelId: 'test/model', accountId: null,
  }));
  deferred.release();
  await eventually(() => store.all<any>('contextAuxiliaryRequest', ctx.threadId).some(record => record.settled), 'late usage was not retained');
  await new Promise(resolve => setTimeout(resolve, 20));
  const lastRequest = store.get<{ value: { lastRequest?: any } }>('usage', ctx.threadId)?.value?.lastRequest;
  expect(lastRequest?.relevance?.shadow).toBeUndefined();
  const records = store.all<any>('contextAuxiliaryRequest', ctx.threadId);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ purpose: 'shadow-relevance', status: 'COMPLETED', settled: true });
  expect(records[0].modelRequest.usage).toMatchObject({ inputTokens: 13, outputTokens: 4 });
});

it('suppresses shadow publication when context.compilerV1 is disabled during await while retaining late usage', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'm04-aux-flag-off-')), store = new Store(directory);
  const outer: { callbacks?: RuntimeCallbacks } = {}, starts: StartRun[] = [];
  const deferred = deferredAuxiliaryRuntime('{"candidateIds":["host-result:1"],"estimatedSavingsBytes":1216}', starts);
  const service = new Service(store, outerRuntime(outer), {
    contextAuxiliaryApproval: purpose => purpose === 'shadow-relevance' ? { modelId: 'openai/gpt-test', accountId: null, budgetCalls: 1 } : null,
    contextAuxiliaryRuntimeFactory: deferred.factory,
    contextAuxiliaryAdmission: async () => () => {},
  });
  cleanup.push(async () => { deferred.release(); await service.dispose(); store.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 5 }); });
  __setCapabilityFlagForTests('context.compilerV1', true);
  const ctx = { threadId: 'thread', runId: 'run-1', epoch: 2 };
  store.internal('fixture', ctx.threadId, () => store.put('thread', ctx.threadId, ctx.threadId, {
    id: ctx.threadId, epoch: ctx.epoch, runId: ctx.runId, title: 'Fixture', status: 'working', modelId: 'test/model', accountId: null,
  }));
  outer.callbacks!.onEvent({ ...ctx, type: 'context.request', provider: 'hermes', sequence: 1, promptBytes: 101, knownInputs: 1 });
  await service.tool({ name: 'ui_discover', args: { query: 'thread', limit: 1 } }, ctx);
  outer.callbacks!.onEvent({ ...ctx, type: 'context.request', provider: 'hermes', sequence: 4, promptBytes: 104, knownInputs: 1 });
  await eventually(() => starts.length === 1, 'shadow request did not start');
  __setCapabilityFlagForTests('context.compilerV1', false);
  deferred.release();
  await eventually(() => store.all<any>('contextAuxiliaryRequest', ctx.threadId).some(record => record.settled), 'late usage was not retained');
  await new Promise(resolve => setTimeout(resolve, 20));
  const lastRequest = store.get<{ value: { lastRequest?: any } }>('usage', ctx.threadId)?.value?.lastRequest;
  expect(lastRequest?.relevance?.shadow).toBeUndefined();
  const records = store.all<any>('contextAuxiliaryRequest', ctx.threadId);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ purpose: 'shadow-relevance', status: 'COMPLETED', settled: true });
  expect(records[0].modelRequest.usage).toMatchObject({ inputTokens: 13, outputTokens: 4 });
});

it('discards a precompute candidate on settlement when disabled during await and retains cost accounting', async () => {
  let enabled = true;
  let resolveSummary!: (value: { summaryRef: string; costBytes: number }) => void;
  const experiment = createPrecomputeExperiment({
    enabled: () => enabled,
    maxRetainedTailBytes: 4096,
    summarize: () => new Promise(resolve => { resolveSummary = resolve; }),
  });
  const binding = { generation: 1, modelId: 'test/model', accountId: null, workspaceId: 'workspace', instructionDigest: 'a'.repeat(64), toolRegistryDigest: 'b'.repeat(64), sourceCut: 'c'.repeat(64) };
  expect(experiment.prepare({ binding, prefixDigest: 'd'.repeat(64), sourceText: 'fixed prefix' })).toEqual({ status: 'STARTED' });
  enabled = false;
  resolveSummary({ summaryRef: 'context-auxiliary-summary:late', costBytes: 321 });
  await eventually(() => experiment.accounting().costBytes === 321, 'precompute settlement was not accounted');
  expect(experiment.accounting()).toEqual({ attempts: 1, failed: 0, discarded: 1, costBytes: 321 });
  enabled = true;
  expect(experiment.use({ current: binding, prefixDigest: 'd'.repeat(64), retainedTailBytes: 0 })).toEqual({ status: 'NOT_READY' });
});
