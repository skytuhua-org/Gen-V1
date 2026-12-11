import {afterEach, beforeEach, expect, it, vi} from 'vitest';

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

const at = '2026-01-01T00:00:00Z';
const work = {
  workId: 'w1', role: 'CODE_WORKTREE', state: 'RUNNING', failureReason: null, blockedReason: null,
  steerSupported: true, reportedOutcome: null, verification: 'NOT_REPORTED', outputStatus: 'none',
  owner: {threadId: 'owner-thread-1', runId: null, epoch: 0}, worktree: null,
  workspace: {
    repository: 'repository', repositoryId: 'project-1', branch: 'main', worktreeId: 'workspace-1', path: null,
    ownerThreadId: 'owner-thread-1', ownerKind: 'delegate', retained: false, allocationState: 'ACTIVE', allocationRevision: 1,
  },
  grants: [], budget: {tokens: 5000, ms: 60000}, outputRef: null, repairAttempts: 0,
  evidence: {refs: 0, stale: 0, outputRevision: null}, updatedAt: at, revision: 1,
};
const list = {
  enabled: true, works: [work],
  budget: {reservedTokens: 5000, reservedMs: 60000, spentTokens: 0, spentMs: 0, admitted: 1, completed: 0, failed: 0, cancelled: 0, interrupted: 0, limits: {tokens: 10000, ms: 120000}},
  roles: {CODE_WORKTREE: {available: true}}, resources: [],
};
const input = {inputId: 'in-1', targetOwner: {threadId: 'owner-thread-1'}, kind: 'FOLLOW_UP', order: 1, delivery: 'ACCEPTED', text: 'queued', editable: true, createdAt: at, revision: 1};
const message = {
  messageId: 'm1', taskId: 'task-1', senderOwner: {threadId: 'thread-1'}, recipientOwner: {threadId: 'owner-thread-1'},
  senderTitle: 'Parent', recipientTitle: 'Child', topic: 'Status', text: null, receipt: {status: 'POSTED', at}, createdAt: at,
};
const output = {workId: 'w1', outputRef: {id: 'agent-output:w1', revision: 1}, output: {result: 'done'}, lateArtifacts: 0, reportedOutcome: 'COMPLETED', verification: 'VERIFIED', outputStatus: 'current', evidence: []};
const plan = {extension: false, planId: 'plan-1'};

const install = (overrides: Record<string, unknown> = {}) => {
  const responses: Record<string, unknown> = {
    '/api/agent-work': list,
    '/api/agent-work/inputs': {inputs: [input]},
    '/api/agent-work/messages': {messages: [message]},
    '/api/agent-work/output': output,
    '/api/agent-work/plan': plan,
    ...overrides,
  };
  vi.stubGlobal('fetch', vi.fn(async (request: RequestInfo | URL) => {
    const url = String(request);
    if (url === '/api/bootstrap') return Response.json({csrfToken: 'token'});
    const path = new URL(url, 'http://local').pathname;
    return Response.json(responses[path] ?? {});
  }));
};

const load = () => import('../apps/web/src/agent-work-api.ts');

it('accepts canonical bounded agent-work read-model responses', async () => {
  install();
  const api = await load();
  await expect(api.getAgentWork('task-1')).resolves.toMatchObject({works: [{workId: 'w1'}]});
  await expect(api.getAgentWorkInputs('task-1', 'owner-thread-1')).resolves.toMatchObject({inputs: [{inputId: 'in-1'}]});
  await expect(api.getAgentWorkMessages('task-1')).resolves.toMatchObject({messages: [{messageId: 'm1', text: null}]});
  await expect(api.getAgentWorkOutput('task-1', 'w1')).resolves.toMatchObject({workId: 'w1', verification: 'VERIFIED'});
  const provenance = ['sources/one.ts', 'sources/two.ts'].map(path => `resource:project; ${path}; sha256:${'a'.repeat(64)}`).join('; ');
  install({'/api/agent-work/output': {...output, evidence: [{id: 'evidence-1', revision: 1, currentRevision: 1, status: 'stale', provenance, outcome: 'PASS', requirementIds: [], reason: null}]}});
  await expect(api.getAgentWorkOutput('task-1', 'w1')).resolves.toMatchObject({evidence: [{provenance}]});
  await expect(api.getAgentWorkPlan('task-1')).resolves.toEqual(plan);
});

it.each([
  ['foreign work field', '/api/agent-work', {...list, works: [{...work, unexpected: true}]}],
  ['missing work verification', '/api/agent-work', {...list, works: [{...work, verification: undefined}]}],
  ['invalid work state', '/api/agent-work', {...list, works: [{...work, state: 'DONE'}]}],
  ['oversized input text', '/api/agent-work/inputs', {inputs: [{...input, text: 'x'.repeat(8193)}]}],
  ['invalid input delivery', '/api/agent-work/inputs', {inputs: [{...input, delivery: 'DELIVERED'}]}],
  ['foreign message field', '/api/agent-work/messages', {messages: [{...message, raw: 'durable'}]}],
  ['invalid message timestamp', '/api/agent-work/messages', {messages: [{...message, createdAt: 'x'}]}],
  ['invalid output verification', '/api/agent-work/output', {...output, verification: 'CLAIMED'}],
  ['foreign output field', '/api/agent-work/output', {...output, rawDurablePath: 'C:/private'}],
  ['invalid plan node id', '/api/agent-work/plan', {...plan, extension: true, weights: [{nodeId: 'bad node', units: 1}]}],
] as const)('rejects malformed %s', async (_name, path, body) => {
  install({[path]: body});
  const api = await load();
  const calls: Record<string, () => Promise<unknown>> = {
    '/api/agent-work': () => api.getAgentWork('task-1'),
    '/api/agent-work/inputs': () => api.getAgentWorkInputs('task-1', 'owner-thread-1'),
    '/api/agent-work/messages': () => api.getAgentWorkMessages('task-1'),
    '/api/agent-work/output': () => api.getAgentWorkOutput('task-1', 'w1'),
    '/api/agent-work/plan': () => api.getAgentWorkPlan('task-1'),
  };
  await expect(calls[path]()).rejects.toThrow('The agent work response is invalid.');
});
