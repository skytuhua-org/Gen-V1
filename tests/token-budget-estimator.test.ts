import { describe, expect, it } from 'vitest';
import { calculateNextContextBudget } from '../packages/core/context-compiler';
import { MODEL_ONLY_MAX_PROMPT_BYTES } from '../packages/runtime/model-only';
import { evaluateNextContextBudget, type VerifiedContextBudgetProof, type VerifiedContextBudgetRequest } from '../packages/runtime-hermes/context-budget';

const digest = (character: string) => character.repeat(64);

function fixture(): { request: VerifiedContextBudgetRequest; proof: VerifiedContextBudgetProof } {
  const scope = {
    owner: { threadId: 'thread', runId: 'run', epoch: 3 },
    binding: { providerId: 'fixture', modelId: 'fixture/model', accountId: 'fixture-account', configDigest: digest('a') },
    modelRevision: 'fixture-version', generation: 1, instructionDigest: digest('b'),
    toolSchemaDigest: digest('c'), grantDigest: digest('d'),
    tokenizer: { name: 'fixture-estimator', version: 'fixture-1', qualificationDigest: digest('e'), usageFormat: 'openai-responses' as const },
  };
  const previous = { sequence: 1, requestId: 'request-1', attemptId: 'attempt-1', frameDigest: digest('1') };
  const request = { scope, previous, sequence: 2, frameDigest: digest('2') };
  return { request, proof: {
    scope, previous,
    receipt: {
      version: 1, taskKey: 'thread', owner: scope.owner, binding: scope.binding,
      requestId: previous.requestId, attemptId: previous.attemptId, parentAttemptId: null,
      phase: 'foreground', attemptScope: 'physical_attempt', dispatch: 'dispatched', outcome: 'completed',
      source: 'provider_response', format: 'openai-responses',
      raw: { input: 1000, output: 300, cacheRead: 900, cacheWrite: null, reasoning: 200, reportedCost: null },
      reportedCurrency: null, pricing: null, estimate: null, measurementRef: null,
    },
    projection: { sequence: 2, previousFrameDigest: previous.frameDigest, frameDigest: request.frameDigest,
      continuity: 'APPEND', coverage: 'COMPLETE_PROVIDER_INPUT', frameDeltaTokens: 600 },
    contextWindowTokens: 2000, outputReserveTokens: 200, calibrationMarginTokens: 200,
  } };
}

const evaluate = (request: VerifiedContextBudgetRequest | null, proof: VerifiedContextBudgetProof | null, promptBytes = 32) =>
  evaluateNextContextBudget({ request, proof, promptBytes });

const held = { measurement: 'BYTE_ONLY', tokenAdmission: 'UNAVAILABLE', requiredTokens: null, shouldConsiderCompaction: null };

describe('verified next-request budget arithmetic', () => {
  it('counts inclusive input exactly once at the hard window and blocks the next token', () => {
    const { request, proof } = fixture();
    expect(evaluate(request, proof)).toMatchObject({ measurement: 'VERIFIED', byteAdmission: 'WITHIN_LIMIT',
      tokenAdmission: 'WITHIN_LIMIT', requiredTokens: 2000, shouldConsiderCompaction: false });
    expect(evaluate(request, { ...proof, calibrationMarginTokens: 201 })).toMatchObject({
      tokenAdmission: 'BLOCKED', requiredTokens: 2001, shouldConsiderCompaction: true });
  });

  it('adds exclusive cache components once and leaves missing components unknown', () => {
    const { request, proof } = fixture();
    const raw = { ...proof.receipt.raw, input: 300, cacheRead: 700, cacheWrite: 100 };
    const receipt = { ...proof.receipt, format: 'anthropic-messages' as const, raw };
    const scope = { ...request.scope, tokenizer: { ...request.scope.tokenizer, usageFormat: 'anthropic-messages' as const } };
    expect(evaluate(request, { ...proof, receipt })).toMatchObject(held);
    expect(evaluate({ ...request, scope }, { ...proof, scope, receipt })).toMatchObject({ requiredTokens: 2100, tokenAdmission: 'BLOCKED' });
    expect(evaluate({ ...request, scope }, { ...proof, scope, receipt: { ...receipt, raw: { ...raw, cacheWrite: null } } })).toMatchObject(held);
    expect(evaluate(request, { ...proof, receipt: { ...proof.receipt, raw: { ...proof.receipt.raw, cacheRead: null } } }))
      .toMatchObject({ requiredTokens: 2000, tokenAdmission: 'WITHIN_LIMIT' });
  });

  it.each([40, 60, 80] as const)('uses the explicit %i percent trial for advice independently of token admission', trialPercent => {
    const { request, proof } = fixture();
    const atThreshold = { ...proof, contextWindowTokens: 10_003, calibrationMarginTokens: trialPercent * 100 - 1800 + Math.floor(trialPercent * 3 / 100) };
    expect(evaluate({ ...request, trialPercent }, atThreshold)).toMatchObject({ tokenAdmission: 'WITHIN_LIMIT', shouldConsiderCompaction: false });
    expect(evaluate({ ...request, trialPercent }, { ...atThreshold, calibrationMarginTokens: atThreshold.calibrationMarginTokens + 1 }))
      .toMatchObject({ tokenAdmission: 'WITHIN_LIMIT', shouldConsiderCompaction: true });
  });

  it('keeps UTF-8 wire measurement independent of the complete framed Unicode and code delta', () => {
    const { request, proof } = fixture();
    const promptBytes = Buffer.byteLength('const 変数 = "👩‍💻";\n{"file":"資料.md"}', 'utf8');
    expect(evaluate(request, { ...proof, projection: { ...proof.projection, frameDeltaTokens: 18 } }, promptBytes))
      .toMatchObject({ byteAdmission: 'WITHIN_LIMIT', requiredTokens: 1418 });
    expect(evaluate(request, proof, MODEL_ONLY_MAX_PROMPT_BYTES)).toMatchObject({ byteAdmission: 'WITHIN_LIMIT', tokenAdmission: 'WITHIN_LIMIT' });
    expect(evaluate(request, proof, MODEL_ONLY_MAX_PROMPT_BYTES + 1)).toMatchObject({ byteAdmission: 'BLOCKED', tokenAdmission: 'WITHIN_LIMIT' });
    expect(evaluate(request, null, MODEL_ONLY_MAX_PROMPT_BYTES + 1)).toMatchObject({ ...held, byteAdmission: 'BLOCKED' });
  });

  it('requires evidence of full provider framing, bounded output and calibrated error', () => {
    const { request, proof } = fixture();
    for (const unverified of [null, { ...proof, outputReserveTokens: null }, { ...proof, outputReserveTokens: 0 },
      { ...proof, calibrationMarginTokens: null }, { ...proof, contextWindowTokens: null },
      { ...proof, projection: { ...proof.projection, coverage: 'OPAQUE' as const, frameDeltaTokens: 0 } },
      { ...proof, projection: { ...proof.projection, frameDeltaTokens: null } }]) {
      expect(evaluate(request, unverified)).toMatchObject(held);
    }
    const { projection: _missingProjection, ...incomplete } = proof;
    expect(evaluate(request, incomplete as VerifiedContextBudgetProof)).toMatchObject(held);
  });

  it('accepts an unchanged, fully attested frame with explicit zero delta and calibration margin', () => {
    const { request, proof } = fixture();
    const frameDigest = request.previous.frameDigest;
    const projection = { ...proof.projection, frameDigest, continuity: 'UNCHANGED' as const, frameDeltaTokens: 0 };
    expect(evaluate({ ...request, frameDigest }, { ...proof, projection, calibrationMarginTokens: 0 }))
      .toMatchObject({ requiredTokens: 1200, tokenAdmission: 'WITHIN_LIMIT' });
    expect(evaluate({ ...request, frameDigest }, { ...proof, projection: { ...projection, frameDeltaTokens: 1 } })).toMatchObject(held);
  });

  it('holds on changed owner, account, model, config, grant, instruction, schema, tokenizer or source generation', () => {
    const { request, proof } = fixture();
    const { scope } = request;
    const scopeChanges = [
      { owner: { ...scope.owner, epoch: 4 } },
      { binding: { ...scope.binding, accountId: 'other' } },
      { binding: { ...scope.binding, modelId: 'other/model' } },
      { binding: { ...scope.binding, configDigest: digest('f') } },
      { modelRevision: 'other-revision' }, { grantDigest: digest('f') },
      { instructionDigest: digest('f') }, { toolSchemaDigest: digest('f') }, { generation: 2 },
      { tokenizer: { ...scope.tokenizer, version: 'different' } },
    ];
    for (const patch of scopeChanges) expect(evaluate({ ...request, scope: { ...scope, ...patch } }, proof)).toMatchObject(held);
    const scopeWithoutVersion = { ...scope, tokenizer: { ...scope.tokenizer, version: '' } };
    expect(evaluate({ ...request, scope: scopeWithoutVersion }, { ...proof, scope: scopeWithoutVersion })).toMatchObject(held);
  });

  it('holds on unlinked, reset or mismatched framed revisions and physical receipts', () => {
    const { request, proof } = fixture();
    for (const patch of [{ continuity: 'RESET' as const }, { previousFrameDigest: digest('3') }, { frameDigest: digest('3') }, { sequence: 3 }]) {
      expect(evaluate(request, { ...proof, projection: { ...proof.projection, ...patch } })).toMatchObject(held);
    }
    for (const patch of [{ attemptId: 'other' }, { requestId: 'other' }, { phase: 'background' as const }, { format: 'unknown' as const },
      { attemptScope: 'unresolved' as const }, { dispatch: 'dispatch_uncertain' as const }, { outcome: 'cancelled' as const },
      { source: 'sdk_session_aggregate' as const }, { source: 'tokenizer_estimate' as const }]) {
      expect(evaluate(request, { ...proof, receipt: { ...proof.receipt, ...patch } })).toMatchObject(held);
    }
    expect(evaluate(request, { ...proof, previous: { ...proof.previous, sequence: 0 } })).toMatchObject(held);
  });

  it('rejects invalid and overflowing counts without using provider or cache estimates', () => {
    const { request, proof } = fixture();
    for (const invalid of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER]) {
      expect(evaluate(request, { ...proof, projection: { ...proof.projection, frameDeltaTokens: invalid } })).toMatchObject(held);
    }
    const impossibleCache = { ...proof.receipt.raw, cacheRead: 1001 };
    expect(evaluate(request, { ...proof, receipt: { ...proof.receipt, raw: impossibleCache } })).toMatchObject(held);
  });

  it('produces no token budget or compaction advice once there is no next request', () => {
    const { proof } = fixture();
    expect(evaluate(null, { ...proof, contextWindowTokens: 10 })).toMatchObject({ measurement: 'BYTE_ONLY',
      tokenAdmission: 'NOT_NEEDED', requiredTokens: null, shouldConsiderCompaction: false });
  });

  it('preserves existing compiler callers and treats a supplied unknown margin as unknown', () => {
    const input = { observedInputTokens: 1000, cacheReadSubsetTokens: 900, newUnreportedToolTokens: 600,
      reservedOutputTokens: 200, contextWindowTokens: 1800, turnNeedsAnotherRequest: true };
    expect(calculateNextContextBudget(input)).toEqual({ requiredTokens: 1800, shouldConsiderCompaction: false });
    expect(calculateNextContextBudget({ ...input, calibratedMarginTokens: 1 })).toEqual({ requiredTokens: 1801, shouldConsiderCompaction: true });
    expect(calculateNextContextBudget({ ...input, calibratedMarginTokens: null })).toEqual({ requiredTokens: null, shouldConsiderCompaction: null });
  });
});
