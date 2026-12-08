import { describe, expect, it } from 'vitest';
import {
  backgroundWorkV1Schema,
  wakeupTriggerSchema,
  wakeupV1Schema,
  backgroundOccurrenceV1Schema,
  humanStepV1Schema,
  intakeV1Schema,
  backgroundWorkItemResponseSchema,
} from '../packages/contracts/background-work.ts';
import { searchMatchSchema, searchResponseSchema } from '../packages/contracts/project-search.ts';
import { toolOwnerSchema, toolEffectSchema, approvalSchema } from '../packages/contracts/tool-effects.ts';

const MAX = Number.MAX_SAFE_INTEGER;
const BEYOND = MAX + 1;
const BELOW = -MAX - 1;
const sha256 = 'a'.repeat(64);
const iso = '2026-01-01T00:00:00.000Z';
const owner = { threadId: 'thread', runId: null, epoch: 0, projectId: null, workspaceId: null, accountBinding: null };
const clone = <T>(value: T): T => structuredClone(value);
const accepts = (schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(true);
const rejects = (schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(false);

describe('background work integer evidence', () => {
  const work = {
    workId: 'work', owner, kind: 'COMMAND', effectId: null,
    processIdentity: { pid: 1, creationToken: null, platform: 'linux', capturedAt: iso },
    lifetime: 'RUN', state: 'QUEUED', outcome: null, blockedReason: null,
    leaseGeneration: 0, leaseExpiresAtMs: null, deadlineMs: 0, outputRef: null,
  };

  it('bounds process, lease, deadline, schedule, occurrence, question, and intake integers exactly', () => {
    accepts(backgroundWorkV1Schema, work);
    for (const [path, values] of [
      [['processIdentity', 'pid'], [MAX, BEYOND]],
      [['leaseGeneration'], [MAX, BEYOND]],
      [['leaseExpiresAtMs'], [MAX, -MAX, BEYOND, BELOW]],
      [['deadlineMs'], [MAX, -MAX, BEYOND, BELOW]],
    ] as const) {
      for (const value of values) {
        const candidate = clone(work) as Record<string, unknown>;
        if (path.length === 2) (candidate[path[0]] as Record<string, unknown>)[path[1]] = value;
        else candidate[path[0]] = value;
        if (value === MAX || value === -MAX) accepts(backgroundWorkV1Schema, candidate);
        else rejects(backgroundWorkV1Schema, candidate);
      }
    }

    accepts(wakeupTriggerSchema, { kind: 'AT_UTC', dueAtMs: MAX });
    accepts(wakeupTriggerSchema, { kind: 'AT_UTC', dueAtMs: -MAX });
    rejects(wakeupTriggerSchema, { kind: 'AT_UTC', dueAtMs: BEYOND });
    rejects(wakeupTriggerSchema, { kind: 'AT_UTC', dueAtMs: BELOW });
    accepts(wakeupTriggerSchema, { kind: 'INTERVAL_UTC', anchorMs: -MAX, intervalMs: MAX });
    rejects(wakeupTriggerSchema, { kind: 'INTERVAL_UTC', anchorMs: BELOW, intervalMs: 1 });
    rejects(wakeupTriggerSchema, { kind: 'INTERVAL_UTC', anchorMs: 0, intervalMs: BEYOND });

    const wakeup = {
      wakeupId: 'wake', taskId: 'task', scheduleRevision: 1,
      trigger: { kind: 'AT_UTC', dueAtMs: 0 }, scheduleTimezone: null, occurrenceKey: null,
      state: 'PENDING', claimGeneration: 0, leaseExpiresAtMs: null, deadlineMs: 0,
    };
    accepts(wakeupV1Schema, wakeup);
    for (const [key, accepted, rejected] of [
      ['scheduleRevision', MAX, BEYOND],
      ['claimGeneration', MAX, BEYOND],
      ['leaseExpiresAtMs', -MAX, BELOW],
      ['deadlineMs', -MAX, BELOW],
    ] as const) {
      accepts(wakeupV1Schema, { ...wakeup, [key]: accepted });
      rejects(wakeupV1Schema, { ...wakeup, [key]: rejected });
      rejects(wakeupV1Schema, { ...wakeup, [key]: BEYOND });
    }

    const occurrence = {
      occurrenceKey: 'occurrence', wakeupId: 'wake', scheduleRevision: 1, scheduledDueAtMs: null,
      hostEventId: null, state: 'PENDING', dispatch: 'NOT_DISPATCHED', claimGeneration: 0,
      admissionId: null, leaseExpiresAtMs: null, createdAt: iso, updatedAt: iso,
    };
    accepts(backgroundOccurrenceV1Schema, occurrence);
    for (const key of ['scheduleRevision', 'claimGeneration'] as const) {
      accepts(backgroundOccurrenceV1Schema, { ...occurrence, [key]: MAX });
      rejects(backgroundOccurrenceV1Schema, { ...occurrence, [key]: BEYOND });
    }
    for (const key of ['scheduledDueAtMs', 'leaseExpiresAtMs'] as const) {
      accepts(backgroundOccurrenceV1Schema, { ...occurrence, [key]: MAX });
      accepts(backgroundOccurrenceV1Schema, { ...occurrence, [key]: -MAX });
      rejects(backgroundOccurrenceV1Schema, { ...occurrence, [key]: BEYOND });
      rejects(backgroundOccurrenceV1Schema, { ...occurrence, [key]: BELOW });
    }

    const humanStep = {
      requestId: 'request', owner, questionRevision: 1, responseSchema: {}, requiredAction: 'answer',
      deliveryState: 'PENDING', resumeBinding: { workId: 'work', threadId: 'thread' },
    };
    accepts(humanStepV1Schema, humanStep);
    accepts(humanStepV1Schema, { ...humanStep, questionRevision: MAX });
    rejects(humanStepV1Schema, { ...humanStep, questionRevision: BEYOND });

    const intake = {
      intakeId: 'intake', sourceInstallation: 'installation', repositoryId: 1, eventId: 'event', deliveryId: 'delivery',
      payloadDigest: sha256, receivedAt: iso,
      proposedTask: { title: 'title', sourceUrl: 'https://example.com/issue/1', issueNumber: 1 },
      disposition: 'PROPOSED',
    };
    accepts(intakeV1Schema, intake);
    accepts(intakeV1Schema, { ...intake, repositoryId: MAX });
    rejects(intakeV1Schema, { ...intake, repositoryId: BEYOND });
    accepts(intakeV1Schema, { ...intake, proposedTask: { ...intake.proposedTask, issueNumber: MAX } });
    rejects(intakeV1Schema, { ...intake, proposedTask: { ...intake.proposedTask, issueNumber: BEYOND } });
  });

  it('bounds response process identity pids exactly', () => {
    const response = {
      workId: 'work', owner, kind: 'COMMAND', lifetime: 'RUN', state: 'QUEUED', outcome: null,
      blockedReason: null, title: 'title', command: null,
      processIdentity: { pid: 1, creationToken: null }, deadlineMs: 0, startedAtMs: null, settledAtMs: null,
      outputRef: null, error: null, createdAt: iso, updatedAt: iso,
    };
    accepts(backgroundWorkItemResponseSchema, response);
    accepts(backgroundWorkItemResponseSchema, { ...response, processIdentity: { pid: MAX, creationToken: null } });
    rejects(backgroundWorkItemResponseSchema, { ...response, processIdentity: { pid: BEYOND, creationToken: null } });
  });
});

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
