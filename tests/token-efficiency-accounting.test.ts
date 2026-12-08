import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { HarnessError, type StartRun } from '../packages/contracts/index.ts';
import type { AttemptUsageInputV1 } from '../packages/contracts/token-efficiency.ts';
import { createHermesBroker } from '../packages/runtime-hermes/broker.ts';
import { TaskAttemptEvidenceLog } from '../packages/runtime/request-metrics.ts';
import { RequestBudget, RequestScheduler } from '../packages/runtime/request-scheduler.ts';
import { Store } from '../packages/storage/store.ts';
import { Service } from '../packages/core/service.ts';
import { mockedRecordingRuntime } from './fixtures/synthetic-runtime.ts';

const input: StartRun = {
  threadId: 'task-outer', runId: 'outer-run', epoch: 3, inputId: 'input',
  modelId: 'openai/test-model', accountId: 'private-account', prompt: 'fixture', sessionPath: null, resources: [],
};
const raw = { input: 100, output: 20, cacheRead: 45, cacheWrite: 0, reasoning: 5, reportedCost: null };
const sample = {
  attemptId: 'attempt-one', phase: 'foreground', attemptScope: 'physical_attempt',
  dispatch: 'dispatched', outcome: 'completed', source: 'provider_response',
  format: 'openai-responses', raw, pricing: { amount: 0.001, currency: 'USD', version: 'synthetic-pricing-v1' }, measurementRef: 'synthetic-provider-response-v1',
} as const;

function native() {
  const { runtime, starts, callbacks } = mockedRecordingRuntime({ models: [] });
  return { runtime, get callbacks() { return callbacks(); }, get owner() { return starts[0]!; } };
}

it('joins each native attempt once to the outer broker request and retains opaque coverage', async () => {
  const run = native();
  const attempts: AttemptUsageInputV1[] = [];
  const broker = await createHermesBroker({ input, createRuntime: () => run.runtime, onAttemptUsage: attempt => attempts.push(attempt) });
  try {
    broker.expect({ sequence: 1, inputIds: ['input'], phase: 'foreground' });
    const response = fetch(broker.url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + broker.key, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'fixture', modelId: input.modelId, prompt: 'opaque' }),
    });
    await vi.waitFor(() => expect(run.runtime.start).toHaveBeenCalledOnce());
    const record = run.callbacks.onNativeAttemptUsage;
    record?.({ ...run.owner, epoch: 99 }, { ...sample, attemptId: 'wrong-epoch' });
    record?.(run.owner, { ...sample, outcome: 'unknown', raw: { ...raw, output: null, reasoning: null } });
    record?.(run.owner, sample);
    record?.(run.owner, sample);
    record?.(run.owner, { ...sample, attemptId: 'attempt-two', phase: 'retry' });
    record?.(run.owner, { ...sample, attemptId: 'attempt-compaction', phase: 'compaction' });
    run.callbacks.onEvent({ ...run.owner, type: 'usage', usage: { inputTokens: 9999, outputTokens: 9999 } });
    run.callbacks.onEvent({ ...run.owner, type: 'settled' });
    expect((await response).status).toBe(200);
    expect(attempts.map(row => row.attemptScope)).toEqual(['physical_attempt', 'physical_attempt', 'physical_attempt', 'physical_attempt', 'unresolved']);
    expect(attempts.every(row => row.requestId === broker.observation(1)?.requestId)).toBe(true);
    expect(attempts.every(row => row.owner.threadId === input.threadId && row.owner.epoch === input.epoch && row.binding.accountId === input.accountId)).toBe(true);
    expect(attempts[2]).toMatchObject({ attemptId: 'attempt-two', phase: 'retry', raw });
    expect(attempts[3]).toMatchObject({ attemptId: 'attempt-compaction', phase: 'compaction', raw });
    expect(attempts[4]).toMatchObject({ source: 'unavailable', dispatch: 'dispatch_uncertain', raw: { input: null, output: null } });
  } finally { await broker.close(); }
});

it('suppresses broker fallback coverage after exact measured native attempts', async () => {
  const run = native();
  const attempts: AttemptUsageInputV1[] = [];
  const broker = await createHermesBroker({ input, createRuntime: () => run.runtime, onAttemptUsage: attempt => attempts.push(attempt) });
  try {
    broker.expect({ sequence: 1, inputIds: ['input'], phase: 'foreground' });
    const response = fetch(broker.url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + broker.key, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'fixture', modelId: input.modelId, prompt: 'exact' }),
    });
    await vi.waitFor(() => expect(run.runtime.start).toHaveBeenCalledOnce());
    run.callbacks.onNativeAttemptUsage?.(run.owner, { ...sample, measurementCoverage: 'exact' });
    run.callbacks.onEvent({ ...run.owner, type: 'settled' });
    expect((await response).status).toBe(200);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ attemptScope: 'physical_attempt', measurementCoverage: 'exact' });
  } finally { await broker.close(); }
});

it('persists deduplicated owned evidence across restart and exports only redacted task totals', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gen-v1-task-usage-'));
  let store = new Store(dir);
  const receipt: AttemptUsageInputV1 = {
    ...sample, version: 1, taskKey: input.threadId, requestId: 'm11-request', parentAttemptId: null,
    owner: { threadId: input.threadId, runId: input.runId, epoch: input.epoch },
    binding: { providerId: 'openai', modelId: input.modelId, accountId: input.accountId ?? null, configDigest: 'a'.repeat(64) },
    reportedCurrency: null, pricing: null, estimate: null,
  };
  try {
    expect(typeof TaskAttemptEvidenceLog).toBe('function');
    const beforePrivateWrites = store.sequence;
    let log = new TaskAttemptEvidenceLog(store, 2);
    expect(log.record(input.threadId, receipt)).toBe('inserted');
    expect(log.record(input.threadId, receipt)).toBe('unchanged');
    expect(log.record(input.threadId, { ...receipt, owner: { ...receipt.owner, epoch: 4 } })).toBe('rejected');
    expect(log.record(input.threadId, { ...receipt, attemptId: 'failed-child', phase: 'child', outcome: 'failed' })).toBe('inserted');
    expect(log.report(input.threadId).totals.logicalTokens).toMatchObject({ knownSubtotal: 240, completeTotal: null });
    expect(log.record(input.threadId, { ...receipt, attemptId: 'overflow' })).toBe('overflow');
    expect(store.sequence).toBe(beforePrivateWrites);
    store.close();
    store = new Store(dir);
    log = new TaskAttemptEvidenceLog(store, 2);
    const report = log.report(input.threadId);
    expect(report).toMatchObject({ retainedLimitReached: true, missingLineage: 1, totals: { dispatched: 2, logicalTokens: { knownSubtotal: 240, completeTotal: null } } });
    expect(report.attempts).toHaveLength(2);
    expect(JSON.stringify(store.eventsAfter(0))).not.toContain('private-account');
    expect(JSON.stringify(report)).not.toContain('private-account');
    expect(JSON.stringify(report)).not.toContain('m11-request');
    expect(JSON.stringify(report)).not.toContain('attempt-one');
    expect(JSON.stringify(report)).not.toContain('task-outer');
    expect(log.report('unobserved-task').totals.logicalTokens.completeTotal).toBeNull();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('retains an unknown charge after start fails and denies another optional dispatch with an unproved hard budget', async () => {
  const run = native();
  run.runtime.start = vi.fn(async () => { throw new Error('fixture post-dispatch failure'); });
  const attempts: AttemptUsageInputV1[] = [];
  const budget = new RequestBudget({ maxInputTokens: 1000, maxCalls: 4 });
  const scheduler = new RequestScheduler(1);
  const broker = await createHermesBroker({ input, createRuntime: () => run.runtime, scheduler, budget, onAttemptUsage: row => attempts.push(row) });
  async function respond(sequence: number) {
    broker.expect({ sequence, inputIds: [], phase: 'background_review' });
    return fetch(broker.url, {
      method: 'POST', headers: { authorization: 'Bearer ' + broker.key, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'fixture', modelId: input.modelId, prompt: 'opaque' }),
    });
  }
  try {
    expect((await respond(1)).status).toBe(400);
    expect((await respond(2)).status).toBe(400);
    expect(run.runtime.start).toHaveBeenCalledOnce();
    expect(attempts).toMatchObject([
      { phase: 'learning', dispatch: 'dispatch_uncertain', attemptScope: 'unresolved', outcome: 'failed', raw: { input: null } },
      { phase: 'learning', dispatch: 'not_dispatched', outcome: 'failed' },
    ]);
  } finally { await broker.close(); }
});

it('keeps the account permit after a native timeout until disposal is confirmed', async () => {
  const run = native();
  run.runtime.start = vi.fn(async () => { throw new HarnessError('PI_WORKER_TIMEOUT', 'Synthetic worker deadline.'); });
  let confirmTeardown!: () => void;
  const teardown = new Promise<void>(resolve => { confirmTeardown = resolve; });
  run.runtime.dispose = vi.fn(() => teardown);
  const attempts: AttemptUsageInputV1[] = [];
  const scheduler = new RequestScheduler(1);
  const broker = await createHermesBroker({ input, createRuntime: () => run.runtime, scheduler, onAttemptUsage: row => attempts.push(row) });
  try {
    broker.expect({ sequence: 1, inputIds: ['input'], phase: 'foreground' });
    const response = fetch(broker.url, {
      method: 'POST', headers: { authorization: 'Bearer ' + broker.key, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'fixture', modelId: input.modelId, prompt: 'opaque' }),
    });
    await vi.waitFor(() => expect(run.runtime.dispose).toHaveBeenCalledOnce());
    const next = scheduler.acquire('openai', input.accountId ?? null);
    expect(scheduler.queueDelays()).toHaveLength(1);
    confirmTeardown();
    expect((await response).status).toBe(400);
    (await next).release();
    expect(scheduler.queueDelays()).toHaveLength(2);
    expect(attempts).toMatchObject([{ dispatch: 'dispatch_uncertain', attemptScope: 'unresolved', raw: { input: null, output: null } }]);
  } finally {
    confirmTeardown();
    await broker.close();
  }
});

it('verifies whole-task coverage only when the independent dispatch census and receipts match', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gen-v1-task-coverage-'));
  const store = new Store(dir);
  try {
    const receipt: AttemptUsageInputV1 = {
      ...sample, version: 1, taskKey: input.threadId, requestId: 'm11-request', parentAttemptId: null,
      phase: 'learning',
      owner: { threadId: input.threadId, runId: input.runId, epoch: input.epoch },
      binding: { providerId: 'openai', modelId: input.modelId, accountId: input.accountId ?? null, configDigest: 'c'.repeat(64) },
      reportedCurrency: null, pricing: null, estimate: null,
    };
    const observation = {
      version: 1 as const, requestId: 'm11-request',
      owner: { threadId: input.threadId, runId: input.runId, epoch: input.epoch, sequence: 1, inputIds: ['input'], phase: 'foreground' as const },
      binding: { providerId: 'openai', modelId: input.modelId, accountId: input.accountId ?? null },
      timings: { queued: 0, acquired: null, runtimeReady: null, requestSent: null, firstProviderDelta: null, firstPublicDelta: null, settled: null, teardownConfirmed: null },
      usage: { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, cost: null },
      usageConvention: 'unreported' as const, measurementSource: 'hermes-broker', outcome: 'completed' as const,
    };
    const log = new TaskAttemptEvidenceLog(store);
    expect(log.record(input.threadId, receipt)).toBe('inserted');
    expect(log.report(input.threadId)).toMatchObject({ wholeTaskCoverage: 'unverified', dispatchObservations: 0, unobservedAttempts: 1 });
    store.internal('fixture.model_request', input.threadId, () => store.put('modelRequest', 'modelRequest:m11-request', input.threadId, { id: 'modelRequest:m11-request', value: observation }));
    expect(log.report(input.threadId)).toMatchObject({ wholeTaskCoverage: 'complete', dispatchObservations: 1, uncoveredDispatches: 0, unobservedAttempts: 0 });
    store.internal('fixture.model_request_unmatched', input.threadId, () => store.put('modelRequest', 'modelRequest:unmatched', input.threadId, { id: 'modelRequest:unmatched', value: { ...observation, requestId: 'unmatched' } }));
    expect(log.report(input.threadId)).toMatchObject({ wholeTaskCoverage: 'incomplete', dispatchObservations: 2, uncoveredDispatches: 1, unobservedAttempts: 0 });
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('keeps whole-task coverage incomplete when a measured attempt remains unresolved', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gen-v1-task-unresolved-'));
  const store = new Store(dir);
  try {
    const base = {
      ...sample, version: 1 as const, taskKey: input.threadId, requestId: 'm11-request', parentAttemptId: null,
      owner: { threadId: input.threadId, runId: input.runId, epoch: input.epoch },
      binding: { providerId: 'openai', modelId: input.modelId, accountId: input.accountId ?? null, configDigest: 'd'.repeat(64) },
      reportedCurrency: null, pricing: null, estimate: null,
    };
    const unresolved: AttemptUsageInputV1 = {
      ...base, attemptId: 'learning-unresolved', phase: 'learning', attemptScope: 'unresolved', dispatch: 'dispatch_uncertain',
      source: 'unavailable', format: 'unknown', raw: { input: null, output: null, cacheRead: null, cacheWrite: null, reasoning: null, reportedCost: null },
    };
    const observation = {
      version: 1 as const, requestId: 'm11-request',
      owner: { threadId: input.threadId, runId: input.runId, epoch: input.epoch, sequence: 1, inputIds: ['input'], phase: 'background' as const },
      binding: { providerId: 'openai', modelId: input.modelId, accountId: input.accountId ?? null },
      timings: { queued: 0, acquired: null, runtimeReady: null, requestSent: null, firstProviderDelta: null, firstPublicDelta: null, settled: null, teardownConfirmed: null },
      usage: { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, cost: null },
      usageConvention: 'unreported' as const, measurementSource: 'hermes-broker', outcome: 'completed' as const,
    };
    const log = new TaskAttemptEvidenceLog(store);
    expect(log.record(input.threadId, { ...base, attemptId: 'learning-physical', phase: 'learning' })).toBe('inserted');
    expect(log.record(input.threadId, unresolved)).toBe('inserted');
    store.internal('fixture.model_request', input.threadId, () => store.put('modelRequest', 'modelRequest:m11-request', input.threadId, { id: 'modelRequest:m11-request', value: observation }));
    expect(log.report(input.threadId)).toMatchObject({
      wholeTaskCoverage: 'incomplete', dispatchObservations: 1, uncoveredDispatches: 0, unobservedAttempts: 0, unresolvedAttempts: 1,
      totals: { unknownAttemptCoverage: 1, logicalTokens: { completeTotal: null } },
    });
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each(['stop', 'failure'] as const)('lets only the opted-in service persist owned receipts through %s teardown', async reason => {
  const dir = mkdtempSync(join(tmpdir(), 'gen-v1-task-usage-service-'));
  const store = new Store(dir);
  const previous = native();
  const baseline = new Service(store, previous.runtime);
  expect(previous.callbacks.onAttemptUsage).toBeUndefined();
  expect(previous.callbacks.onNativeAttemptUsage).toBeUndefined();
  await baseline.dispose();
  const run = native();
  const service = new Service(store, run.runtime, { captureModelAttemptUsage: true });
  const current = { threadId: input.threadId, runId: input.runId, epoch: input.epoch };
  try {
    store.internal('fixture', current.threadId, () => store.put('thread', current.threadId, current.threadId, {
      id: current.threadId, ...current, modelId: input.modelId, accountId: input.accountId, title: 'Fixture', status: 'working',
    }));
    const receipt: AttemptUsageInputV1 = {
      ...sample, taskKey: current.threadId, version: 1, requestId: 'receipt', owner: current, parentAttemptId: null,
      binding: { providerId: 'openai', modelId: input.modelId, accountId: input.accountId ?? null, configDigest: 'b'.repeat(64) },
      reportedCurrency: null, pricing: null, estimate: null,
    };
    const capture = run.callbacks.onAttemptUsage;
    expect(capture).toBeTypeOf('function');
    capture?.({ ...receipt, owner: { ...current, epoch: current.epoch + 1 }, attemptId: 'stale-owner' });
    capture?.({ ...receipt, binding: { ...receipt.binding, accountId: 'wrong-account' }, attemptId: 'wrong-account' });
    capture?.({ ...receipt, binding: { ...receipt.binding, modelId: 'openai/wrong-model' }, attemptId: 'wrong-model' });
    capture?.(receipt);
    const nativeCapture = run.callbacks.onNativeAttemptUsage;
    expect(nativeCapture).toBeTypeOf('function');
    nativeCapture?.({ ...current, epoch: current.epoch + 1 }, { ...sample, attemptId: 'native-stale-owner' });
    nativeCapture?.(current, { ...sample, attemptId: 'native-physical' });
    expect(new TaskAttemptEvidenceLog(store).report(current.threadId).totals.dispatched).toBe(2);
    const snapshot = JSON.stringify(store.snapshot());
    expect(snapshot).not.toContain('privateTaskModelAttempt');
    expect(snapshot).not.toContain(sample.attemptId);
    run.runtime.cancel = vi.fn(async () => {
      capture?.({ ...receipt, attemptId: 'owned-teardown-charge', outcome: reason === 'stop' ? 'cancelled' : 'failed',
        attemptScope: 'unresolved', dispatch: 'dispatch_uncertain', source: 'unavailable', format: 'unknown',
        raw: { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, reportedCost: null },
      });
    });
    if (reason === 'stop') {
      await service.command({ id: 'stop-owned-task', type: 'run.stop', threadId: current.threadId, payload: {} });
    } else {
      run.callbacks.onEvent({ ...current, type: 'error', message: 'synthetic native failure' });
      await vi.waitFor(() => expect(run.runtime.cancel).toHaveBeenCalledOnce());
      await service.stopAll();
    }
    capture?.({ ...receipt, attemptId: 'outside-teardown' });
    const stopped = new TaskAttemptEvidenceLog(store).report(current.threadId);
    expect(stopped.attempts).toHaveLength(3);
    expect(stopped.attempts.at(-1)).toMatchObject({ outcome: reason === 'stop' ? 'cancelled' : 'failed', dispatch: 'dispatch_uncertain' });
    expect(stopped.attempts.some(attempt => attempt.cost.derived === 0.001 && attempt.cost.pricingVersion === 'synthetic-pricing-v1')).toBe(true);
    expect(stopped.totals).toMatchObject({ dispatched: 2, unknownAttemptCoverage: 1, logicalTokens: { completeTotal: null } });

  } finally {
    await service.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each(['queued', 'started'] as const)('reports %s cancellation with the correct dispatch certainty', async phase => {
  const run = native();
  const attempts: AttemptUsageInputV1[] = [];
  const scheduler = new RequestScheduler(1);
  const occupying = phase === 'queued' ? await scheduler.acquire('openai', input.accountId ?? null) : null;
  const admitted = vi.spyOn(scheduler, 'acquire');
  const broker = await createHermesBroker({ input, createRuntime: () => run.runtime, scheduler, onAttemptUsage: row => attempts.push(row) });
  try {
    broker.expect({ sequence: 1, inputIds: ['input'], phase: 'foreground' });
    const controller = new AbortController();
    const response = fetch(broker.url, {
      method: 'POST', headers: { authorization: 'Bearer ' + broker.key, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'fixture', modelId: input.modelId, prompt: 'opaque' }),
      signal: controller.signal,
    }).catch(() => null);
    if (phase === 'queued') await vi.waitFor(() => expect(admitted).toHaveBeenCalledOnce());
    else await vi.waitFor(() => expect(run.runtime.start).toHaveBeenCalledOnce());
    controller.abort();
    await response;
    await broker.close();
    expect(attempts).toMatchObject([{
      dispatch: phase === 'queued' ? 'not_dispatched' : 'dispatch_uncertain',
      attemptScope: phase === 'queued' ? 'physical_attempt' : 'unresolved',
      outcome: 'cancelled',
    }]);
    expect(run.runtime.start).toHaveBeenCalledTimes(phase === 'queued' ? 0 : 1);
  } finally {
    occupying?.release();
    await broker.close();
  }
});
