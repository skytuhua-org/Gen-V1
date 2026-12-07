import { z } from 'zod';

const id = z.string().min(1).max(200);
const tokens = z.number().int().nonnegative().nullable();
const amount = z.number().nonnegative();
const currency = z.string().regex(/^[A-Z]{3}$/);

const rawAttemptUsageSchema = z.strictObject({
  input: z.number().nullable(),
  output: z.number().nullable(),
  cacheRead: z.number().nullable(),
  cacheWrite: z.number().nullable(),
  reasoning: z.number().nullable(),
  reportedCost: z.number().nullable(),
});

const normalizedAttemptUsageSchema = z.strictObject({
  logicalInput: tokens,
  uncachedInput: tokens,
  cacheReadInput: tokens,
  cacheWriteInput: tokens,
  totalOutput: tokens,
  reasoningSubset: tokens,
});

/** These identifiers describe exact raw receipt shapes, independent of model names. */
const attemptUsageFormatSchema = z.enum(['openai-responses', 'openai-chat-completions', 'anthropic-messages', 'unknown']);
export type AttemptUsageFormat = z.infer<typeof attemptUsageFormatSchema>;

/** Private sidecar input for a host-owned attempt linked to an M11 request.
 * Raw finite values survive validation so invalid counters are auditable.
 * Adapters carry nonnumeric and nonfinite counters as null. */
export const attemptUsageInputV1Schema = z.strictObject({
  version: z.literal(1),
  taskKey: id,
  requestId: id,
  // Globally minted by the host. A provider's local ID alone is not sufficient.
  attemptId: id,
  parentAttemptId: id.nullable(),
  owner: z.strictObject({ threadId: id, runId: id, epoch: z.number().int().nonnegative() }),
  binding: z.strictObject({
    providerId: id,
    modelId: z.string().min(1).max(300),
    accountId: id.nullable(),
    configDigest: z.string().regex(/^[a-f0-9]{16,64}$/),
  }),
  phase: z.enum(['foreground', 'tool_discovery', 'compaction', 'memory', 'learning', 'background', 'child', 'prediction', 'retry', 'unknown']),
  // Only the host's proved physical identity can count as an attempt.
  attemptScope: z.enum(['physical_attempt', 'unresolved']),
  dispatch: z.enum(['not_dispatched', 'dispatched', 'dispatch_uncertain']),
  outcome: z.enum(['completed', 'failed', 'cancelled', 'timeout', 'unknown']),
  source: z.enum(['provider_response', 'sdk_per_request', 'sdk_session_aggregate', 'tokenizer_estimate', 'unavailable']),
  format: attemptUsageFormatSchema,
  raw: rawAttemptUsageSchema,
  // Supply currency only for actual reported charges with established units.
  reportedCurrency: currency.nullable(),
  // Producer attests the versioned estimate against this receipt's quantities.
  pricing: z.strictObject({ amount, currency, version: id }).nullable(),
  estimate: z.strictObject({ tokenizer: id, version: id, input: tokens, output: tokens }).nullable(),
  measurementRef: z.string().min(1).max(500).nullable(),
  /** Exact means the producer attests that every physical provider attempt in this invocation is represented; absent/opaque remains conservative. */
  measurementCoverage: z.enum(['opaque', 'exact']).optional(),
});
export type AttemptUsageInputV1 = z.infer<typeof attemptUsageInputV1Schema>;

/** Never publish this private schema directly. It includes the account binding. */
export const attemptUsageEvidenceV1Schema = attemptUsageInputV1Schema.extend({
  convention: z.enum(['inclusive_cache_subset', 'exclusive_cache_components', 'documented_other', 'unknown']),
  normalized: normalizedAttemptUsageSchema,
  cost: z.strictObject({
    reported: amount.nullable(),
    reportedCurrency: currency.nullable(),
    derived: amount.nullable(),
    derivedCurrency: currency.nullable(),
    pricingVersion: id.nullable(),
  }),
  usageComplete: z.boolean(),
});
export type AttemptUsageEvidenceV1 = z.infer<typeof attemptUsageEvidenceV1Schema>;
