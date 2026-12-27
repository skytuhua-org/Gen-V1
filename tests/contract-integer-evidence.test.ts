import { describe, expect, it } from 'vitest';
import { toolOwnerSchema, toolEffectSchema, approvalSchema } from '../packages/contracts/tool-effects.ts';

const MAX = Number.MAX_SAFE_INTEGER;
const BEYOND = MAX + 1;
const BELOW = -MAX - 1;
const iso = '2026-01-01T00:00:00.000Z';
const owner = { threadId: 'thread', runId: null, epoch: 0, projectId: null, workspaceId: null, accountBinding: null };
const accepts = (schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(true);
const rejects = (schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(false);

describe('tool effect integer evidence', () => {
  it('bounds owner epochs, attempts, and remaining approval uses exactly', () => {
    accepts(toolOwnerSchema, owner);
    accepts(toolOwnerSchema, { ...owner, epoch: MAX });
    accepts(toolOwnerSchema, { ...owner, epoch: -MAX });
    rejects(toolOwnerSchema, { ...owner, epoch: BEYOND });
    rejects(toolOwnerSchema, { ...owner, epoch: BELOW });

    const effect = {
      effectId: 'effect', invocationId: 'invocation', attemptId: 1, parentInvocationId: null,
      owner, toolId: 'tool', definitionDigest: 'digest', privateArgumentCommitment: 'commitment',
      publicRedactedSummary: 'summary', targetPreconditions: [], approvalId: null,
      state: 'PREPARED', providerReceiptRef: null, createdAt: iso, updatedAt: iso,
    };
    accepts(toolEffectSchema, effect);
    accepts(toolEffectSchema, { ...effect, attemptId: MAX });
    rejects(toolEffectSchema, { ...effect, attemptId: BEYOND });

    const approval = {
      approvalId: 'approval', operationId: 'operation', actionCommitment: 'commitment', owner,
      targetPreconditions: [], issuedAt: iso, expiresAt: iso, remainingUses: 0, issuer: 'issuer',
    };
    accepts(approvalSchema, approval);
    accepts(approvalSchema, { ...approval, remainingUses: MAX });
    rejects(approvalSchema, { ...approval, remainingUses: BEYOND });
  });
});
