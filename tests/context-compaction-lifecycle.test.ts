import { expect, it, vi } from 'vitest';
import { createPrecomputeExperiment } from '../packages/core/context-compaction.ts';

const binding = {
  generation: 8,
  modelId: 'model-1',
  accountId: 'account-1',
  workspaceId: 'workspace-1',
  instructionDigest: 'a'.repeat(64),
  toolRegistryDigest: 'b'.repeat(64),
  sourceCut: '4'.repeat(64),
};

it('reuses a matching settled precompute but replaces a stale settled slot', async () => {
  const summarize = vi.fn(async ({ prefixDigest }: { prefixDigest: string }) => ({ summaryRef: 'summary:' + prefixDigest, costBytes: 11 }));
  const experiment = createPrecomputeExperiment({ enabled: () => true, maxRetainedTailBytes: 1024, summarize });
  const first = { binding, prefixDigest: 'prefix-1' };
  expect(experiment.prepare(first).status).toBe('STARTED');
  await vi.waitFor(() => expect(experiment.use({ current: binding, prefixDigest: 'prefix-1', retainedTailBytes: 0 })).toEqual({ status: 'READY', summaryRef: 'summary:prefix-1' }));
  expect(experiment.prepare(first).status).toBe('ALREADY_RUNNING');
  expect(summarize).toHaveBeenCalledTimes(1);
  expect(experiment.prepare({ binding, prefixDigest: 'prefix-2' }).status).toBe('STARTED');
  expect(summarize).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(experiment.use({ current: binding, prefixDigest: 'prefix-2', retainedTailBytes: 0 })).toEqual({ status: 'READY', summaryRef: 'summary:prefix-2' }));
  expect(experiment.accounting()).toEqual({ attempts: 2, failed: 0, discarded: 1, costBytes: 22 });
});

it('keeps an in-flight precompute exclusive even when the next prefix differs', async () => {
  let finish!: (value: { summaryRef: string; costBytes: number }) => void;
  const summarize = vi.fn(() => new Promise<{ summaryRef: string; costBytes: number }>(resolve => { finish = resolve; }));
  const experiment = createPrecomputeExperiment({ enabled: () => true, maxRetainedTailBytes: 1024, summarize });
  expect(experiment.prepare({ binding, prefixDigest: 'prefix-1' }).status).toBe('STARTED');
  expect(experiment.prepare({ binding, prefixDigest: 'prefix-2' }).status).toBe('ALREADY_RUNNING');
  expect(summarize).toHaveBeenCalledTimes(1);
  finish({ summaryRef: 'summary:prefix-1', costBytes: 11 });
  await vi.waitFor(() => expect(experiment.use({ current: binding, prefixDigest: 'prefix-1', retainedTailBytes: 0 })).toEqual({ status: 'READY', summaryRef: 'summary:prefix-1' }));
});
