import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHermesService } from '../apps/server/hermes-service.ts';
import { Store } from '../packages/storage/store.ts';
import { createProjectTrust } from '../packages/core/project-trust.ts';
import { digestFileSha256, type ApprovedLaunch, type ExecutionBackend } from '../packages/core/execution-policy.ts';
import { executionProfileV1Schema, WORKSPACE_EXECUTE_NO_NETWORK } from '../packages/contracts/execution-profile.ts';
import type { RuntimeAdapter, StartRun, Thread } from '../packages/contracts/index.ts';
import type { LaunchedProcess } from '../packages/core/project-verification.ts';
import { spawn } from 'node:child_process';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const key of ['HARNESS_FLAG_SECURITY_EXECUTION_PROFILES_V1','HARNESS_FLAG_SECURITY_PROJECT_TRUST_V1','HARNESS_FLAG_SECURITY_SECRET_REFS_V1']) delete process.env[key];
  __setCapabilityFlagForTests('jobs.backgroundV1', undefined);
  while (cleanups.length) await cleanups.pop()!();
});

function runtimeStub(): RuntimeAdapter {
  return { configure: () => {}, models: async () => [{ id: 'test/model', provider: 'test', name: 'Test' }], start: async (_input: StartRun) => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };
}

function observedBackend(launches: ApprovedLaunch[]): ExecutionBackend & { launchObserved: NonNullable<import('../packages/core/verification-executor-binding.ts').ObservedVerificationBackend['launchObserved']> } {
  return {
    backendId: 'backend-a', platform: process.platform, installed: true, approved: true,
    proof: { platformProofRef: 'proof-fixture-v1', platform: process.platform, status: 'PASS', recordedAt: new Date().toISOString(), backendId: 'backend-a' },
    launch: async () => { throw new Error('plain launch is not M10 observed custody'); },
    async launchObserved(request) {
      launches.push(request);
      const child = spawn(request.executable, request.argv, { cwd: request.cwd, env: { ...process.env, ...request.environment }, stdio: ['ignore','pipe','pipe'], windowsHide: true, shell: false, detached: process.platform !== 'win32' });
      const events: { stream: 0|1; bytes: Uint8Array }[] = [];
      child.stdout?.on('data', chunk => events.push({ stream: 0, bytes: new Uint8Array(chunk) }));
      child.stderr?.on('data', chunk => events.push({ stream: 1, bytes: new Uint8Array(chunk) }));
      const waiting = new Promise<Awaited<ReturnType<LaunchedProcess['wait']>>>(resolve => {
        child.once('exit', exitCode => resolve({ exitCode, termination: 'NONE' }));
        child.once('error', () => resolve({ exitCode: null, termination: 'SPAWN_ERROR' }));
      });
      const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
      let text = '';
      return { pid: child.pid ?? 0, tree: async () => [child.pid ?? 0], wait: () => waiting, terminate: async () => { if (child.exitCode === null) child.kill('SIGKILL'); }, log: async () => ({ text, truncated: false }), stdioClosed: closed, outputEvents: async () => ({ start: 0, streamStart: [0, 0] as [number, number], events }) };
    },
  };
}

async function admittedFixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'run-admission-'));
  const store = new Store(join(root, 'state'));
  cleanups.push(() => { store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); });
  for (const key of ['HARNESS_FLAG_SECURITY_EXECUTION_PROFILES_V1','HARNESS_FLAG_SECURITY_PROJECT_TRUST_V1','HARNESS_FLAG_SECURITY_SECRET_REFS_V1']) process.env[key] = '1';
  const executableSha256 = await digestFileSha256(process.execPath);
  const argv = ['-e', "console.log('backend admitted')"];
  const profile = executionProfileV1Schema.parse({ profileId: WORKSPACE_EXECUTE_NO_NETWORK, version: 1, backendId: 'backend-a', capabilities: ['process.execute','fs.read'], readRoots: [root], writeRoots: [], networkPolicy: { mode: 'none' }, secretRefs: [], executableAllowlist: [{ executableSha256, argv }], platformProofRef: 'proof-fixture-v1' });
  const trust = await createProjectTrust({ trustId: 'run-admission-trust', rootPath: root, approvedFiles: [], scope: { read: true, write: false, network: 'none' }, decision: 'trusted' });
  store.internal('fixture.admission', null, () => {
    store.put('executionProfile', profile.profileId, null, profile);
    store.put('projectTrust', trust.trustId, null, { version: 1, record: trust, revokedAt: null });
  });
  return { root, store, argv };
}

describe('M10 #2048 production RUN admission binding', () => {
  it('launches through the exact admitted observed backend and persists admission custody', async () => {
    const { root, store, argv } = await admittedFixture();
    const launches: ApprovedLaunch[] = [];
    const backend = observedBackend(launches);
    const service = createHermesService(store, runtimeStub(), { approvedBackendId: 'backend-a', backends: [backend] });
    cleanups.push(async () => { await service.dispose().catch(() => {}); });
    __setCapabilityFlagForTests('jobs.backgroundV1', true);
    const thread = (await service.command({ id: 'thread-create', type: 'thread.create', payload: { title: 'run admission' } })).result as Thread;
    const work = (await service.command({ id: 'admit', type: 'background.work.admit', threadId: thread.id, payload: { kind: 'COMMAND', title: 'admitted command', command: { executable: process.execPath, argv, cwd: root, profileId: WORKSPACE_EXECUTE_NO_NETWORK } } })).result as import('../packages/core/background-work.ts').BackgroundWorkRecord;
    const started = await service.backgroundWork.startCommand(work.workId);
    expect(started.state).toBe('RUNNING');
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({ executable: process.execPath, argv, cwd: root, profileId: WORKSPACE_EXECUTE_NO_NETWORK });
    await vi.waitFor(() => expect(service.backgroundWork.work(work.workId).state).toBe('SETTLED'), { timeout: 8_000, interval: 20 });
    expect(service.backgroundWork.work(work.workId)).toMatchObject({ outcome: 'SUCCEEDED', launchAdmission: { backendId: 'backend-a', profileId: WORKSPACE_EXECUTE_NO_NETWORK, executableSha256: launches[0]!.executableSha256 } });
  });


  it('rejects malformed durable project-trust evidence before command admission', async () => {
    const { root, store, argv } = await admittedFixture();
    store.db.prepare('UPDATE entities SET body=? WHERE kind=?').run(JSON.stringify({ version: 1, record: { trustId: 'run-admission-trust', decision: 7 }, revokedAt: null }), 'projectTrust');
    const service = createHermesService(store, runtimeStub(), { approvedBackendId: 'backend-a', backends: [observedBackend([])] });
    cleanups.push(async () => { await service.dispose().catch(() => {}); });
    __setCapabilityFlagForTests('jobs.backgroundV1', true);
    const thread = (await service.command({ id: 'thread-create', type: 'thread.create', payload: { title: 'malformed trust admission' } })).result as Thread;
    const work = (await service.command({ id: 'admit', type: 'background.work.admit', threadId: thread.id, payload: { kind: 'COMMAND', title: 'malformed trust command', command: { executable: process.execPath, argv, cwd: root, profileId: WORKSPACE_EXECUTE_NO_NETWORK } } })).result as import('../packages/core/background-work.ts').BackgroundWorkRecord;
    await expect(service.backgroundWork.startCommand(work.workId)).rejects.toMatchObject({ code: 'HERMES_SERVICE_STORE_INVALID' });
  });

  it('keeps production admission blocked when the operator backend is absent', async () => {
    const { root, store, argv } = await admittedFixture();
    const service = createHermesService(store, runtimeStub(), { approvedBackendId: null, backends: [] });
    cleanups.push(async () => { await service.dispose().catch(() => {}); });
    __setCapabilityFlagForTests('jobs.backgroundV1', true);
    const thread = (await service.command({ id: 'thread-create', type: 'thread.create', payload: { title: 'blocked admission' } })).result as Thread;
    const work = (await service.command({ id: 'admit', type: 'background.work.admit', threadId: thread.id, payload: { kind: 'COMMAND', title: 'blocked command', command: { executable: process.execPath, argv, cwd: root, profileId: WORKSPACE_EXECUTE_NO_NETWORK } } })).result as import('../packages/core/background-work.ts').BackgroundWorkRecord;
    const started = await service.backgroundWork.startCommand(work.workId);
    expect(started.state).toBe('BLOCKED');
    expect(started.blockedReason).toBe('UNSUPPORTED_BACKEND');
  });
});
