import {describe, expect, it} from 'vitest';
import {
  operationExecutionReviewSchema,
  operationExecutionTargetSchema,
  recordedOperationAdvisorySchema,
} from '../packages/contracts/operation-execution-review.ts';

const target = {
  threadId: 'thread-1',
  operationId: 'operation-1',
  operationRevision: 1,
};

const advisory = {
  label: 'Advisory' as const,
  classifier: 'execution-policy-advisory' as const,
  model: 'deterministic-v1' as const,
  version: '1.0.0' as const,
  uncertainty: 'low' as const,
  rationale: 'The launch matches the approved executable allowlist.' as const,
  cannotAuthorize: true as const,
};

const recorded = {
  recordedAt: '2026-12-02T12:00:00.000Z',
  decisionAtPreparation: 'REQUIRE_APPROVAL' as const,
  advisory,
};

const owner = {
  threadId: target.threadId,
  runId: null,
  epoch: 0,
  projectId: null,
  workspaceId: null,
  accountBinding: null,
};

const review = {
  ...target,
  version: 1 as const,
  current: {
    owner,
    operationStatus: 'prepared' as const,
    approved: false,
    threadStatus: 'ready',
    threadMode: 'build' as const,
    archived: false,
    authority: 'NOT_EVALUATED' as const,
  },
  execution: {
    mode: 'TRUSTED_HOST' as const,
    backendId: 'TRUSTED_HOST' as const,
    runner: 'repository-test' as const,
    policy: {
      filesystem: 'unrestricted' as const,
      network: 'unrestricted' as const,
      processes: 'unrestricted' as const,
    },
    isolated: {
      status: 'BLOCKED' as const,
      stage: 'ISOLATED_EXECUTION' as const,
      code: 'UNSUPPORTED_BACKEND' as const,
      reason: 'Isolated execution is not supported by this backend.',
      approvedBackendId: null,
      platformProofRef: null,
    },
  },
  advice: {
    state: 'RECORDED' as const,
    validation: 'NOT_REVALIDATED' as const,
    recorded,
  },
};

describe('operationExecutionTargetSchema', () => {
  it('accepts boundary-valid target identities', () => {
    for (const patch of [
      {},
      {threadId: 'x', operationId: 'y', operationRevision: 1},
      {threadId: 'x'.repeat(200), operationId: 'y'.repeat(200), operationRevision: 999},
    ]) expect(operationExecutionTargetSchema.safeParse({...target, ...patch}).success).toBe(true);
  });

  it('rejects malformed identifiers, revisions and stray keys', () => {
    for (const bad of [
      {...target, threadId: ''},
      {...target, threadId: 'x'.repeat(201)},
      {...target, operationId: ''},
      {...target, operationId: 'x'.repeat(201)},
      {...target, operationRevision: 0},
      {...target, operationRevision: -1},
      {...target, operationRevision: 1.5},
      {...target, operationRevision: '1'},
      {...target, extra: true},
    ]) expect(operationExecutionTargetSchema.safeParse(bad).success).toBe(false);
  });
});

describe('recordedOperationAdvisorySchema', () => {
  it('accepts every documented uncertainty and rationale value', () => {
    for (const uncertainty of ['low', 'medium', 'high'] as const) {
      for (const rationale of [
        'The launch matches the approved executable allowlist.',
        'The executable or argument vector is not an approved exact match.',
        'Arbitrary shell syntax is effectful and cannot be classified as read-only.',
      ] as const) {
        expect(recordedOperationAdvisorySchema.safeParse({
          ...recorded,
          advisory: {...advisory, uncertainty, rationale},
        }).success).toBe(true);
      }
    }
  });

  it('rejects wrong literals, malformed timestamps and stray keys', () => {
    for (const bad of [
      {...recorded, recordedAt: 'not-a-date'},
      {...recorded, decisionAtPreparation: 'APPROVED'},
      {...recorded, advisory: {...advisory, label: 'Decision'}},
      {...recorded, advisory: {...advisory, classifier: 'other'}},
      {...recorded, advisory: {...advisory, model: 'other'}},
      {...recorded, advisory: {...advisory, version: '2.0.0'}},
      {...recorded, advisory: {...advisory, uncertainty: 'certain'}},
      {...recorded, advisory: {...advisory, rationale: 'other'}},
      {...recorded, advisory: {...advisory, cannotAuthorize: false}},
      {...recorded, extra: true},
    ]) expect(recordedOperationAdvisorySchema.safeParse(bad).success).toBe(false);
  });
});

describe('operationExecutionReviewSchema', () => {
  it('accepts recorded, stale and unavailable advice states', () => {
    expect(operationExecutionReviewSchema.safeParse(review).success).toBe(true);
    expect(operationExecutionReviewSchema.safeParse({
      ...review,
      advice: {
        ...review.advice,
        state: 'STALE',
        reason: 'OWNER_CHANGED',
      },
    }).success).toBe(true);
    expect(operationExecutionReviewSchema.safeParse({
      ...review,
      advice: {state: 'UNAVAILABLE', reason: 'NOT_RECORDED'},
    }).success).toBe(true);
  });

  it('accepts every documented current-state, runner and advice-reason variant', () => {
    for (const operationStatus of ['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown'] as const) {
      expect(operationExecutionReviewSchema.safeParse({
        ...review,
        current: {...review.current, operationStatus},
      }).success).toBe(true);
    }
    for (const threadMode of ['plan', 'build'] as const) {
      expect(operationExecutionReviewSchema.safeParse({
        ...review,
        current: {...review.current, threadMode},
      }).success).toBe(true);
    }
    for (const runner of ['repository-test', 'context7-stdio'] as const) {
      expect(operationExecutionReviewSchema.safeParse({
        ...review,
        execution: {...review.execution, runner},
      }).success).toBe(true);
    }
    for (const reason of ['OWNER_CHANGED', 'ACTION_CHANGED', 'STATE_CHANGED', 'TRUST_CHANGED', 'SOURCE_UNAVAILABLE'] as const) {
      expect(operationExecutionReviewSchema.safeParse({
        ...review,
        advice: {...review.advice, state: 'STALE', reason},
      }).success).toBe(true);
    }
    for (const reason of ['NOT_RECORDED', 'INVALID_RECORD', 'COMPUTATION_FAILED'] as const) {
      expect(operationExecutionReviewSchema.safeParse({
        ...review,
        advice: {state: 'UNAVAILABLE', reason},
      }).success).toBe(true);
    }
  });

  it('requires the current owner thread to match the requested thread', () => {
    const mismatched = {
      ...review,
      current: {
        ...review.current,
        owner: {...owner, threadId: 'other-thread'},
      },
    };
    expect(operationExecutionReviewSchema.safeParse(mismatched).success).toBe(false);
  });

  it('rejects malformed current operation state and execution contract literals', () => {
    for (const bad of [
      {...review, version: 2},
      {...review, current: {...review.current, operationStatus: 'unknown-but-unlisted'}},
      {...review, current: {...review.current, approved: 'false'}},
      {...review, current: {...review.current, threadStatus: ''}},
      {...review, current: {...review.current, threadMode: 'review'}},
      {...review, current: {...review.current, authority: 'EVALUATED'}},
      {...review, execution: {...review.execution, mode: 'LOCAL'}},
      {...review, execution: {...review.execution, backendId: 'LOCAL'}},
      {...review, execution: {...review.execution, runner: 'shell'}},
      {...review, execution: {...review.execution, policy: {...review.execution.policy, network: 'denied'}}},
      {...review, execution: {...review.execution, isolated: {...review.execution.isolated, status: 'READY'}}},
      {...review, execution: {...review.execution, isolated: {...review.execution.isolated, approvedBackendId: 'backend'}}},
      {...review, extra: true},
    ]) expect(operationExecutionReviewSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects malformed advice variants and stray advice keys', () => {
    for (const badAdvice of [
      {state: 'RECORDED', validation: 'REVALIDATED', recorded},
      {state: 'RECORDED', validation: 'NOT_REVALIDATED'},
      {...review.advice, state: 'STALE'},
      {...review.advice, state: 'STALE', reason: 'UNKNOWN'},
      {state: 'UNAVAILABLE', reason: 'OWNER_CHANGED'},
      {state: 'UNAVAILABLE', reason: 'NOT_RECORDED', extra: true},
    ]) expect(operationExecutionReviewSchema.safeParse({...review, advice: badAdvice}).success).toBe(false);
  });
});
