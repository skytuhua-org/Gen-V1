import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, realpath, rm, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { Store, digest } from '../packages/storage/store.ts';
import { Service } from '../packages/core/service.ts';
import { sha256Hex as sha } from '../packages/core/hash.ts';
import { actionCommitment } from '../packages/core/tool-effects.ts';
import { HarnessError, type Operation, type RuntimeAdapter, type Thread } from '../packages/contracts/index.ts';
import type { ApprovalV1 } from '../packages/contracts/tool-effects.ts';
import { ProjectVerificationService } from '../packages/core/project-verification.ts';
import type { DebugAdapter, DebugRecipe } from '../packages/core/debug-session.ts';
import type { ExecutionBackend, PlatformProof } from '../packages/core/execution-policy.ts';
import { registerCodeIntelligenceRoutes } from '../apps/server/code-intelligence-routes.ts';

const runtime: RuntimeAdapter = {
  configure: () => {},
  models: vi.fn(async () => []),
  start: vi.fn(async () => {}),
  followUp: vi.fn(async () => {}),
  cancel: vi.fn(async () => {}),
  compact: vi.fn(async () => {}),
  history: vi.fn(async () => []),
  dispose: vi.fn(async () => {}),
};

const recipe: DebugRecipe = {
  recipeId: 'recipe-debug-route-1',
  executableDigest: 'a'.repeat(64),
  confinementProfile: 'workspace-execute-no-network',
};

const proof = (status: PlatformProof['status']): PlatformProof => ({
  platformProofRef: 'proof-route-1',
  platform: process.platform,
  status,
  recordedAt: '2026-12-12T21:00:00.000Z',
});

const makeBackend = (over: Partial<ExecutionBackend> = {}): ExecutionBackend => ({
  backendId: 'approved-debug-backend',
  platform: process.platform,
  installed: true,
  approved: true,
  proof: proof('PASS'),
  launch: async () => ({ id: 'proc-1', terminate: async () => {} }),
  ...over,
});

class FakeRouteDebugAdapter implements DebugAdapter {
  st: 'STARTING' | 'PAUSED' | 'RUNNING' | 'STOPPED' | 'UNKNOWN' = 'STARTING';
  launched = 0;
  terminated = 0;
  failNextTerminate = false;
  inspected: string[] = [];
  effects: string[] = [];
  async launch() { this.launched++; this.st = 'PAUSED'; return 'pid-9001'; }
  async send(command: string) { this.effects.push(command); this.st = command === 'continue' ? 'RUNNING' : 'PAUSED'; return { ok: true, command }; }
  async inspect(command: string) {
    this.inspected.push(command);
    if (command === 'threads') return { threads: Array.from({ length: 120 }, (_, i) => ({ id: i })) };
    if (command === 'stackTrace') return { stackFrames: Array.from({ length: 120 }, (_, i) => ({ id: i, name: `f${i}` })) };
    if (command === 'scopes') return { scopes: Array.from({ length: 120 }, (_, i) => ({ name: `s${i}` })) };
    if (command === 'variables') return { variables: Array.from({ length: 120 }, (_, i) => ({ name: `v${i}`, value: '😀'.repeat(2000), variablesReference: 0 })) };
    return {};
  }
  state() { return this.st; }
  async terminate() {
    if (this.failNextTerminate) { this.failNextTerminate = false; throw new Error('Teardown not confirmed'); }
    this.terminated++;
    this.st = 'STOPPED';
  }
}

const dirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function fixture(options: {
  flag?: string;
  withAdapter?: boolean;
  backend?: ExecutionBackend;
  verificationFlag?: string;
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'm07-debug-route-'));
  dirs.push(dir);
  const app = Fastify();
  const store = new Store(join(dir, 'store'));
  const service = new Service(store, runtime);
  app.setErrorHandler((error, _request, reply) => {
    const known = error instanceof HarnessError;
    reply.code(known ? 400 : 500).send({
      error: { code: known ? error.code : 'HOST_ERROR', message: known ? error.message : 'The host could not complete this request' },
    });
  });
  const root = await realpath(dir);
  const info = await lstat(root, { bigint: true });
  const stamp = new Date().toISOString();
  const identity = { dev: String(info.dev), ino: String(info.ino) };
  const workspaceIdentity = sha(`${identity.dev}:${identity.ino}`);
  const threadA: Thread = {
    id: 'thread-a', title: 'a', projectName: 'p', projectId: 'project-1', workspaceId: 'workspace-a',
    kind: 'main', status: 'ready', epoch: 3, runId: 'run-a-3', modelId: null, sessionPath: null, createdAt: stamp, updatedAt: stamp,
  };
  const threadB: Thread = {
    id: 'thread-b', title: 'b', projectName: 'p', projectId: 'project-1', workspaceId: 'workspace-b',
    kind: 'main', status: 'ready', epoch: 1, runId: 'run-b-1', modelId: null, sessionPath: null, createdAt: stamp, updatedAt: stamp,
  };
  store.internal('fixture.seed', null, () => {
    store.put('workspaceProject', 'project-1', null, { id: 'project-1', name: 'p', rootPath: root, authority: { kind: 'local' }, createdAt: stamp });
    store.put('workspaceProjectRoot', 'project-1', null, { path: root, identity });
    store.put('thread', threadA.id, threadA.id, threadA);
    store.put('thread', threadB.id, threadB.id, threadB);
    store.put('workspaceBinding', 'workspace-a', threadA.id, {
      id: 'workspace-a', threadId: threadA.id, projectId: 'project-1', path: root, branch: 'gen/test',
      gitDirectory: join(root, '.git'), commonDirectory: join(root, '.git'), identity, gitDirectoryIdentity: identity, commonDirectoryIdentity: identity,
    });
    store.put('workspaceBinding', 'workspace-b', threadB.id, {
      id: 'workspace-b', threadId: threadB.id, projectId: 'project-1', path: root, branch: 'gen/test',
      gitDirectory: join(root, '.git'), commonDirectory: join(root, '.git'), identity, gitDirectoryIdentity: identity, commonDirectoryIdentity: identity,
    });
  });

  const adapter = new FakeRouteDebugAdapter();
  const backend = options.backend ?? makeBackend();
  const env: Record<string, string | undefined> = {
    HARNESS_FLAG_CODING_DEBUGGER_V1: options.flag ?? '1',
    HARNESS_FLAG_VERIFICATION_WORKFLOW_V1: options.verificationFlag ?? '1',
  };
  registerCodeIntelligenceRoutes(app, service, {
    env,
    backends: [backend],
    approvedBackendId: backend.backendId,
    ...(options.withAdapter === false ? {} : { debugAdapterFor: () => adapter }),
  });

  cleanups.push(async () => {
    let failure: unknown;
    try { await app.close(); } catch (error) { failure ??= error; }
    try { await service.dispose(); } catch (error) { failure ??= error; }
    try { store.close(); } catch (error) { failure ??= error; }
    if (failure) throw failure;
  });

  const seedApproval = (threadId: string, kind: string, args: Record<string, unknown>): string => {
    const thread = store.get<Thread>('thread', threadId)!;
    const operationId = randomUUID();
    const approvalId = randomUUID();
    const operation: Operation = {
      id: operationId, threadId, revision: 1, kind, description: `Approved ${kind}`, args,
      resourceIds: [], preconditions: {}, status: 'prepared', approved: true, createdAt: stamp,
    };
    const approval: ApprovalV1 = {
      approvalId,
      operationId,
      actionCommitment: actionCommitment(operation, thread),
      owner: { threadId, runId: thread.runId, epoch: thread.epoch, projectId: 'project-1', workspaceId: workspaceIdentity, accountBinding: null },
      targetPreconditions: [],
      issuedAt: stamp,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      remainingUses: 1,
      issuer: 'user',
    };
    store.internal('fixture.approval', threadId, () => {
      store.put('operation', operationId, threadId, operation);
      store.put('approval', approvalId, threadId, approval);
    });
    return approvalId;
  };

  const verification = new ProjectVerificationService(store, env);
  const advisories = () => verification.observations();

  return { app, store, adapter, backend, workspaceIdentity, seedApproval, advisories };
}

it('fails closed when coding.debuggerV1 is off or no production debug backend is installed', async () => {
  const disabled = await fixture({ flag: '0' });
  const r1 = await disabled.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', command: 'launch', recipe, approvalId: randomUUID() } });
  expect(r1.statusCode).toBe(400);
  expect(r1.json().error.code).toBe('CAPABILITY_DENIED');

  const noBackend = await fixture({ withAdapter: false });
  const cap = (await noBackend.app.inject({ method: 'GET', url: '/api/projects/project-1/intelligence/capability?threadId=thread-a' })).json();
  expect(cap.debugger).toBe(true);
  expect(cap.debuggerBackend).toBe(false);
  const r2 = await noBackend.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', command: 'launch', recipe, approvalId: randomUUID() } });
  expect(r2.statusCode).toBe(400);
  expect(r2.json().error.code).toBe('UNSUPPORTED');
});

it('does not spend a single-use launch approval when the backend lacks current platform proof', async () => {
  const f = await fixture({ backend: makeBackend({ proof: proof('FAIL') }) });
  const approvalId = f.seedApproval('thread-a', 'code-intelligence.debug.launch', { recipeDigest: digest(recipe), workspaceIdentity: f.workspaceIdentity });
  const res = await f.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', command: 'launch', recipe, approvalId } });
  expect(res.statusCode).toBe(400);
  expect(res.json().error.code).toBe('CAPABILITY_DENIED');
  expect(f.adapter.launched).toBe(0);
  expect(f.store.get<ApprovalV1>('approval', approvalId)?.remainingUses).toBe(1);
});

it('enforces bounded inspect, fresh per-effect approval, owner/epoch fencing, and observed M06 attribution', async () => {
  const f = await fixture();
  const launchApproval = f.seedApproval('thread-a', 'code-intelligence.debug.launch', { recipeDigest: digest(recipe), workspaceIdentity: f.workspaceIdentity });
  const launched = await f.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', command: 'launch', recipe, approvalId: launchApproval } });
  expect(launched.statusCode).toBe(200);
  const session = launched.json() as { sessionId: string; state: string };
  expect(session.state).toBe('PAUSED');
  expect(f.store.get<ApprovalV1>('approval', launchApproval)?.remainingUses).toBe(0);

  // Bounded inspect while paused.
  const threads = (await f.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', sessionId: session.sessionId, command: 'threads' } })).json();
  expect(threads.threads).toHaveLength(100);
  const vars = (await f.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', sessionId: session.sessionId, command: 'variables' } })).json();
  expect(vars.variables).toHaveLength(100);
  expect(Buffer.byteLength(vars.variables[0].value, 'utf8')).toBeLessThanOrEqual(4096);

  // Negative: effect without approval causes zero adapter effects.
  const noApproval = await f.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', sessionId: session.sessionId, command: 'next' } });
  expect(noApproval.statusCode).toBe(400);
  expect(noApproval.json().error.code).toBe('APPROVAL_REQUIRED');
  expect(f.adapter.effects).toEqual([]);

  // Negative: wrong-owner call cannot inspect or effect the session.
  const wrongOwner = await f.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-b', sessionId: session.sessionId, command: 'threads' } });
  expect(wrongOwner.statusCode).toBe(400);
  expect(wrongOwner.json().error.code).toBe('NOT_FOUND');

  // Positive: fresh M02 approval executes exactly once; replay is denied with zero extra effects.
  const nextApproval = f.seedApproval('thread-a', 'code-intelligence.debug.effect', { sessionId: session.sessionId, command: 'next', argsDigest: digest({}), workspaceIdentity: f.workspaceIdentity });
  const nextOk = await f.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', sessionId: session.sessionId, command: 'next', approvalId: nextApproval } });
  expect(nextOk.statusCode).toBe(200);
  expect(f.adapter.effects).toEqual(['next']);
  const replay = await f.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', sessionId: session.sessionId, command: 'next', approvalId: nextApproval } });
  expect(replay.statusCode).toBe(400);
  expect(replay.json().error.code).toBe('APPROVAL_REQUIRED');
  expect(f.adapter.effects).toEqual(['next']);

  // Negative: revoking backend proof mid-session denies further effects without consuming fresh approval.
  const evalApproval = f.seedApproval('thread-a', 'code-intelligence.debug.effect', { sessionId: session.sessionId, command: 'evaluate', argsDigest: digest({ expression: '1+1' }), workspaceIdentity: f.workspaceIdentity });
  f.backend.proof = proof('FAIL');
  const revoked = await f.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', sessionId: session.sessionId, command: 'evaluate', args: { expression: '1+1' }, approvalId: evalApproval } });
  expect(revoked.statusCode).toBe(400);
  expect(revoked.json().error.code).toBe('CAPABILITY_DENIED');
  expect(f.adapter.effects).toEqual(['next']);
  expect(f.store.get<ApprovalV1>('approval', evalApproval)?.remainingUses).toBe(1);

  // Verify M06 advisory observations carry exact observed owner (runId, epoch, workspaceId) and recipe/backend fingerprints.
  const observations = f.advisories();
  expect(observations.length).toBeGreaterThanOrEqual(4);
  for (const obs of observations) {
    expect(obs.owner).toMatchObject({ threadId: 'thread-a', runId: 'run-a-3', epoch: 3, projectId: 'project-1', workspaceId: f.workspaceIdentity });
    expect(obs.codeDigest).toBe(recipe.executableDigest);
    expect(obs.recipeDigest).toBe(digest(recipe));
  }

  // Negative: advancing thread epoch fences out the old session handle.
  const currentThread = f.store.get<Thread>('thread', 'thread-a')!;
  f.store.internal('fixture.bump-epoch', 'thread-a', () => {
    f.store.put('thread', 'thread-a', 'thread-a', { ...currentThread, epoch: 4, runId: 'run-a-4' });
  });
  const staleEpoch = await f.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', sessionId: session.sessionId, command: 'threads' } });
  expect(staleEpoch.statusCode).toBe(400);
  expect(staleEpoch.json().error.code).toBe('NOT_FOUND');
});

it('accounts for failed terminate as UNKNOWN in M06 advisory evidence and retains custody for retry', async () => {
  const f = await fixture();
  const launchApproval = f.seedApproval('thread-a', 'code-intelligence.debug.launch', { recipeDigest: digest(recipe), workspaceIdentity: f.workspaceIdentity });
  const launched = (await f.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', command: 'launch', recipe, approvalId: launchApproval } })).json() as { sessionId: string };

  f.adapter.failNextTerminate = true;
  const failed = await f.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', sessionId: launched.sessionId, command: 'terminate' } });
  expect(failed.statusCode).toBe(500);
  expect(f.adapter.terminated).toBe(0);
  expect(f.advisories().some(obs => obs.argv[1] === 'terminate' && obs.outcome === 'UNKNOWN')).toBe(true);

  // Custody is retained so an explicit retry confirms teardown.
  const retried = await f.app.inject({ method: 'POST', url: '/api/projects/project-1/debug', payload: { threadId: 'thread-a', sessionId: launched.sessionId, command: 'terminate' } });
  expect(retried.statusCode).toBe(200);
  expect(retried.json()).toEqual({ terminated: true });
  expect(f.adapter.terminated).toBe(1);
  expect(f.advisories().some(obs => obs.argv[1] === 'terminate' && obs.outcome === 'PASS')).toBe(true);
});
