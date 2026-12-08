import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { RuntimeAdapter, RuntimeCallbacks, StartRun } from '../packages/contracts/index.ts';
import { ContextAuxiliaryCoordinator } from '../packages/core/context-auxiliary.ts';
import { createRelevanceObserver, createShadowRelevancePhase } from '../packages/core/context-relevance.ts';
import { Store } from '../packages/storage/store.ts';

const segment = { id: 'segment', inputSequence: 0, bytes: 10, kind: 'tool-result', completed: true, protected: false } as const;
const cut = (cutId: string) => ({ cutId, retainedTailStart: 1, inspectionBudgetBytes: 20, segments: [segment] });

it('evicts the oldest remembered cut instead of permanently saturating the metadata observer', () => {
  const observer = createRelevanceObserver();
  for (let index = 0; index < 2048; index++) expect(observer.observe(cut('cut-' + index))).not.toBeNull();
  expect(observer.observe(cut('cut-1'))).toBeNull();
  expect(observer.observe(cut('cut-2048'))).not.toBeNull();
  expect(observer.observe(cut('cut-1'))).toBeNull();
  expect(observer.observe(cut('cut-0'))).not.toBeNull();
});

it('evicts the oldest shadow cut while duplicate active cuts remain deduplicated', async () => {
  const phase = createShadowRelevancePhase({
    approval: { modelId: 'provider/model', accountId: null, budgetCalls: 4096 },
    observe: async () => ({ candidateIds: [], estimatedSavingsBytes: 0 }),
    schedule: () => 0,
    unschedule: () => {},
  });
  for (let index = 0; index < 2048; index++) {
    await expect(phase.run(cut('cut-' + index))).resolves.toMatchObject({ status: 'COMPLETED' });
  }
  await expect(phase.run(cut('cut-1'))).resolves.toMatchObject({ status: 'OBSERVER_UNAVAILABLE' });
  await expect(phase.run(cut('cut-2048'))).resolves.toMatchObject({ status: 'COMPLETED' });
  await expect(phase.run(cut('cut-1'))).resolves.toMatchObject({ status: 'OBSERVER_UNAVAILABLE' });
  await expect(phase.run(cut('cut-0'))).resolves.toMatchObject({ status: 'COMPLETED' });
});

it('scopes remembered shadow cuts to their owner thread', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'context-observer-scope-'));
  const store = new Store(directory);
  const starts: StartRun[] = [];
  const factory = (): RuntimeAdapter => {
    let callbacks!: RuntimeCallbacks;
    return {
      configure: value => { callbacks = value; },
      models: async () => [],
      start: async input => {
        starts.push(input);
        callbacks.onEvent({ ...input, type: 'assistant.message', messageId: 'reply', content: '{"candidateIds":[],"estimatedSavingsBytes":0}', inputIds: input.inputIds });
        callbacks.onEvent({ ...input, type: 'settled', aborted: false });
      },
      followUp: async () => { throw new Error('followUp denied'); },
      cancel: async () => {},
      compact: async () => { throw new Error('compact denied'); },
      history: async () => [],
      dispose: async () => {},
    };
  };
  const coordinator = new ContextAuxiliaryCoordinator(store, {
    approval: purpose => purpose === 'shadow-relevance' ? { modelId: 'local/fixture-model', accountId: null, budgetCalls: 4 } : null,
    factory,
    admit: async () => () => {},
  });
  try {
    await expect(coordinator.observeShadow({ threadId: 'thread-one', epoch: 1, cut: cut('shared-cut') })).resolves.toMatchObject({ status: 'COMPLETED' });
    await expect(coordinator.observeShadow({ threadId: 'thread-two', epoch: 1, cut: cut('shared-cut') })).resolves.toMatchObject({ status: 'COMPLETED' });
    await expect(coordinator.observeShadow({ threadId: 'thread-one', epoch: 1, cut: cut('shared-cut') })).resolves.toMatchObject({ status: 'OBSERVER_UNAVAILABLE' });
    expect(starts).toHaveLength(2);
  } finally {
    coordinator.dispose();
    store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  }
});
