import { expect, it, vi } from 'vitest';
import { completeExactPhysicalCoverage, observePiAttemptUsage, type PiAttemptUsage } from '../packages/runtime-pi/pi-usage-evidence.ts';

const selected = {
  provider: 'openai',
  id: 'gpt-terra-test',
  api: 'openai-responses',
  baseUrl: 'https://api.openai.com/v1',
  cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 },
};

type Frame = Record<string, unknown>;

async function measure(options: { events?: Frame[]; maxRetries?: number; stopReason?: string }): Promise<PiAttemptUsage[]> {
  const emitted: PiAttemptUsage[] = [];
  const stream = vi.fn((model: typeof selected, _context: unknown, streamOptions: Record<string, unknown> | undefined) => {
    for (const event of options.events ?? []) {
      void (streamOptions as { onProviderStreamEvent?: (frame: unknown, actual: typeof selected) => void })?.onProviderStreamEvent?.(event, model);
    }
    return { result: async () => ({ stopReason: options.stopReason ?? 'stop' }) };
  });
  const wrapped = observePiAttemptUsage(stream as never, selected as never, () => 'foreground', receipt => emitted.push(receipt));
  const response = await wrapped(selected as never, { messages: [] } as never, {
    ...(options.maxRetries === undefined ? {} : { maxRetries: options.maxRetries }),
  } as never);
  await response.result();
  await new Promise(resolve => setImmediate(resolve));
  return emitted;
}

const created: Frame = { type: 'response.created', response: { id: 'resp_exact', model: selected.id } };
const completed: Frame = {
  type: 'response.completed',
  response: {
    id: 'resp_exact', model: selected.id,
    usage: {
      input_tokens: 10,
      output_tokens: 2,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  },
};

it('attests exact dispatch coverage when the pinned stream cannot hide retries', async () => {
  const emitted = await measure({ events: [created, completed] });
  expect(emitted).toHaveLength(2);
  expect(emitted.every(receipt => receipt.attemptScope === 'physical_attempt')).toBe(true);
  expect(emitted.every(receipt => receipt.measurementCoverage === 'exact')).toBe(true);
  expect(emitted.at(-1)).toMatchObject({ outcome: 'completed', raw: { input: 10, output: 2 } });
});

it('keeps positive per-call retry coverage opaque even when a response is observed', async () => {
  const emitted = await measure({ events: [created, completed], maxRetries: 1 });
  expect(emitted[0]).toMatchObject({ attemptScope: 'unresolved', measurementCoverage: 'opaque', dispatch: 'dispatch_uncertain' });
  expect(emitted.some(receipt => receipt.attemptScope === 'physical_attempt')).toBe(true);
});

it('keeps an exact invocation without an observed provider response unresolved', async () => {
  const emitted = await measure({ stopReason: 'error' });
  expect(emitted).toHaveLength(1);
  expect(emitted[0]).toMatchObject({
    attemptScope: 'unresolved', measurementCoverage: 'exact', dispatch: 'dispatch_uncertain', outcome: 'failed',
    raw: { input: null, output: null },
  });
});

it('treats cache writes as a subset of input when deriving cost', async () => {
  const cachedCompletion: Frame = {
    type: 'response.completed',
    response: {
      id: 'resp_exact', model: selected.id,
      usage: {
        input_tokens: 100,
        output_tokens: 10,
        input_tokens_details: { cached_tokens: 20, cache_write_tokens: 10 },
        output_tokens_details: { reasoning_tokens: 0 },
      },
    },
  };
  const emitted = await measure({ events: [created, cachedCompletion] });
  expect(emitted.at(-1)?.pricing).toMatchObject({ amount: 0.000102, currency: 'USD' });
});

it('treats exact successful physical streams as complete without synthetic invocation rows', async () => {
  const emitted = await measure({ events: [created, completed] });
  expect(emitted.every(receipt => receipt.attemptScope === 'physical_attempt')).toBe(true);
  expect(completeExactPhysicalCoverage(emitted, 0)).toBe(true);
  expect(completeExactPhysicalCoverage(emitted, 1)).toBe(false);
  expect(completeExactPhysicalCoverage([...emitted, { ...emitted[0]!, attemptId: 'unresolved', attemptScope: 'unresolved' }], 0)).toBe(false);
});
