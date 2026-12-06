import { expect, it, vi } from 'vitest';
import * as compaction from '../packages/core/context-compaction.ts';
import type { CompactionCostDecisionInput } from '../packages/core/context-compaction.ts';
import fixture from './fixtures/m04-context-v3.json';

type Binding = { generation: number; modelId: string; accountId: string; workspaceId: string; instructionDigest: string; toolRegistryDigest: string; sourceCut: string };
type Candidate = { retained: readonly string[]; toolPairs: readonly { call: string; result: string }[]; status: string };
type CompactionModule = {
  previewCompaction(input: { binding: Binding; unresolvedRefs: readonly string[]; toolPairs: readonly { call: string; result: string }[] }): Candidate;
  evaluateCompactionCandidate(input: {
    candidate: Candidate; expected: Binding; current: Binding;
    cancelled: boolean; retainedTailBytes: number; maxRetainedTailBytes: number; nativeCasAvailable: boolean;
  }): { status: 'ELIGIBLE' | 'DISCARDED' | 'UNSUPPORTED_COMPACTION' };
};
async function loadCompaction(): Promise<CompactionModule> {
  const load = import.meta.glob<CompactionModule>([
    '../packages/core/context-compiler.ts',
    '../packages/core/context-compaction.ts',
  ]);
  const importer = load['../packages/core/context-compaction.ts'] ?? load['../packages/core/context-compiler.ts'];
  if (!importer) throw new Error('M04 loss-aware compaction has not been implemented');
  return importer();
}
const base: Binding = { generation: 8, modelId: 'model-1', accountId: 'account-1', workspaceId: 'workspace-1', instructionDigest: 'instruction-1', toolRegistryDigest: 'tools-1', sourceCut: '1:18' };

const tokenBasis = {
  kind: 'LOGICAL_TOKENS', modelRevision: 'model-1@2026-11',
  tokenizerDigest: '1'.repeat(64), framingDigest: '2'.repeat(64),
} as const;
const moneyBasis = { kind: 'MONEY_MICROS', currency: 'USD', pricingDigest: '3'.repeat(64) } as const;
const mask = 'DETERMINISTIC_MASK';
const native = 'NATIVE_SUMMARY';
const hybrid = 'HYBRID';

function costComparison(turns = 4) {
  const cut = {
    binding: { ...base, instructionDigest: 'a'.repeat(64), toolRegistryDigest: 'b'.repeat(64), sourceCut: '4'.repeat(64) },
    owner: { threadId: 'thread-1', runId: 'run-1', epoch: 8 },
    grantDigest: '5'.repeat(64), configurationDigest: '6'.repeat(64), requestId: 'request-9',
  };
  const candidate = compaction.previewCompaction({
    binding: cut.binding, unresolvedRefs: fixture.compaction.keep, toolPairs: fixture.compaction.toolPairs,
  });
  const masked = {
    cut, basis: tokenBasis, inferenceHorizon: turns, protectedProjectionRef: 'verified-mask-projection',
    perInferenceUpperBound: 80, summaryCostUpperBound: 0, cacheLossUpperBound: 10, rereadAndRetryUpperBound: 20,
    paidSummary: null, summaryApproval: null,
  };
  const nativeOffer = {
    ...masked, protectedProjectionRef: 'verified-native-projection',
    perInferenceUpperBound: 40, summaryCostUpperBound: 90, cacheLossUpperBound: 25, rereadAndRetryUpperBound: 15,
    paidSummary: { basis: moneyBasis, costUpperBoundMicros: 15 },
    summaryApproval: { cut, basis: moneyBasis, protectedProjectionRef: 'verified-native-projection',
      approvalRef: 'summary-reservation', approvedMicros: 20, reservedMicros: 15 },
  };
  const hybridOffer = {
    ...nativeOffer, protectedProjectionRef: 'verified-hybrid-projection',
    perInferenceUpperBound: 30, cacheLossUpperBound: 30, rereadAndRetryUpperBound: 20,
    summaryApproval: { ...nativeOffer.summaryApproval, protectedProjectionRef: 'verified-hybrid-projection' },
  };
  return {
    candidate, current: cut, nextInference: { cut, phase: 'foreground', remainingInferencesLowerBound: turns },
    keep: { cut, basis: tokenBasis, inferenceHorizon: turns, perInferenceLowerBound: 100 },
    alternatives: { [mask]: masked, [native]: nativeOffer, [hybrid]: hybridOffer },
    cancelled: false, retainedTailBytes: 256, maxRetainedTailBytes: 1024, nativeCasAvailable: true,
  } satisfies CompactionCostDecisionInput;
}

it('compares complete same-cut bounds for keep, mask, native summary and hybrid', () => {
  const input = costComparison();
  expect(compaction.evaluateCompactionCosts(input)).toEqual({
    recommendation: hybrid,
    alternatives: {
      [mask]: { status: 'QUALIFIED', minimumSavings: 50 },
      [native]: { status: 'QUALIFIED', minimumSavings: 110 },
      [hybrid]: { status: 'QUALIFIED', minimumSavings: 140 },
    },
    basis: tokenBasis,
  });
  expect(input.candidate.retained).toEqual(fixture.compaction.keep);
  expect(input.candidate.toolPairs).toEqual(fixture.compaction.toolPairs);
  expect(input.candidate.status).toBe('READY');
});

it('keeps the full cut when the proved remaining work does not repay any approach', () => {
  const input = costComparison(1);
  expect(compaction.evaluateCompactionCosts(input)).toMatchObject({
    recommendation: 'KEEP',
    alternatives: {
      [mask]: { status: 'NO_POSITIVE_NET' }, [native]: { status: 'NO_POSITIVE_NET' }, [hybrid]: { status: 'NO_POSITIVE_NET' },
    },
  });
});

it('holds otherwise matching cost bounds estimated for a shorter inference horizon', () => {
  const short = costComparison(1);
  const long = costComparison(4);
  const hold = { status: 'HOLD_NATIVE_COMPACTION' };
  expect(compaction.evaluateCompactionCosts({ ...long, keep: short.keep, alternatives: short.alternatives })).toMatchObject({
    recommendation: 'KEEP', alternatives: { [mask]: hold, [native]: hold, [hybrid]: hold },
  });
  expect(compaction.evaluateCompactionCosts({ ...long, alternatives: { ...long.alternatives, [hybrid]: short.alternatives[hybrid] } }))
    .toMatchObject({ recommendation: native, alternatives: { [hybrid]: hold } });
  expect(compaction.evaluateCompactionCosts(long)).toMatchObject({ recommendation: hybrid });
});

it('requires strictly positive savings after summary, cache loss and all likely reread or retry costs', () => {
  const input = costComparison(2);
  const offer = { ...input.alternatives[native], summaryCostUpperBound: 80, cacheLossUpperBound: 25, rereadAndRetryUpperBound: 15 };
  const alternatives = { [mask]: null, [native]: offer, [hybrid]: null };
  expect(compaction.evaluateCompactionCosts({ ...input, alternatives })).toMatchObject({
    recommendation: 'KEEP', alternatives: { [native]: { status: 'NO_POSITIVE_NET' } },
  });
  expect(compaction.evaluateCompactionCosts({ ...input, alternatives: { ...alternatives, [native]: { ...offer, rereadAndRetryUpperBound: 14 } } }))
    .toMatchObject({ recommendation: native, alternatives: { [native]: { status: 'QUALIFIED', minimumSavings: 1 } } });
});

it('prefers the deterministic mask on equal qualified lower-bound savings', () => {
  const input = costComparison();
  const alternatives = { ...input.alternatives, [native]: { ...input.alternatives[native], perInferenceUpperBound: 55 },
    [hybrid]: { ...input.alternatives[hybrid], perInferenceUpperBound: 50, rereadAndRetryUpperBound: 30 } };
  expect(compaction.evaluateCompactionCosts({ ...input, alternatives })).toMatchObject({
    recommendation: mask, alternatives: { [native]: { minimumSavings: 50 }, [hybrid]: { minimumSavings: 50 } },
  });
});

it('holds every alternative without a proved next foreground inference and positive remaining-work lower bound', () => {
  const input = costComparison();
  const hold = { status: 'HOLD_NATIVE_COMPACTION' };
  for (const nextInference of [null, { ...input.nextInference, phase: 'auxiliary_summary' },
    ...[null, 0, -1, NaN, 1.25, Number.MAX_SAFE_INTEGER + 1].map(remainingInferencesLowerBound => ({
      ...input.nextInference, remainingInferencesLowerBound,
    })),
    { ...input.nextInference, cut: { ...input.current, requestId: 'previous-request' } },
  ]) {
    expect(compaction.evaluateCompactionCosts({ ...input, nextInference } as CompactionCostDecisionInput)).toMatchObject({
      recommendation: 'KEEP', alternatives: { [mask]: hold, [native]: hold, [hybrid]: hold },
    });
  }
});

it('holds every alternative on owner, grant, configuration or source drift', () => {
  const input = costComparison();
  const { current } = input;
  const changes = [
    { owner: { ...current.owner, threadId: 'other-thread' } },
    { owner: { ...current.owner, runId: 'other-run' } },
    { owner: { ...current.owner, epoch: 9 } },
    { grantDigest: '7'.repeat(64) },
    { configurationDigest: '8'.repeat(64) },
    ...Object.entries({ generation: 9, modelId: 'other-model', accountId: 'other-account', workspaceId: 'other-workspace',
      instructionDigest: 'other-instruction', toolRegistryDigest: 'other-tools', sourceCut: '9'.repeat(64) }).map(([field, value]) => ({
      binding: { ...current.binding, [field]: value },
    })),
  ];
  const hold = { status: 'HOLD_NATIVE_COMPACTION' };
  for (const change of changes) {
    expect(compaction.evaluateCompactionCosts({ ...input, current: { ...current, ...change } }), JSON.stringify(change)).toMatchObject({
      recommendation: 'KEEP', alternatives: { [mask]: hold, [native]: hold, [hybrid]: hold },
    });
  }
});

it('holds a cancelled, unready or oversized protected cut', () => {
  const input = costComparison();
  const hold = { status: 'HOLD_NATIVE_COMPACTION' };
  for (const change of [{ cancelled: true }, { current: null }, { retainedTailBytes: 1025 },
    { candidate: { ...input.candidate, status: 'DISCARDED' as const } }]) {
    expect(compaction.evaluateCompactionCosts({ ...input, ...change }), JSON.stringify(change)).toMatchObject({
      recommendation: 'KEEP', alternatives: { [mask]: hold, [native]: hold, [hybrid]: hold },
    });
  }
});

it('requires a current calibrated keep bound before comparing a projection', () => {
  const input = costComparison();
  const hold = { status: 'HOLD_NATIVE_COMPACTION' };
  for (const keep of [null, { ...input.keep, basis: null }, { ...input.keep, perInferenceLowerBound: null },
    { ...input.keep, basis: { kind: 'UTF8_BYTES' } }, { ...input.keep, basis: { ...tokenBasis, tokenizerDigest: 'unqualified' } },
    { ...input.keep, cut: { ...input.current, requestId: 'older-request' } },
  ]) {
    expect(compaction.evaluateCompactionCosts({ ...input, keep } as CompactionCostDecisionInput)).toMatchObject({
      recommendation: 'KEEP', alternatives: { [mask]: hold, [native]: hold, [hybrid]: hold }, basis: null,
    });
  }
});

it('keeps shadow mask and unsupported native apply outside the qualified alternatives', () => {
  const input = costComparison();
  const alternatives = { ...input.alternatives, [mask]: { ...input.alternatives[mask], protectedProjectionRef: null } };
  const hold = { status: 'HOLD_NATIVE_COMPACTION' };
  expect(compaction.evaluateCompactionCosts({ ...input, alternatives, nativeCasAvailable: false })).toMatchObject({
    recommendation: 'KEEP', alternatives: { [mask]: hold, [native]: hold, [hybrid]: hold },
  });
  for (const nativeCasAvailable of [false, 'unknown']) {
    expect(compaction.evaluateCompactionCosts({ ...input, nativeCasAvailable } as CompactionCostDecisionInput)).toMatchObject({
      recommendation: 'KEEP', alternatives: { [mask]: hold, [native]: hold, [hybrid]: hold },
    });
  }
});

it('requires every cost component, a qualified matching unit and the current cut for each offer', () => {
  const input = costComparison();
  const offer = input.alternatives[mask];
  for (const change of [{ summaryCostUpperBound: null }, { cacheLossUpperBound: null }, { rereadAndRetryUpperBound: null },
    { perInferenceUpperBound: null }, { perInferenceUpperBound: -1 }, { cacheLossUpperBound: NaN }, { rereadAndRetryUpperBound: 1.5 },
    { summaryCostUpperBound: 1 }, { basis: moneyBasis }, { basis: { ...tokenBasis, framingDigest: '7'.repeat(64) } },
    { cut: { ...input.current, configurationDigest: '8'.repeat(64) } },
  ]) {
    const alternatives = { ...input.alternatives, [mask]: { ...offer, ...change } };
    expect(compaction.evaluateCompactionCosts({ ...input, alternatives }), JSON.stringify(change)).toMatchObject({
      recommendation: hybrid, alternatives: { [mask]: { status: 'HOLD_NATIVE_COMPACTION' } },
    });
  }
});

it('holds native summary without independently approved and reserved exact-cut spend', () => {
  const input = costComparison();
  const offer = input.alternatives[native];
  const { summaryApproval } = offer;
  for (const change of [{ summaryApproval: null }, { paidSummary: null },
    { paidSummary: { ...offer.paidSummary, basis: null } },
    { summaryApproval: { ...summaryApproval, approvalRef: '' } },
    { summaryApproval: { ...summaryApproval, reservedMicros: 14 } },
    { summaryApproval: { ...summaryApproval, approvedMicros: 14 } },
    { summaryApproval: { ...summaryApproval, protectedProjectionRef: 'different-candidate' } },
    { summaryApproval: { ...summaryApproval, cut: { ...input.current, grantDigest: '8'.repeat(64) } } },
    { summaryApproval: { ...summaryApproval, basis: { ...moneyBasis, currency: 'EUR' } } },
  ]) {
    const alternatives = { ...input.alternatives, [native]: { ...offer, ...change }, [hybrid]: null };
    expect(compaction.evaluateCompactionCosts({ ...input, alternatives } as CompactionCostDecisionInput), JSON.stringify(change)).toMatchObject({
      recommendation: mask, alternatives: { [native]: { status: 'HOLD_NATIVE_COMPACTION' } },
    });
  }
});

it('compares monetary amounts at one pinned pricing convention without accepting omitted summary spend', () => {
  const input = costComparison();
  const offer = { ...input.alternatives[native], basis: moneyBasis, summaryCostUpperBound: 15 };
  const priced = { ...input, keep: { ...input.keep, basis: moneyBasis }, alternatives: { [mask]: null, [native]: offer, [hybrid]: null } };
  expect(compaction.evaluateCompactionCosts(priced)).toMatchObject({
    recommendation: native, basis: moneyBasis, alternatives: { [native]: { status: 'QUALIFIED', minimumSavings: 185 } },
  });
  for (const change of [{ summaryCostUpperBound: 14 }, { basis: { ...moneyBasis, pricingDigest: '7'.repeat(64) } }]) {
    expect(compaction.evaluateCompactionCosts({ ...priced, alternatives: { ...priced.alternatives, [native]: { ...offer, ...change } } }))
      .toMatchObject({ recommendation: 'KEEP', alternatives: { [native]: { status: 'HOLD_NATIVE_COMPACTION' } } });
  }
});

it('holds unsafe comparison totals without rounding them into positive evidence', () => {
  const input = costComparison(Number.MAX_SAFE_INTEGER);
  expect(compaction.evaluateCompactionCosts(input)).toMatchObject({
    recommendation: 'KEEP', alternatives: { [mask]: { status: 'HOLD_NATIVE_COMPACTION' },
      [native]: { status: 'HOLD_NATIVE_COMPACTION' }, [hybrid]: { status: 'HOLD_NATIVE_COMPACTION' } },
  });
});

const setup = async () => {
  const api = await loadCompaction();
  const input = { binding: base, unresolvedRefs: fixture.compaction.keep, toolPairs: fixture.compaction.toolPairs };
  const candidate = api.previewCompaction(input);
  return { api, input, options: { candidate, expected: base, current: base, cancelled: false, retainedTailBytes: 256, maxRetainedTailBytes: 1024, nativeCasAvailable: true } };
};
it('retains unresolved references and complete tool pairs without rewriting the source', async () => {
  const { input, options } = await setup();
  expect(options.candidate.retained).toEqual(fixture.compaction.keep);
  expect(options.candidate.toolPairs).toEqual(fixture.compaction.toolPairs);
  expect(options.candidate.status).not.toBe('APPLIED');
  expect(input.binding).toEqual(base);
  expect(input.toolPairs).toEqual([{ call: 'call-2', result: 'result-2' }]);
});
it('refuses each binding change even when an adapter is present', async () => {
  const { api, options } = await setup();
  for (const [field, value] of [
    ['generation', 9], ['modelId', 'model-2'], ['accountId', 'account-2'],
    ['workspaceId', 'workspace-2'], ['instructionDigest', 'instruction-2'],
    ['toolRegistryDigest', 'tools-2'], ['sourceCut', '1:17'],
  ] as const) {
    expect(api.evaluateCompactionCandidate({ ...options, current: { ...base, [field]: value } }).status, field).toBe('DISCARDED');
  }
});
it('refuses cancellation, an oversized new tail, and unavailable native compare-and-swap', async () => {
  const { api, options } = await setup();
  expect(api.evaluateCompactionCandidate({ ...options, cancelled: true }).status).toBe('DISCARDED');
  expect(api.evaluateCompactionCandidate({ ...options, retainedTailBytes: 1025 }).status).toBe('DISCARDED');
  expect(api.evaluateCompactionCandidate({ ...options, nativeCasAvailable: false }).status).toBe(fixture.compaction.unsupportedNativeResult);
});

it('mints one candidate identity per exact binding and validates the strict metadata sidecar', async () => {
  const { createCompactionCandidateRegistry } = await loadCompaction() as unknown as {
    createCompactionCandidateRegistry: (options?: { mintId?: () => string }) => {
      prepare(input: { binding: Binding; unresolvedRefs: readonly string[]; toolPairs: readonly { call: string; result: string }[]; sourceInterval?: { firstSeq: number; lastSeq: number } | null }): { metadata: { version: 1; candidateId: string; binding: Binding; summaryRef: string | null; sourceInterval: { firstSeq: number; lastSeq: number } | null; usageObservationRef: string | null }; candidate: Candidate };
      markReady(candidateId: string): void; markDiscarded(candidateId: string): void;
      get(candidateId: string): { metadata: { candidateId: string; sourceInterval: { firstSeq: number; lastSeq: number } | null }; candidate: Candidate } | undefined;
    };
  };
  const minted: string[] = [];
  const registry = createCompactionCandidateRegistry({ mintId: () => { const id = 'candidate-' + minted.length; minted.push(id); return id; } });
  const input = { binding: base, unresolvedRefs: fixture.compaction.keep, toolPairs: fixture.compaction.toolPairs, sourceInterval: { firstSeq: 1, lastSeq: 18 } };
  const first = registry.prepare(input);
  expect(first.metadata).toEqual({ version: 1, candidateId: 'candidate-0', binding: base, summaryRef: null, sourceInterval: { firstSeq: 1, lastSeq: 18 }, usageObservationRef: null });
  expect(first.candidate.status).toBe('PREPARING');
  const retry = registry.prepare(input);
  expect(retry.metadata.candidateId).toBe('candidate-0');
  expect(minted).toEqual(['candidate-0']);
  registry.markReady('candidate-0');
  expect(registry.prepare(input).metadata.candidateId).toBe('candidate-0');
  expect(registry.get('candidate-0')?.candidate.status).toBe('READY');
  registry.markDiscarded('candidate-0');
  const next = registry.prepare(input);
  expect(next.metadata.candidateId).toBe('candidate-1');
  expect(registry.get('candidate-0')?.candidate.status).toBe('DISCARDED');
  expect(() => registry.prepare({ ...input, sourceInterval: { firstSeq: -1, lastSeq: 18 } })).toThrow(RangeError);
  expect(() => registry.prepare({ ...input, sourceInterval: { firstSeq: 4, lastSeq: 3 } })).toThrow(RangeError);
  expect(() => registry.prepare({ ...input, sourceInterval: { firstSeq: 1.5, lastSeq: 18 } })).toThrow(RangeError);
  registry.markDiscarded('candidate-1');
  expect(registry.prepare({ ...input, sourceInterval: null }).metadata.sourceInterval).toBeNull();
  expect(registry.get('candidate-0')?.metadata.sourceInterval).toEqual({ firstSeq: 1, lastSeq: 18 });
});

it('never invokes the native apply operation for a stale or cancelled binding', async () => {
  const { applyCompactionCandidate } = await loadCompaction() as unknown as {
    applyCompactionCandidate: (input: {
      candidate: Candidate; expected: Binding; current: Binding; cancelled: boolean;
      retainedTailBytes: number; maxRetainedTailBytes: number;
      nativeApply?: (candidate: Candidate) => Promise<{ generation: number; usageObservationRef: string }>;
    }) => Promise<{ status: string; generation?: number; usageObservationRef?: string }>;
  };
  const { options } = await setup();
  let applied = 0;
  const nativeApply = async () => { applied++; return { generation: base.generation + 1, usageObservationRef: 'usage-observation-1' }; };
  const stale = await applyCompactionCandidate({ ...options, current: { ...base, generation: base.generation + 1 }, nativeApply });
  expect(stale.status).toBe('DISCARDED');
  expect(applied).toBe(0);
  expect((await applyCompactionCandidate({ ...options, cancelled: true, nativeApply })).status).toBe('DISCARDED');
  expect(applied).toBe(0);
  expect((await applyCompactionCandidate({ ...options, retainedTailBytes: 2048, nativeApply })).status).toBe('DISCARDED');
  expect(applied).toBe(0);
  expect((await applyCompactionCandidate({ ...options })).status).toBe('UNSUPPORTED_COMPACTION');
  const fresh = await applyCompactionCandidate({ ...options, nativeApply });
  expect(fresh).toMatchObject({ status: 'APPLIED', generation: base.generation + 1, usageObservationRef: 'usage-observation-1' });
  expect(applied).toBe(1);
  const failed = await applyCompactionCandidate({ ...options, nativeApply: async () => { applied++; throw new Error('native apply failed'); } });
  expect(failed.status).toBe('FAILED');
  expect(applied).toBe(2);
  expect(options.candidate.status).toBe('READY');
});

it('discards precompute candidates on rewind, instruction change, cancellation and an oversized tail, keeping failed calls in cost accounting', async () => {
  const { createPrecomputeExperiment } = await loadCompaction() as unknown as {
    createPrecomputeExperiment: (options: {
      enabled: () => boolean; maxRetainedTailBytes: number;
      summarize: (input: { binding: Binding; prefixDigest: string }) => Promise<{ summaryRef: string; costBytes: number }>;
    }) => {
      prepare(input: { binding: Binding; prefixDigest: string }): { status: string };
      use(input: { current: Binding; prefixDigest: string; retainedTailBytes: number }): { status: string; summaryRef?: string };
      cancel(): void;
      accounting(): { attempts: number; failed: number; discarded: number; costBytes: number };
    };
  };
  let enabled = true, failNext = false;
  const experiment = createPrecomputeExperiment({
    enabled: () => enabled, maxRetainedTailBytes: 1024,
    summarize: async ({ prefixDigest }) => {
      if (failNext) { failNext = false; throw Object.assign(new Error('background call failed'), { costBytes: 7 }); }
      return { summaryRef: 'summary:' + prefixDigest, costBytes: 11 };
    },
  });
  expect(experiment.use({ current: base, prefixDigest: 'prefix-1', retainedTailBytes: 0 }).status).toBe('NOT_READY');
  expect(experiment.prepare({ binding: base, prefixDigest: 'prefix-1' }).status).toBe('STARTED');
  expect(experiment.prepare({ binding: base, prefixDigest: 'prefix-1' }).status).toBe('ALREADY_RUNNING');
  await vi.waitFor(() => expect(experiment.use({ current: base, prefixDigest: 'prefix-1', retainedTailBytes: 256 }).status).toBe('READY'));
  expect(experiment.use({ current: base, prefixDigest: 'prefix-1', retainedTailBytes: 256 }).summaryRef).toBe('summary:prefix-1');
  expect(experiment.use({ current: { ...base, sourceCut: '1:19' }, prefixDigest: 'prefix-1', retainedTailBytes: 256 }).status).toBe('DISCARDED');
  expect(experiment.prepare({ binding: base, prefixDigest: 'prefix-1' }).status).toBe('STARTED');
  await vi.waitFor(() => expect(experiment.use({ current: base, prefixDigest: 'prefix-1', retainedTailBytes: 0 }).status).toBe('READY'));
  expect(experiment.use({ current: { ...base, instructionDigest: 'instruction-2' }, prefixDigest: 'prefix-1', retainedTailBytes: 0 }).status).toBe('DISCARDED');
  expect(experiment.prepare({ binding: base, prefixDigest: 'prefix-1' }).status).toBe('STARTED');
  await vi.waitFor(() => expect(experiment.use({ current: base, prefixDigest: 'prefix-1', retainedTailBytes: 0 }).status).toBe('READY'));
  expect(experiment.use({ current: { ...base, modelId: 'model-2' }, prefixDigest: 'prefix-1', retainedTailBytes: 0 }).status).toBe('DISCARDED');
  expect(experiment.prepare({ binding: base, prefixDigest: 'prefix-1' }).status).toBe('STARTED');
  await vi.waitFor(() => expect(experiment.use({ current: base, prefixDigest: 'prefix-1', retainedTailBytes: 0 }).status).toBe('READY'));
  expect(experiment.use({ current: base, prefixDigest: 'prefix-1', retainedTailBytes: 1025 }).status).toBe('DISCARDED');
  expect(experiment.prepare({ binding: base, prefixDigest: 'prefix-2' }).status).toBe('STARTED');
  experiment.cancel();
  expect(experiment.use({ current: base, prefixDigest: 'prefix-2', retainedTailBytes: 0 }).status).toBe('NOT_READY');
  expect(experiment.prepare({ binding: base, prefixDigest: 'prefix-3' }).status).toBe('ALREADY_RUNNING');
  await vi.waitFor(() => expect(experiment.accounting().costBytes).toBe(5 * 11));
  failNext = true;
  expect(experiment.prepare({ binding: base, prefixDigest: 'prefix-3' }).status).toBe('STARTED');
  await vi.waitFor(() => expect(experiment.accounting().failed).toBe(1));
  expect(experiment.use({ current: base, prefixDigest: 'prefix-3', retainedTailBytes: 0 }).status).toBe('NOT_READY');
  enabled = false;
  expect(experiment.prepare({ binding: base, prefixDigest: 'prefix-4' }).status).toBe('DISABLED');
  const accounting = experiment.accounting();
  expect(accounting.attempts).toBe(6);
  expect(accounting.failed).toBe(1);
  expect(accounting.discarded).toBeGreaterThanOrEqual(5);
  expect(accounting.costBytes).toBe(5 * 11 + 7);
});

it.each(['completed', 'failed'] as const)('retains a cancelled precompute slot until its %s background call actually settles', async outcome => {
  const { createPrecomputeExperiment } = await import('../packages/core/context-compaction.ts');
  type Summary = { summaryRef: string; costBytes: number };
  const completions: Array<{ resolve(value: Summary): void; reject(error: Error): void }> = [];
  const experiment = createPrecomputeExperiment({
    enabled: () => true, maxRetainedTailBytes: 1024,
    summarize: () => new Promise<Summary>((resolve, reject) => completions.push({ resolve, reject })),
  });
  const request = { binding: base, prefixDigest: 'prefix-first' };
  expect(experiment.prepare(request).status).toBe('STARTED');
  experiment.cancel();
  experiment.cancel();
  expect(experiment.prepare({ ...request, prefixDigest: 'prefix-next' }).status).toBe('ALREADY_RUNNING');
  expect(completions).toHaveLength(1);
  expect(experiment.accounting()).toEqual({ attempts: 1, failed: 0, discarded: 1, costBytes: 0 });
  if (outcome === 'completed') completions[0]!.resolve({ summaryRef: 'obsolete-summary', costBytes: 11 });
  else completions[0]!.reject(Object.assign(new Error('Cancelled work failed after spending its budget'), { costBytes: 11 }));
  await vi.waitFor(() => expect(experiment.accounting().costBytes).toBe(11));
  expect(experiment.use({ current: base, prefixDigest: request.prefixDigest, retainedTailBytes: 0 }).status).toBe('NOT_READY');
  expect(experiment.prepare({ ...request, prefixDigest: 'prefix-next' }).status).toBe('STARTED');
  completions[1]!.resolve({ summaryRef: 'current-summary', costBytes: 13 });
  await vi.waitFor(() => expect(experiment.use({ current: base, prefixDigest: 'prefix-next', retainedTailBytes: 0 })).toEqual({ status: 'READY', summaryRef: 'current-summary' }));
  expect(experiment.accounting()).toEqual({ attempts: 2, failed: outcome === 'failed' ? 1 : 0, discarded: 1, costBytes: 24 });
});

it('discards a ready precompute candidate when its host experiment is disabled', async () => {
  const { createPrecomputeExperiment } = await import('../packages/core/context-compaction.ts');
  let enabled = true;
  const experiment = createPrecomputeExperiment({ enabled: () => enabled, maxRetainedTailBytes: 1024,
    summarize: async () => ({ summaryRef: 'disabled-summary', costBytes: 11 }) });
  experiment.prepare({ binding: base, prefixDigest: 'prefix' });
  const current = { current: base, prefixDigest: 'prefix', retainedTailBytes: 0 };
  await vi.waitFor(() => expect(experiment.use(current).status).toBe('READY'));
  enabled = false;
  expect(experiment.use(current).status).toBe('DISCARDED');
  enabled = true;
  expect(experiment.use(current).status).toBe('NOT_READY');
  expect(experiment.accounting()).toEqual({ attempts: 1, failed: 0, discarded: 1, costBytes: 11 });
});

it('accounts for synchronous precompute failures and releases their occupied slot', async () => {
  const { createPrecomputeExperiment } = await import('../packages/core/context-compaction.ts');
  let calls = 0;
  const experiment = createPrecomputeExperiment({ enabled: () => true, maxRetainedTailBytes: 1024,
    summarize: () => { if (++calls === 1) throw Object.assign(new Error('Synchronous summarizer failure'), { costBytes: 7 }); return Promise.resolve({ summaryRef: 'retry-summary', costBytes: 11 }); } });
  const request = { binding: base, prefixDigest: 'prefix' };
  expect(experiment.prepare(request).status).toBe('STARTED');
  expect(experiment.accounting()).toEqual({ attempts: 1, failed: 1, discarded: 0, costBytes: 7 });
  expect(experiment.prepare(request).status).toBe('STARTED');
  await vi.waitFor(() => expect(experiment.use({ current: base, prefixDigest: 'prefix', retainedTailBytes: 0 })).toEqual({ status: 'READY', summaryRef: 'retry-summary' }));
});

it('gates the shadow relevance phase on an approved auxiliary budget and a fixed six-second timeout', async () => {
  type ShadowCut = { cutId: string; retainedTailStart: number; inspectionBudgetBytes: number; segments: readonly { id: string; inputSequence: number; bytes: number; kind: string; completed: boolean; protected: boolean }[] };
  type ShadowResult = { status: 'OBSERVER_UNAVAILABLE' | 'COMPLETED' | 'TIMED_OUT' | 'FAILED' | 'CANCELLED'; observation: { candidateIds: readonly string[]; estimatedSavingsBytes: number } | null };
  const { createShadowRelevancePhase, SHADOW_OBSERVER_TIMEOUT_MS } = await import('../packages/core/context-relevance.ts') as {
    createShadowRelevancePhase: (options: {
      approval: { modelId: string; accountId: string; budgetCalls: number } | null;
      observe: (cut: ShadowCut) => Promise<{ candidateIds: readonly string[]; estimatedSavingsBytes: number }>;
      schedule?: (callback: () => void, ms: number) => unknown; unschedule?: (handle: unknown) => void;
    }) => { run(cut: ShadowCut): Promise<ShadowResult>; cancel(): void };
    SHADOW_OBSERVER_TIMEOUT_MS: number;
  };
  expect(SHADOW_OBSERVER_TIMEOUT_MS).toBe(6000);
  const cut = Object.freeze({ cutId: 'shadow-cut-1', retainedTailStart: 5, inspectionBudgetBytes: 1000, segments: Object.freeze([
    Object.freeze({ id: 'old', inputSequence: 1, bytes: 100, kind: 'tool-result', completed: true, protected: false }),
  ]) });
  const serialized = JSON.stringify(cut);
  let calls = 0;
  const observe = async () => { calls++; return { candidateIds: ['old'], estimatedSavingsBytes: 100 }; };
  const unapproved = createShadowRelevancePhase({ approval: null, observe });
  expect(await unapproved.run(cut)).toMatchObject({ status: 'OBSERVER_UNAVAILABLE', observation: null });
  expect(calls).toBe(0);
  const scheduled: Array<() => void> = [];
  const phase = createShadowRelevancePhase({
    approval: { modelId: 'aux-model', accountId: 'aux-account', budgetCalls: 1 }, observe,
    schedule: (callback) => { scheduled.push(callback); return scheduled.length; }, unschedule: () => {},
  });
  const pending = phase.run(cut);
  expect(calls).toBe(1);
  scheduled[0]!();
  expect(await pending).toMatchObject({ status: 'TIMED_OUT', observation: null });
  expect(await phase.run(cut)).toMatchObject({ status: 'OBSERVER_UNAVAILABLE', observation: null });
  expect(calls).toBe(1);
  const failing = createShadowRelevancePhase({
    approval: { modelId: 'aux-model', accountId: 'aux-account', budgetCalls: 2 },
    observe: async () => { calls++; throw new Error('observer failed'); },
  });
  expect(await failing.run(cut)).toMatchObject({ status: 'FAILED', observation: null });
  expect(JSON.stringify(cut)).toBe(serialized);
  const cancelled = createShadowRelevancePhase({
    approval: { modelId: 'aux-model', accountId: 'aux-account', budgetCalls: 2 },
    observe: () => new Promise(() => {}),
    schedule: () => 1, unschedule: () => {},
  });
  const running = cancelled.run(cut);
  cancelled.cancel();
  expect(await running).toMatchObject({ status: 'CANCELLED', observation: null });
  const healthy = createShadowRelevancePhase({ approval: { modelId: 'aux-model', accountId: 'aux-account', budgetCalls: 2 }, observe });
  expect(await healthy.run(cut)).toEqual({ status: 'COMPLETED', observation: { candidateIds: ['old'], estimatedSavingsBytes: 100 } });
  expect(JSON.stringify(cut)).toBe(serialized);
  const once = createShadowRelevancePhase({ approval: { modelId: 'aux-model', accountId: 'aux-account', budgetCalls: 3 }, observe });
  const before = calls;
  expect(await once.run(cut)).toMatchObject({ status: 'COMPLETED' });
  expect(await once.run(cut)).toMatchObject({ status: 'OBSERVER_UNAVAILABLE', observation: null });
  expect(calls).toBe(before + 1);
  expect(await once.run({ ...cut, cutId: 'shadow-cut-2' })).toMatchObject({ status: 'COMPLETED' });
  expect(calls).toBe(before + 2);
  expect(await once.run({ ...cut, cutId: '' })).toMatchObject({ status: 'OBSERVER_UNAVAILABLE', observation: null });
  expect(calls).toBe(before + 2);
});

it.each([
  ['an explicit default account', {accountId: null}, true],
  ['a named account', {accountId: 'aux-account'}, true],
  ['a missing account', {}, false],
  ['an undefined account', {accountId: undefined}, false],
  ['an empty account', {accountId: ''}, false],
  ['a non-string account', {accountId: 1}, false],
] as const)('requires an explicit approved shadow route for %s', async (_label, account, available) => {
  const {createShadowRelevancePhase} = await import('../packages/core/context-relevance.ts');
  const observe = vi.fn(async () => ({candidateIds: ['old'], estimatedSavingsBytes: 100}));
  // Malformed runtime objects deliberately exercise the admission boundary.
  const approval = {modelId: 'aux-model', budgetCalls: 1, ...account} as Parameters<typeof createShadowRelevancePhase>[0]['approval'];
  const phase = createShadowRelevancePhase({approval, observe});
  const cut = Object.freeze({cutId: 'account-cut', retainedTailStart: 5, inspectionBudgetBytes: 1000, segments: Object.freeze([
    Object.freeze({id: 'old', inputSequence: 1, bytes: 100, kind: 'tool-result', completed: true, protected: false}),
  ])});
  const before = JSON.stringify(cut);
  expect(await phase.run(cut)).toEqual(available
    ? {status: 'COMPLETED', observation: {candidateIds: ['old'], estimatedSavingsBytes: 100}}
    : {status: 'OBSERVER_UNAVAILABLE', observation: null});
  expect(observe).toHaveBeenCalledTimes(available ? 1 : 0);
  expect(await phase.run({...cut, cutId: 'next-account-cut'})).toEqual({status: 'OBSERVER_UNAVAILABLE', observation: null});
  expect(observe).toHaveBeenCalledTimes(available ? 1 : 0);
  expect(JSON.stringify(cut)).toBe(before);
});

it.each([
  ['a missing model', {}],
  ['an undefined model', {modelId: undefined}],
  ['an empty model', {modelId: ''}],
  ['a non-string model', {modelId: 1}],
] as const)('starts no shadow call for %s', async (_label, model) => {
  const {createShadowRelevancePhase} = await import('../packages/core/context-relevance.ts');
  const observe = vi.fn(async () => ({candidateIds: [], estimatedSavingsBytes: 0}));
  const approval = {accountId: null, budgetCalls: 1, ...model} as Parameters<typeof createShadowRelevancePhase>[0]['approval'];
  const phase = createShadowRelevancePhase({approval, observe});
  expect(await phase.run({cutId: 'invalid-model-cut', retainedTailStart: 1, inspectionBudgetBytes: 0, segments: []}))
    .toEqual({status: 'OBSERVER_UNAVAILABLE', observation: null});
  expect(observe).not.toHaveBeenCalled();
});

it('reports only eligible old tool-result savings once, without modifying the projected request', async () => {
  const load = import.meta.glob('../packages/core/context-relevance.ts')['../packages/core/context-relevance.ts'];
  if (!load) throw new Error('M04 report-only relevance observer is not implemented');
  type Result = { id: string; inputSequence: number; bytes: number; kind: 'tool-result' | 'user'; completed: boolean; protected: boolean };
  const { createRelevanceObserver } = await load() as { createRelevanceObserver: () => {
    observe(input: { cutId: string; retainedTailStart: number; inspectionBudgetBytes: number; segments: readonly Result[] }): {
      candidateIds: readonly string[]; estimatedSavingsBytes: number;
    } | null;
  } };
  const observer = createRelevanceObserver();
  const segments: readonly Result[] = Object.freeze([
    Object.freeze({ id: 'old', inputSequence: 1, bytes: 100, kind: 'tool-result' as const, completed: true, protected: false }),
    Object.freeze({ id: 'unresolved', inputSequence: 2, bytes: 200, kind: 'tool-result' as const, completed: true, protected: true }),
    Object.freeze({ id: 'user', inputSequence: 3, bytes: 300, kind: 'user' as const, completed: true, protected: false }),
    Object.freeze({ id: 'tail', inputSequence: 9, bytes: 400, kind: 'tool-result' as const, completed: true, protected: false }),
  ]);
  const serialized = JSON.stringify(segments);
  const input = { cutId: 'cut-1', retainedTailStart: 5, inspectionBudgetBytes: 1000, segments };
  expect(observer.observe(input)).toEqual({ candidateIds: ['old'], estimatedSavingsBytes: 100 });
  expect(observer.observe(input)).toBeNull();
  expect(JSON.stringify(segments)).toBe(serialized);
  expect(observer.observe({ ...input, cutId: 'cut-2', inspectionBudgetBytes: 10 })).toEqual({ candidateIds: [], estimatedSavingsBytes: 0 });
});

it('isolates foreground metadata from attempted shadow observer changes', async () => {
  const { createShadowRelevancePhase } = await import('../packages/core/context-relevance.ts');
  const cut = { cutId: 'mutable', retainedTailStart: 5, inspectionBudgetBytes: 1000, segments: [
    { id: 'old', inputSequence: 1, bytes: 100, kind: 'tool-result', completed: true, protected: false },
  ] };
  const before = JSON.stringify(cut);
  const phase = createShadowRelevancePhase({
    approval: { modelId: 'aux-model', accountId: null, budgetCalls: 1 },
    observe: async observed => {
      Reflect.set(observed, 'retainedTailStart', 99);
      Reflect.set(observed.segments[0]!, 'bytes', 999);
      Reflect.set(observed.segments, '0', { ...observed.segments[0], id: 'replacement' });
      return { candidateIds: [observed.segments[0]!.id], estimatedSavingsBytes: observed.segments[0]!.bytes };
    },
  });
  expect(await phase.run(cut)).toEqual({ status: 'COMPLETED', observation: { candidateIds: ['old'], estimatedSavingsBytes: 100 } });
  expect(JSON.stringify(cut)).toBe(before);
});

it('keeps the admitted shadow cut unchanged when its caller edits the next request', async () => {
  const { createShadowRelevancePhase } = await import('../packages/core/context-relevance.ts');
  let resume!: () => void;
  const ready = new Promise<void>(resolve => { resume = resolve; });
  const cut = { cutId: 'captured', retainedTailStart: 5, inspectionBudgetBytes: 1000, segments: [
    { id: 'old', inputSequence: 1, bytes: 100, kind: 'tool-result', completed: true, protected: false },
  ] };
  const phase = createShadowRelevancePhase({
    approval: { modelId: 'aux-model', accountId: null, budgetCalls: 1 },
    observe: async observed => {
      await ready;
      return { candidateIds: [observed.segments[0]!.id], estimatedSavingsBytes: observed.segments[0]!.bytes };
    },
  });
  const result = phase.run(cut);
  cut.cutId = 'next-cut'; cut.segments[0]!.id = 'next-result'; cut.segments[0]!.bytes = 999;
  resume();
  expect(await result).toEqual({ status: 'COMPLETED', observation: { candidateIds: ['old'], estimatedSavingsBytes: 100 } });
  expect(cut.segments[0]).toMatchObject({ id: 'next-result', bytes: 999 });
});

it.each(['too many segments', 'an overlong source ID'] as const)('refuses a shadow cut with %s before dispatch or budget spend', async problem => {
  const { createShadowRelevancePhase } = await import('../packages/core/context-relevance.ts');
  let calls = 0;
  const segment = { id: 'old', inputSequence: 1, bytes: 100, kind: 'tool-result', completed: true, protected: false };
  const cut = { cutId: 'bounded-cut', retainedTailStart: 5, inspectionBudgetBytes: 1000, segments: [segment] };
  const phase = createShadowRelevancePhase({
    approval: { modelId: 'aux-model', accountId: null, budgetCalls: 1 },
    observe: async () => { calls++; return { candidateIds: ['old'], estimatedSavingsBytes: 100 }; },
  });
  const invalid = { ...cut, segments: problem === 'too many segments'
    ? Array.from({ length: 4097 }, (_, index) => ({ ...segment, id: 'result:' + index }))
    : [{ ...segment, id: 'x'.repeat(513) }] };
  expect(await phase.run(invalid)).toEqual({ status: 'OBSERVER_UNAVAILABLE', observation: null });
  expect(calls).toBe(0);
  expect(await phase.run(cut)).toEqual({ status: 'COMPLETED', observation: { candidateIds: ['old'], estimatedSavingsBytes: 100 } });
  expect(calls).toBe(1);
});

it.each(['completed', 'failed'] as const)('retains an expired shadow call until it has %s', async outcome => {
  const { createShadowRelevancePhase } = await import('../packages/core/context-relevance.ts');
  type Observation = { candidateIds: readonly string[]; estimatedSavingsBytes: number };
  const timers: Array<() => void> = [];
  const completions: Array<{ resolve(value: Observation): void; reject(error: Error): void }> = [];
  const phase = createShadowRelevancePhase({
    approval: { modelId: 'aux-model', accountId: 'aux-account', budgetCalls: 2 },
    observe: () => new Promise<Observation>((resolve, reject) => completions.push({ resolve, reject })),
    schedule: callback => { timers.push(callback); return timers.length; }, unschedule: () => {},
  });
  const cut = { cutId: 'expired', retainedTailStart: 5, inspectionBudgetBytes: 1000, segments: [] };
  const expired = phase.run(cut);
  timers[0]!();
  expect(await expired).toEqual({ status: 'TIMED_OUT', observation: null });
  const nextCut = { ...cut, cutId: 'current' };
  const refused = phase.run(nextCut);
  expect(completions).toHaveLength(1);
  expect(await refused).toEqual({ status: 'OBSERVER_UNAVAILABLE', observation: null });
  if (outcome === 'completed') completions[0]!.resolve({ candidateIds: ['expired-only'], estimatedSavingsBytes: 900 });
  else completions[0]!.reject(new Error('Expired observer failed'));
  await Promise.resolve();
  await Promise.resolve();
  const current = phase.run(nextCut);
  expect(completions).toHaveLength(2);
  timers[0]!();
  completions[1]!.resolve({ candidateIds: ['current-only'], estimatedSavingsBytes: 40 });
  expect(await current).toEqual({ status: 'COMPLETED', observation: { candidateIds: ['current-only'], estimatedSavingsBytes: 40 } });
  expect(await expired).toEqual({ status: 'TIMED_OUT', observation: null });
  expect(await phase.run({ ...cut, cutId: 'after-budget' })).toEqual({ status: 'OBSERVER_UNAVAILABLE', observation: null });
});

it('ignores an old timeout callback after the next shadow cut starts', async () => {
  const { createShadowRelevancePhase } = await import('../packages/core/context-relevance.ts');
  const timers: Array<() => void> = [];
  const completions: Array<(value: { candidateIds: readonly string[]; estimatedSavingsBytes: number }) => void> = [];
  const phase = createShadowRelevancePhase({
    approval: { modelId: 'aux-model', accountId: 'aux-account', budgetCalls: 2 },
    observe: () => new Promise(resolve => completions.push(resolve)),
    schedule: callback => { timers.push(callback); return timers.length; }, unschedule: () => {},
  });
  const cut = { cutId: 'first', retainedTailStart: 5, inspectionBudgetBytes: 1000, segments: [] };
  const first = phase.run(cut);
  completions[0]!({ candidateIds: ['first-only'], estimatedSavingsBytes: 20 });
  expect((await first).status).toBe('COMPLETED');
  const current = phase.run({ ...cut, cutId: 'current' });
  timers[0]!();
  completions[1]!({ candidateIds: ['current-only'], estimatedSavingsBytes: 40 });
  expect(await current).toEqual({ status: 'COMPLETED', observation: { candidateIds: ['current-only'], estimatedSavingsBytes: 40 } });
});
