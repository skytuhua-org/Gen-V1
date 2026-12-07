import { createHash, randomUUID } from 'node:crypto';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import type { AttemptUsageInputV1 } from '../contracts/token-efficiency.ts';

type Stream = AgentSession['agent']['streamFunction'];
type Model = Pick<Parameters<Stream>[0], 'provider' | 'id' | 'api' | 'baseUrl' | 'cost'>;
type Phase = AttemptUsageInputV1['phase'];
type Outcome = AttemptUsageInputV1['outcome'];
type Raw = AttemptUsageInputV1['raw'];

export type PiAttemptUsage = Pick<AttemptUsageInputV1,
  'attemptId' | 'phase' | 'attemptScope' | 'dispatch' | 'outcome' | 'source' | 'format' | 'raw' | 'pricing' | 'measurementRef' | 'measurementCoverage'
> & { providerId: string; modelId: string };

/** Exact pinned-route coverage is complete when every emitted receipt is a
 * physical attempt with exact coverage and each physical identity reaches a
 * terminal outcome. Successful exact invocations intentionally omit synthetic
 * invocation-boundary rows; unresolved rows therefore make coverage incomplete. */
export function completeExactPhysicalCoverage(receipts: readonly PiAttemptUsage[], rejected: number): boolean {
  if (rejected !== 0 || receipts.length === 0 || receipts.some(receipt => receipt.attemptScope !== 'physical_attempt' || receipt.measurementCoverage !== 'exact')) return false;
  const terminal = new Set<string>();
  const identities = new Set<string>();
  for (const receipt of receipts) {
    identities.add(receipt.attemptId);
    if (receipt.outcome !== 'unknown') terminal.add(receipt.attemptId);
  }
  return [...identities].every(attemptId => terminal.has(attemptId));
}

const absentUsage: Readonly<Raw> = { input: null, output: null, cacheRead: null, cacheWrite: null, reasoning: null, reportedCost: null };
const rejectedUsage: Readonly<Raw> = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, reportedCost: null };
const maxResponseIdentities = 512;
const object = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const rawCounter = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;
const sameModel = (left: Model, right: Model): boolean =>
  left.provider === right.provider && left.api === right.api && left.id === right.id && left.baseUrl === right.baseUrl;


const finiteRate = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
function derivedPricing(selected: Model, raw: Raw): AttemptUsageInputV1['pricing'] {
  const cost = object(selected.cost);
  const rates = [cost?.input, cost?.output, cost?.cacheRead, cost?.cacheWrite].map(finiteRate);
  if (rates.some(value => value === null)) return null;
  const [inputRate, outputRate, cacheReadRate, cacheWriteRate] = rates as number[];
  const counters = [raw.input, raw.output, raw.cacheRead, raw.cacheWrite];
  if (counters.some(value => value === null || !Number.isSafeInteger(value) || value < 0)) return null;
  const [input, output, cacheRead, cacheWrite] = counters as number[];
  const uncached = input - cacheRead - cacheWrite;
  if (uncached < 0) return null;
  const amount = (uncached * inputRate + cacheRead * cacheReadRate + cacheWrite * cacheWriteRate + output * outputRate) / 1_000_000;
  if (!Number.isFinite(amount) || amount < 0) return null;
  const version = `pi-openai-cost-${createHash('sha256').update(JSON.stringify({ inputRate, outputRate, cacheReadRate, cacheWriteRate })).digest('hex').slice(0, 16)}`;
  return { amount, currency: 'USD', version };
}

function responseUsage(value: unknown): Raw {
  const usage = object(value);
  const inputDetails = object(usage?.input_tokens_details);
  return {
    input: rawCounter(usage?.input_tokens),
    output: rawCounter(usage?.output_tokens),
    cacheRead: rawCounter(inputDetails?.cached_tokens),
    cacheWrite: rawCounter(inputDetails?.cache_write_tokens),
    reasoning: rawCounter(object(usage?.output_tokens_details)?.reasoning_tokens),
    reportedCost: null,
  };
}

/** Observe the installed Pi stream hook without changing dispatch, retry, or
 * decoding. In pinned pi-ai@1.8.0 the OpenAI Responses transport disables the
 * SDK's hidden retry loop. Pinned retryProviderRequest reports every HTTP error
 * response through onResponse; the measured fetch boundary below observes network-era
 * failures that would otherwise be hidden inside one invocation. */
export function observePiAttemptUsage(stream: Stream, selected: Model, phase: () => Phase, emit: (receipt: PiAttemptUsage) => void): Stream {
  const responseIds = new Set<string>();
  const binding = { providerId: selected.provider, modelId: `${selected.provider}/${selected.id}` };
  // The pinned adapter passes model.baseUrl straight to the OpenAI client.
  const knownRoute = selected.provider === 'openai' && selected.api === 'openai-responses' && selected.baseUrl === 'https://api.openai.com/v1';
  const publish = (receipt: PiAttemptUsage) => {
    try { emit(receipt); } catch { /* Accounting observers cannot veto provider traffic or settlement. */ }
  };

  return async (model, context, options) => {
    const currentPhase = phase();
    const exactCoverage = knownRoute && sameModel(selected, model);
    const coverage: PiAttemptUsage = {
      ...binding, attemptId: randomUUID(), phase: currentPhase, attemptScope: 'unresolved',
      dispatch: 'dispatch_uncertain', outcome: 'unknown', source: 'unavailable', format: 'unknown',
      raw: { ...absentUsage }, pricing: null, measurementRef: exactCoverage ? 'pi-ai@1.8.0:exact-dispatch-coverage' : 'pi-ai@1.8.0:opaque-dispatch-coverage',
      measurementCoverage: exactCoverage ? 'exact' : 'opaque',
    };
    if (!exactCoverage) publish(coverage);
    let physicalObserved = false;
    let preStreamRejection = false;
    let hiddenNetworkFailure = false;
    let uncertainPreStreamFailure = false;
    const active = new Map<string, PiAttemptUsage>();
    const observe = (frame: unknown, actual: Model) => {
      // Never infer a raw format from a provider name or a compatible route.
      if (!knownRoute || !sameModel(selected, model) || !sameModel(selected, actual)) return;
      const event = object(frame);
      const type = event?.type;
      if (type !== 'response.created' && type !== 'response.completed' && type !== 'response.incomplete' && type !== 'response.failed') return;
      const response = object(event?.response);
      const id = response?.id;
      if (typeof id !== 'string' || !/^resp_[A-Za-z0-9_-]{1,195}$/.test(id) || response?.model !== selected.id) return;

      let receipt = active.get(id);
      if (!receipt) {
        if (responseIds.has(id) || responseIds.size >= maxResponseIdentities) return;
        responseIds.add(id);
        receipt = {
          ...binding, attemptId: randomUUID(), phase: currentPhase, attemptScope: 'physical_attempt',
          dispatch: 'dispatched', outcome: 'unknown', source: 'provider_response', format: 'openai-responses',
          raw: { ...absentUsage }, pricing: null, measurementRef: 'pi-ai@1.8.0:openai@7.59.0:responses-provider-stream',
          measurementCoverage: exactCoverage ? 'exact' : 'opaque',
        };
        physicalObserved = true;
        if (type === 'response.created') {
          active.set(id, receipt);
          publish(receipt);
          return;
        }
      }
      if (type === 'response.created') return;
      active.delete(id);
      const raw = responseUsage(response?.usage);
      publish({ ...receipt, outcome: type === 'response.completed' ? 'completed' : 'failed', raw, pricing: derivedPricing(selected, raw) });
    };
    const settle = (outcome: Outcome) => {
      if (outcome === 'unknown') return;
      if (exactCoverage && (hiddenNetworkFailure || uncertainPreStreamFailure)) publish({ ...coverage, outcome });
      else if ((!exactCoverage || !physicalObserved) && !preStreamRejection) publish({ ...coverage, outcome });
      if (outcome === 'completed') return;
      for (const receipt of active.values()) publish({ ...receipt, outcome });
      active.clear();
    };
    let result: Awaited<ReturnType<Stream>>;
    try {
      result = await stream(model, context, {
        ...options,
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const transport = options?.fetch ?? globalThis.fetch?.bind(globalThis);
          if (!transport) throw new Error('No fetch implementation is available for measured provider transport');
          try { return await transport(input, init); }
          catch (error) {
            hiddenNetworkFailure = true;
            throw error;
          }
        },
        async onResponse(response, actual) {
          try {
            if (!physicalObserved && knownRoute && sameModel(selected, model) && sameModel(selected, actual)) {
              if (response.status >= 400) {
                // Client rejections and direct-admission 503 responses are returned before a
                // Responses stream opens. Other server/gateway failures can represent post-processing
                // uncertainty, so they must remain unknown rather than fabricated as zero usage.
                if (response.status < 500 || response.status === 503) {
                  preStreamRejection = true;
                  const raw = { ...rejectedUsage };
                  publish({
                    ...coverage, attemptId: randomUUID(), attemptScope: 'physical_attempt', dispatch: 'dispatched', outcome: 'failed',
                    source: 'provider_response', format: 'openai-responses', raw,
                    pricing: derivedPricing(selected, raw), measurementRef: 'pi-ai@1.8.0:openai@7.59.0:responses-pre-stream-rejection',
                  });
                }
                else {
                  preStreamRejection = false;
                  uncertainPreStreamFailure = true;
                }
              }
              else preStreamRejection = false;
            }
          } catch { /* A malformed observation cannot change provider behavior. */ }
          await options?.onResponse?.(response, actual);
        },
        async onProviderStreamEvent(frame, actual) {
          try { observe(frame, actual); } catch { /* A malformed observation cannot change provider behavior. */ }
          await options?.onProviderStreamEvent?.(frame, actual);
        },
      });
    } catch (error) {
      settle(options?.signal?.aborted ? 'cancelled' : 'failed');
      throw error;
    }
    // Observe the same result promise without taking items from the stream.
    void result.result().then(message => {
      const reason = message?.stopReason;
      settle(reason === 'aborted' ? 'cancelled' : reason === 'error' ? 'failed' : reason === 'deferred' || !reason ? 'unknown' : 'completed');
    }, () => settle(options?.signal?.aborted ? 'cancelled' : 'failed'));
    return result;
  };
}
