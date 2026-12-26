import {usageCost, usageCount} from './usage-presentation';
import type {ModelRequestObservationV1} from '../../../packages/contracts/model-request';

const elapsed = (value: number | null) => value === null ? 'Not reported' : `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)} ms`;
const stageValue = (stage: typeof REQUEST_STAGES[number][0], value: number | null) =>
  stage === 'queued' ? (value === null ? 'Not reported' : new Date(value).toLocaleTimeString()) : elapsed(value);
const REQUEST_STAGES = [
  ['queued', 'Queued'],
  ['acquired', 'Capacity'],
  ['runtimeReady', 'Runtime'],
  ['requestSent', 'Sent'],
  ['firstProviderDelta', 'First bytes'],
  ['firstPublicDelta', 'First output'],
  ['settled', 'Settled'],
  ['teardownConfirmed', 'Cleanup'],
] as const;
const REQUEST_METRICS = [
  ['inputTokens', 'Input'],
  ['outputTokens', 'Output'],
  ['cacheReadTokens', 'Cache read'],
  ['cacheWriteTokens', 'Cache write'],
] as const;

/** Shared measured request fields consumed by ContextInspector until C trims it. */
export function ModelRequestDetails({request}: {request: ModelRequestObservationV1}) {
  return <section className="usage-request" aria-label={'Model request ' + request.owner.sequence}>
    <header>
      <strong>{request.binding.modelId}</strong>
      <span className="usage-request-meta">{request.binding.providerId}</span>
      <span className={`usage-request-outcome usage-request-outcome-${request.outcome}`}>{request.outcome}</span>
      <span className="usage-request-meta">{request.owner.phase}</span>
    </header>
    <ol className="usage-request-stages">
      {REQUEST_STAGES.map(([stage, label]) => <li key={stage} data-missing={request.timings[stage] === null ? true : undefined}>
        <span className="usage-request-chip-label">{label}</span>
        <span className="usage-request-chip-value">{request.timings[stage] === null ? '—' : stageValue(stage, request.timings[stage])}</span>
      </li>)}
    </ol>
    <ul className="usage-request-metrics">
      {REQUEST_METRICS.map(([field, label]) => <li key={field}>
        <span className="usage-request-chip-label">{label}</span>
        <span className="usage-request-chip-value">{request.usage[field] === null ? '—' : usageCount(request.usage[field])}</span>
      </li>)}
      <li>
        <span className="usage-request-chip-label">Cost</span>
        <span className="usage-request-chip-value">{request.usage.cost === null ? '—' : usageCost({ amount: request.usage.cost })}</span>
      </li>
    </ul>
    {request.error && <p className="usage-dialog-error">{request.error}</p>}
  </section>;
}
