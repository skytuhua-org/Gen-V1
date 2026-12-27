import { describe, expect, it } from 'vitest';
import { searchMatchSchema, searchResponseSchema } from '../packages/contracts/project-search.ts';
import { toolOwnerSchema, toolEffectSchema, approvalSchema } from '../packages/contracts/tool-effects.ts';

const MAX = Number.MAX_SAFE_INTEGER;
const BEYOND = MAX + 1;
const BELOW = -MAX - 1;
const sha256 = 'a'.repeat(64);
const iso = '2026-01-01T00:00:00.000Z';
const owner = { threadId: 'thread', runId: null, epoch: 0, projectId: null, workspaceId: null, accountBinding: null };
const accepts = (schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(true);
const rejects = (schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(false);

describe('project search integer evidence', () => {
  it('bounds match positions and traversal limits exactly', () => {
    const match = { path: 'src/file.ts', kind: 'text', line: 1, column: 1, preview: 'preview', sha256 };
    accepts(searchMatchSchema, match);
    for (const key of ['line', 'column'] as const) {
      accepts(searchMatchSchema, { ...match, [key]: MAX });
      rejects(searchMatchSchema, { ...match, [key]: BEYOND });
    }

    const response = {
      owner: { projectId: 'project', threadId: null, workingCopyId: null, binding: sha256 },
      matches: [], nextCursor: null, complete: true, issues: [], issuesTruncated: false, exclusions: [],
      limits: { files: 1, bytes: 1, matches: 1, timeoutMs: 1, fileBytes: 1 },
    };
    accepts(searchResponseSchema, response);
    for (const key of ['files', 'bytes', 'matches', 'timeoutMs', 'fileBytes'] as const) {
      accepts(searchResponseSchema, { ...response, limits: { ...response.limits, [key]: MAX } });
      rejects(searchResponseSchema, { ...response, limits: { ...response.limits, [key]: BEYOND } });
    }
  });
});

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
