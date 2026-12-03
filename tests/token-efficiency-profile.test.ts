import { describe, expect, it } from 'vitest';
import { proposeTaskProfile, type TaskProfileInput } from '../packages/core/token-efficiency-profile.ts';

const owner = { threadId: 'task', runId: 'run', epoch: 3, mode: 'build' as const, kind: 'main' as const, workspaceId: 'workspace', projectId: 'project',
  modelId: 'provider/model', accountId: 'account', thinkingLevel: 'high', grantDigest: 'current-grants',
  catalogDigest: 'current-catalog', configDigest: 'current-config' };
const required = Object.freeze(['task_finish', 'source_access', 'ui.inspect', 'accessibility', 'plan_update',
  'approval', 'verification', 'recovery', 'operation_receipt']);
const budget = { remainingCalls: 4, remainingTokens: 100, remainingMs: 1_000 };
const admitted = [
  { id: 'repo-guidance', kind: 'retrieval', phases: ['investigate', 'execute'] },
  { id: 'recall-guidance', kind: 'recall', phases: ['investigate'] },
  { id: 'interface-examples', kind: 'presentation', phases: ['execute', 'verify'] },
  { id: 'plan-guidance', kind: 'planning', phases: ['plan'] },
  { id: 'verification-guidance', kind: 'verification', phases: ['verify'] },
  { id: 'review-option', kind: 'review', phases: ['verify'] },
  { id: 'child-option', kind: 'child', phases: ['execute', 'plan'] },
] as const;

function input(overrides: Partial<TaskProfileInput> & { mode?: 'plan' | 'build' } = {}): TaskProfileInput {
  const { mode = owner.mode, ...changes } = overrides;
  const binding = { ...owner, mode };
  return {
    optIn: true, captured: binding, current: binding, lifecycle: 'new', phase: 'answer',
    intent: 'plain_answer', override: null, required, admitted, budget, child: null,
    optionalReviewApproved: false, pendingApproval: false, deniedRequired: false, cancelled: false,
    ...changes,
  };
}

describe('pure task profile advice', () => {
  it('leaves the existing default alone without an explicit policy opt-in', () => {
    expect(proposeTaskProfile(input({ optIn: false }))).toEqual({
      status: 'UNCHANGED', reason: 'DISABLED', apply: 'HOLD_PROFILE_APPLY', required, optional: [],
    });
  });

  it('proposes everyday for an explicit plain answer while retaining all mandatory work', () => {
    const source = input();
    const before = structuredClone(source);
    const result = proposeTaskProfile(source);
    expect(result).toEqual({
      status: 'PROPOSED', profile: 'everyday', reason: 'TASK_CONTEXT', apply: 'HOLD_PROFILE_APPLY', required, optional: [],
    });
    expect(result.required).not.toBe(source.required);
    expect(source).toEqual(before);
    expect(result).not.toHaveProperty('modelId');
    expect(result).not.toHaveProperty('accountId');
    expect(result).not.toHaveProperty('thinkingLevel');
  });

  it('leaves ambiguous or missing task intent unchanged without a confirmed override', () => {
    for (const intent of ['ambiguous', null] as const) {
      expect(proposeTaskProfile(input({ intent }))).toMatchObject({ status: 'UNCHANGED', reason: 'AMBIGUOUS_TASK',
        required, optional: [] });
    }
  });

  it('adds only currently admitted relevant modules for grounded work at its current phase', () => {
    expect(proposeTaskProfile(input({ intent: 'grounded_work', phase: 'investigate' }))).toMatchObject({
      status: 'PROPOSED', profile: 'standard', required, optional: ['recall-guidance', 'repo-guidance'],
    });
    expect(proposeTaskProfile(input({ intent: 'grounded_work', phase: 'execute', admitted: admitted.filter(item => item.kind !== 'presentation') }))).toMatchObject({
      status: 'PROPOSED', profile: 'standard', required, optional: ['repo-guidance'],
    });
  });

  it('escalates a confirmed complex build without changing the current route or grant', () => {
    const source = input({ intent: 'complex_work', phase: 'execute' });
    expect(proposeTaskProfile(source)).toEqual({
      status: 'PROPOSED', profile: 'advanced', reason: 'TASK_CONTEXT', apply: 'HOLD_PROFILE_APPLY', required,
      optional: ['interface-examples', 'repo-guidance'],
    });
    expect(proposeTaskProfile({ ...source, admitted: [...source.admitted].reverse() })).toEqual(proposeTaskProfile(source));
    expect(source.current).toEqual(owner);
  });

  it('uses plan guidance for plan mode and preserves plan tools even with an everyday override', () => {
    const plan = input({ mode: 'plan', intent: 'grounded_work', phase: 'plan',
      child: { remainingTokens: 30, remainingMs: 300, usageComplete: true },
      admitted: [...admitted, { id: 'plan_update', kind: 'planning', phases: ['plan'] }] });
    expect(proposeTaskProfile(plan)).toMatchObject({ profile: 'advanced', required, optional: ['plan-guidance'] });
    expect(proposeTaskProfile({ ...plan, override: 'everyday' })).toMatchObject({
      profile: 'everyday', reason: 'USER_OVERRIDE', required, optional: [],
    });
  });

  it('uses the explicit user override without creating missing module authority', () => {
    expect(proposeTaskProfile(input({ intent: 'ambiguous', phase: 'verify', override: 'advanced', admitted: [] }))).toEqual({
      status: 'PROPOSED', profile: 'advanced', reason: 'USER_OVERRIDE', apply: 'HOLD_PROFILE_APPLY', required, optional: [],
    });
  });

  it('does not recommend optional review without the independent current approval', () => {
    const verify = input({ intent: 'complex_work', phase: 'verify' });
    expect(proposeTaskProfile(verify)).toMatchObject({ profile: 'advanced', required,
      optional: ['interface-examples', 'verification-guidance'] });
    expect(proposeTaskProfile({ ...verify, optionalReviewApproved: true })).toMatchObject({ profile: 'advanced', required,
      optional: ['interface-examples', 'review-option', 'verification-guidance'] });
    expect(proposeTaskProfile(input({ mode: 'plan', phase: 'verify', intent: 'complex_work', optionalReviewApproved: true }))).toMatchObject({ profile: 'advanced', required,
      optional: ['interface-examples', 'verification-guidance'] });
  });

  it('requires a separate known child budget within the shared remaining budget', () => {
    const build = input({ intent: 'complex_work', phase: 'execute' });
    const child = { remainingTokens: 60, remainingMs: 800, usageComplete: true };
    expect(proposeTaskProfile({ ...build, child })).toMatchObject({ optional: ['child-option', 'interface-examples', 'repo-guidance'] });
    for (const invalid of [{ ...child, usageComplete: false }, { ...child, remainingTokens: 101 },
      { ...child, remainingMs: 1_001 }, { ...child, remainingTokens: 0 }, null]) {
      expect(proposeTaskProfile({ ...build, child: invalid })).toMatchObject({ optional: ['interface-examples', 'repo-guidance'] });
    }
  });

  it('does not use a separate Build claim to propose child work under a bound Plan owner', () => {
    const planBinding = { ...owner, mode: 'plan' as const };
    const source = { ...input({ captured: planBinding, current: planBinding, override: 'advanced', phase: 'execute',
      child: { remainingTokens: 30, remainingMs: 300, usageComplete: true } }), mode: 'build' as const };
    expect(proposeTaskProfile(source)).toMatchObject({ profile: 'advanced', required,
      optional: ['interface-examples', 'repo-guidance'] });
    expect(proposeTaskProfile({ ...source, current: { ...planBinding, mode: 'build' } })).toMatchObject({
      status: 'UNCHANGED', reason: 'STALE_OWNER', required, optional: [],
    });
  });

  it.each(['side', 'delegate'] as const)('does not propose child or paid optional review for a bound %s owner', kind => {
    const restricted = { ...owner, kind };
    const source = input({ captured: restricted, current: restricted, override: 'advanced', phase: 'execute',
      child: { remainingTokens: 30, remainingMs: 300, usageComplete: true }, optionalReviewApproved: true });
    expect(proposeTaskProfile(source)).toMatchObject({ profile: 'advanced', required,
      optional: ['interface-examples', 'repo-guidance'] });
    expect(proposeTaskProfile({ ...source, phase: 'verify' })).toMatchObject({ profile: 'advanced', required,
      optional: ['interface-examples', 'verification-guidance'] });
  });

  it('keeps approved hard requirements even when a grant, approval or shared budget is unavailable', () => {
    for (const [change, reason] of [
      [{ deniedRequired: true }, 'REQUIRED_AUTHORITY'], [{ pendingApproval: true }, 'PENDING_APPROVAL'],
      [{ budget: null }, 'BUDGET_UNAVAILABLE'], [{ budget: { ...budget, remainingCalls: 0 } }, 'BUDGET_UNAVAILABLE'],
      [{ budget: { ...budget, remainingTokens: Number.NaN } }, 'BUDGET_UNAVAILABLE'],
    ] as const) {
      expect(proposeTaskProfile(input({ ...change, override: 'advanced' }))).toEqual({
        status: 'UNCHANGED', reason, apply: 'HOLD_PROFILE_APPLY', required, optional: [],
      });
    }
  });

  it('keeps a resumed selection in existing custody and rejects any changed owner, route or grant', () => {
    expect(proposeTaskProfile(input({ lifecycle: 'resumed', override: 'advanced' }))).toMatchObject({
      status: 'UNCHANGED', reason: 'RESUMED_TASK', required, optional: [],
    });
    for (const changed of [{ threadId: 'other' }, { runId: 'other' }, { epoch: 4 }, { workspaceId: 'other' }, { projectId: 'other' },
      { modelId: 'different/model' }, { accountId: 'other' }, { thinkingLevel: 'off' }, { grantDigest: 'revoked' },
      { catalogDigest: 'new-catalog' }, { configDigest: 'new-config' }]) {
      expect(proposeTaskProfile(input({ lifecycle: 'resumed', current: { ...owner, ...changed } }))).toMatchObject({
        status: 'UNCHANGED', reason: 'STALE_OWNER', required, optional: [],
      });
    }
    expect(proposeTaskProfile(input({ current: null }))).toMatchObject({ status: 'UNCHANGED', reason: 'STALE_OWNER', optional: [] });
  });

  it('makes no proposal for cancellation or conflicting optional admissions', () => {
    expect(proposeTaskProfile(input({ cancelled: true }))).toMatchObject({
      status: 'UNCHANGED', reason: 'CANCELLED', required, optional: [],
    });
    expect(proposeTaskProfile(input({ intent: 'complex_work', admitted: [...admitted, { ...admitted[0], phases: ['plan'] }] }))).toMatchObject({
      status: 'UNCHANGED', reason: 'INVALID_CONTEXT', required, optional: [],
    });
  });

  it('leaves default behavior in place when the host protection or phase facts are incomplete', () => {
    expect(proposeTaskProfile(input({ optIn: undefined }))).toMatchObject({ status: 'UNCHANGED', reason: 'DISABLED' });
    const invalid = undefined as unknown as boolean;
    for (const change of [{ pendingApproval: invalid }, { deniedRequired: invalid }, { cancelled: invalid }]) {
      expect(proposeTaskProfile(input(change))).toMatchObject({ status: 'UNCHANGED', reason: 'INVALID_CONTEXT', required, optional: [] });
    }
    const malformed = { ...admitted[0], phases: 'investigate' as unknown as typeof admitted[0]['phases'] };
    expect(proposeTaskProfile(input({ intent: 'grounded_work', phase: 'investigate', admitted: [malformed] }))).toMatchObject({
      status: 'UNCHANGED', reason: 'INVALID_CONTEXT', required, optional: [],
    });
  });
});
