import { isDeepStrictEqual } from 'node:util';
import type { RuntimeUsage } from '../contracts/index.ts';
import { inferenceBudgetSchema, type ContextInferenceBudgetV1 } from '../contracts/request-context.ts';
import type { AttemptUsageInputV1 } from '../contracts/token-efficiency.ts';
import { calculateNextContextBudget } from '../core/context-compiler.ts';
import { MODEL_ONLY_MAX_PROMPT_BYTES } from '../runtime/model-only.ts';
import { normalizeAttemptUsage } from '../runtime/token-usage-normalization.ts';
import type { ModelRequest } from './broker.ts';

export interface InferenceBudgetAnchor {
  scope: string | null; requestId: string; sequence: number;
  source: { generation: number; digest: string; bytes: number } | null;
  usage: Omit<NonNullable<ContextInferenceBudgetV1['previousRequest']>, 'requestId' | 'sequence'>;
}
const count = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const promptByteAdmission = (bytes: number) => count(bytes) !== null && bytes <= MODEL_ONLY_MAX_PROMPT_BYTES ? 'WITHIN_LIMIT' as const : 'BLOCKED' as const;
const sha256 = /^[a-f0-9]{64}$/;

interface VerifiedContextBudgetScope {
  readonly owner: AttemptUsageInputV1['owner'];
  readonly binding: AttemptUsageInputV1['binding'];
  readonly modelRevision: string;
  readonly generation: number;
  readonly instructionDigest: string;
  readonly toolSchemaDigest: string;
  readonly grantDigest: string;
  readonly tokenizer: {
    readonly name: string;
    readonly version: string;
    readonly qualificationDigest: string;
    readonly usageFormat: AttemptUsageInputV1['format'];
  };
}

interface FramedAttempt {
  readonly sequence: number;
  readonly requestId: string;
  readonly attemptId: string;
  readonly frameDigest: string;
}

export interface VerifiedContextBudgetRequest {
  readonly scope: VerifiedContextBudgetScope;
  readonly previous: FramedAttempt;
  readonly sequence: number;
  readonly frameDigest: string;
  readonly trialPercent?: 40 | 60 | 80;
}

/** Private host evidence. Qualification binds the exact model renderer,
 * documented input convention, estimator version and calibration. Complete
 * coverage includes provider framing, history, instructions, tools and
 * attachments. The delta bounds all input changes, including token boundaries.
 * An ACP byte or receipt projection cannot create this evidence. */
export interface VerifiedContextBudgetProof {
  readonly scope: VerifiedContextBudgetScope;
  readonly previous: FramedAttempt;
  readonly receipt: AttemptUsageInputV1;
  readonly projection: {
    readonly sequence: number;
    readonly previousFrameDigest: string;
    readonly frameDigest: string;
    readonly continuity: 'APPEND' | 'UNCHANGED' | 'RESET';
    readonly coverage: 'COMPLETE_PROVIDER_INPUT' | 'OPAQUE';
    readonly frameDeltaTokens: number | null;
  };
  readonly contextWindowTokens: number | null;
  readonly outputReserveTokens: number | null;
  readonly calibrationMarginTokens: number | null;
}

function matchesFramedBudget(request: VerifiedContextBudgetRequest, proof: VerifiedContextBudgetProof): boolean {
  const { scope, previous, sequence, frameDigest, trialPercent } = request;
  const { projection, receipt } = proof;
  const { tokenizer } = scope;
  const unchanged = frameDigest === previous.frameDigest;
  return isDeepStrictEqual(scope, proof.scope) && isDeepStrictEqual(previous, proof.previous)
    && Boolean(scope.modelRevision && tokenizer.name && tokenizer.version)
    && Number.isSafeInteger(scope.generation) && scope.generation > 0
    && [scope.instructionDigest, scope.toolSchemaDigest, scope.grantDigest, tokenizer.qualificationDigest, previous.frameDigest, frameDigest].every(value => sha256.test(value))
    && Number.isSafeInteger(previous.sequence) && previous.sequence > 0
    && Number.isSafeInteger(sequence) && sequence === previous.sequence + 1 && sequence === projection.sequence
    && projection.frameDigest === frameDigest && projection.previousFrameDigest === previous.frameDigest
    && projection.coverage === 'COMPLETE_PROVIDER_INPUT' && (unchanged
      ? projection.continuity === 'UNCHANGED' && projection.frameDeltaTokens === 0
      : projection.continuity === 'APPEND')
    && (trialPercent === undefined || trialPercent === 40 || trialPercent === 60 || trialPercent === 80)
    && receipt.requestId === previous.requestId && receipt.attemptId === previous.attemptId && receipt.taskKey === scope.owner.threadId
    && isDeepStrictEqual(receipt.owner, scope.owner) && isDeepStrictEqual(receipt.binding, scope.binding)
    && receipt.phase === 'foreground' && receipt.outcome === 'completed' && receipt.format === tokenizer.usageFormat;
}

/** Candidate arithmetic only. No production adapter currently admits complete
 * provider framing and a verified output reserve. This performs no requests or compaction. */
export function evaluateNextContextBudget(input: { readonly request: VerifiedContextBudgetRequest | null;
  readonly proof: VerifiedContextBudgetProof | null; readonly promptBytes: number }) {
  const { request, proof } = input;
  const byteAdmission = promptByteAdmission(input.promptBytes);
  const held = { measurement: 'BYTE_ONLY' as const, byteAdmission, tokenAdmission: 'UNAVAILABLE' as const,
    requiredTokens: null, shouldConsiderCompaction: null };
  if (request === null) return { ...held, tokenAdmission: 'NOT_NEEDED' as const, shouldConsiderCompaction: false };
  if (!proof) return held;

  try {
    if (!matchesFramedBudget(request, proof)) return held;
    const window = count(proof.contextWindowTokens);
    const reserve = count(proof.outputReserveTokens);
    const margin = count(proof.calibrationMarginTokens);
    const delta = count(proof.projection.frameDeltaTokens);
    if (!window || !reserve || margin === null || delta === null) return held;
    const { logicalInput, cacheReadInput, cacheWriteInput } = normalizeAttemptUsage(proof.receipt).normalized;
    if (logicalInput === null || (proof.receipt.raw.cacheRead !== null && cacheReadInput === null)
      || (proof.receipt.raw.cacheWrite !== null && cacheWriteInput === null)) return held;
    const { requiredTokens } = calculateNextContextBudget({ observedInputTokens: logicalInput, cacheReadSubsetTokens: cacheReadInput,
      newUnreportedToolTokens: delta, reservedOutputTokens: reserve, calibratedMarginTokens: margin,
      contextWindowTokens: window, turnNeedsAnotherRequest: true });
    if (requiredTokens === null) return held;
    const trial = request.trialPercent === undefined ? window : Number(BigInt(window) * BigInt(request.trialPercent) / 100n);
    return { measurement: 'VERIFIED' as const, byteAdmission, tokenAdmission: requiredTokens > window ? 'BLOCKED' as const : 'WITHIN_LIMIT' as const,
      requiredTokens, shouldConsiderCompaction: requiredTokens > trial };
  } catch {
    // Malformed proof, invalid provider counts and overflow leave admission unavailable.
    return held;
  }
}

/** Bounded measured metadata only. No tokenizer, output reserve or provider
 * input convention is inferred from source bytes or an SDK context estimate. */
export function createInferenceBudgetLedger(scope: string | null, initial?: InferenceBudgetAnchor) {
  let previous = scope && initial?.scope === scope ? structuredClone(initial) : undefined;
  return {
    preview(request: ModelRequest, promptBytes: number): ContextInferenceBudgetV1 {
      const native = request.nativeContext, source = native?.projection;
      const linked = Boolean(scope && previous?.source && source && source.change !== 'RESET' && source.generation === previous.source.generation &&
        native!.previousDigest === previous.source.digest && source.sourceBytes >= previous.source.bytes && source.newToolResultBytes !== null && source.newToolResults !== null);
      const newToolResultBytes = linked ? source!.newToolResultBytes : null, newUnreportedToolTokens = newToolResultBytes === 0 ? 0 : null;
      const calculation = calculateNextContextBudget({ observedInputTokens: null, cacheReadSubsetTokens: null, newUnreportedToolTokens, reservedOutputTokens: null,
        contextWindowTokens: previous?.usage.contextWindowTokens ?? null, turnNeedsAnotherRequest: true });
      const unknown: ContextInferenceBudgetV1['unknown'] = ['NORMALIZED_INPUT', 'OUTPUT_RESERVE'];
      if (!linked || source!.sourceBytes !== previous!.source!.bytes) unknown.push('TOKENIZER');
      if (previous?.usage.contextWindowTokens == null) unknown.push('CONTEXT_WINDOW');
      if (!linked) unknown.push('SOURCE_CONTINUITY');
      return inferenceBudgetSchema.parse({ version: 1, sequence: request.sequence, promptBytes, maxPromptBytes: MODEL_ONLY_MAX_PROMPT_BYTES, measurement: 'BYTE_ONLY',
        byteAdmission: promptByteAdmission(promptBytes), tokenAdmission: 'UNAVAILABLE', sourceContinuity: linked ? 'VERIFIED' : 'UNAVAILABLE',
        newSourceBytes: linked ? source!.sourceBytes - previous!.source!.bytes : null, newToolResultBytes, newToolResults: linked ? source!.newToolResults : null,
        previousRequest: previous ? { requestId: previous.requestId, sequence: previous.sequence, ...previous.usage } : null,
        normalizedInputTokens: null, newUnreportedToolTokens, reservedOutputTokens: null, requiredTokens: calculation.requiredTokens,
        shouldConsiderCompaction: calculation.shouldConsiderCompaction, unknown });
    },
    record(request: ModelRequest, requestId: string, usage: RuntimeUsage | null, outcome: 'completed' | 'failed' | 'cancelled'): void {
      if (request.phase !== 'foreground') return;
      if (outcome !== 'completed') { previous = undefined; return; }
      const source = request.nativeContext?.projection;
      const measured = { inputTokens: count(usage?.inputTokens), outputTokens: count(usage?.outputTokens), cacheReadTokens: count(usage?.cacheReadTokens), cacheWriteTokens: count(usage?.cacheWriteTokens) };
      previous = { scope, requestId, sequence: request.sequence, source: source ? { generation: source.generation, digest: source.revisionDigest, bytes: source.sourceBytes } : null,
        usage: { ...measured, reportedContextTokens: count(usage?.contextTokens), contextWindowTokens: count(usage?.contextWindow), contextMeasurement: 'UNSPECIFIED',
          usageConvention: Object.values(measured).some(value => value !== null) ? 'provider-reported' : 'unreported' } };
    },
    anchor(): InferenceBudgetAnchor | undefined { return previous ? structuredClone(previous) : undefined; },
  };
}
