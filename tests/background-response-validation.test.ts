import { describe, expect, it } from 'vitest';
import { backgroundOutputPageResponseSchema, backgroundViewResponseSchema, wakeupTriggerSchema } from '../packages/contracts/background-work.ts';
import { toolOwnerSchema } from '../packages/contracts/tool-effects.ts';

const stamp = '2026-11-20T00:00:00.000Z';
const owner = { threadId: 'thread-1', runId: null, epoch: 1, projectId: null, workspaceId: null, accountBinding: null };
const work = {
  workId: 'work-1', owner, kind: 'COMMAND', lifetime: 'RUN', state: 'SETTLED', outcome: 'SUCCEEDED', blockedReason: null,
  title: 'Work', command: null, processIdentity: null, deadlineMs: 1_000, startedAtMs: null, settledAtMs: 1_000,
  outputRef: null, error: null, createdAt: stamp, updatedAt: stamp,
};
const view = {
  sequence: 1,
  works: [work],
  schedules: [],
  humanSteps: [],
  idleOptIns: [],
  intake: {
    status: { enabled: false, available: false, config: null, lastPollAt: null, lastError: null },
    records: [],
  },
  closeSummary: { serviceSupervisorProven: false, runWorkStopsWithApp: true, uncertainWork: 0, activeWork: 0 },
};
const output = { workId: 'work-1', output: 'line-one\n', start: 0, cursor: 9, exited: true, exitCode: 0, truncated: false };

describe('background response validation', () => {
  it('accepts canonical drawer and output responses', () => {
    expect(backgroundViewResponseSchema.safeParse(view).success).toBe(true);
    expect(backgroundOutputPageResponseSchema.safeParse(output).success).toBe(true);
  });

  it.each([
    ['foreign top-level evidence', {...view, unexpected: true}],
    ['foreign work evidence', {...view, works: [{...work, launchAdmission: {secret: true}}]}],
    ['malformed work state', {...view, works: [{...work, state: 'RUNNING-ish'}]}],
    ['foreign command fields', {...view, works: [{...work, command: {executable: '/bin/true', argv: [], cwd: '/tmp', env: {TOKEN: 'secret'}}}]}],
    ['oversized work inventory', {...view, works: Array.from({length: 201}, (_, index) => ({...work, workId: `work-${index}`}))}],
    ['malformed intake timestamp', {...view, intake: {...view.intake, records: [{
      intakeId: 'intake-1', sourceInstallation: 'octocat', repositoryId: 1, eventId: 'event-1', receivedAt: 'not-a-date',
      disposition: 'PROPOSED', rejectionReason: null, proposedTask: {title: 'Task', sourceUrl: 'https://example.invalid/1', issueNumber: 1}, decision: null,
    }]}}],
  ])('rejects %s', (_name, candidate) => {
    expect(backgroundViewResponseSchema.safeParse(candidate).success).toBe(false);
  });

  it.each([
    ['foreign output evidence', {...output, outputRef: 'handle-1'}],
    ['missing output cursor', {...output, cursor: undefined}],
    ['negative output cursor', {...output, cursor: -1}],
    ['output cursor before its retained window', {...output, start: 10, cursor: 9}],
    ['oversized output', {...output, output: 'x'.repeat(512 * 1024 + 1)}],
  ])('rejects %s', (_name, candidate) => {
    expect(backgroundOutputPageResponseSchema.safeParse(candidate).success).toBe(false);
  });
});

describe('background integer evidence boundaries', () => {
  it('keeps wakeup times and owner epochs exact at the safe-integer boundary', () => {
    const safe = Number.MAX_SAFE_INTEGER, unsafe = safe + 1;
    expect(wakeupTriggerSchema.safeParse({kind:'AT_UTC',dueAtMs:safe}).success).toBe(true);
    expect(wakeupTriggerSchema.safeParse({kind:'AT_UTC',dueAtMs:unsafe}).success).toBe(false);
    expect(wakeupTriggerSchema.safeParse({kind:'AT_UTC',dueAtMs:-safe}).success).toBe(true);
    expect(wakeupTriggerSchema.safeParse({kind:'AT_UTC',dueAtMs:-unsafe}).success).toBe(false);
    const owner = {threadId:'thread',runId:null,projectId:null,workspaceId:null,accountBinding:null};
    expect(toolOwnerSchema.safeParse({...owner,epoch:safe}).success).toBe(true);
    expect(toolOwnerSchema.safeParse({...owner,epoch:unsafe}).success).toBe(false);
  });
});
