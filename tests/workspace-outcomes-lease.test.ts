import { afterEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../packages/storage/store.ts';
import { ProjectTools } from '../packages/workspace/tools.ts';
import { GitHubTools } from '../packages/workspace/github.ts';
import type { TerminalHost } from '../packages/workspace/terminal.ts';
import { WorkspaceActionOutcomes } from '../packages/workspace/action-outcomes.ts';
import { PublishService } from '../packages/workspace/publish.ts';

// Cross-process recovery lease regression coverage for issue #4207: two
// simulated independent hosts (separate WorkspaceActionOutcomes instances with
// independent lease tokens) race the same store. Real-git fixture setup can
// exceed one minute under full-suite Windows load.
vi.setConfig({ testTimeout: process.platform === 'win32' ? 180000 : 60000 });

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'gen-outcomes-lease-')),
    path = join(root, 'repo'),
    data = join(root, 'data');
  await mkdir(path);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', path, ...args], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  await writeFile(join(path, 'one.txt'), 'first\n');
  git('add', '.');
  git('commit', '-m', 'Initial');
  git('remote', 'add', 'origin', 'https://github.com/example/fixture.git');
  const store = new Store(data),
    projects = new ProjectTools(store, { git: process.platform === 'win32' ? 'C:/Program Files/Git/cmd/git.exe' : 'git' });
  const connected = await projects.connect({ id: randomUUID(), type: 'workspace.project.connect', payload: { name: 'Fixture', path } }),
    projectId = (connected.result as { projects: { id: string }[] }).projects[0]!.id;
  const thread = {
    id: 'main',
    title: 'Main',
    projectId,
    projectName: 'Fixture',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: 'ready' as const,
    epoch: 0,
    runId: null,
    modelId: null,
    sessionPath: null,
    kind: 'main' as const,
  };
  store.internal('fixture', null, () => store.put('thread', thread.id, thread.id, thread));
  await projects.prepareWorkspace(thread);
  const binding = await projects.binding(projectId, thread.id);
  await mkdir(join(data, 'github'), { recursive: true });
  await writeFile(
    join(data, 'github', 'credentials.json'),
    JSON.stringify({ version: 1, token: 'synthetic-profile-token', login: 'fixture' }),
  );
  const github = new GitHubTools(projects, {} as TerminalHost);
  // Two independent host instances sharing the same store/projects: separate
  // lease tokens simulate separate app processes exactly, and the store's own
  // transaction serialization stands in for the cross-process SQLite locking
  // production relies on.
  const hostA = new WorkspaceActionOutcomes(projects, github),
    hostB = new WorkspaceActionOutcomes(projects, github);
  cleanup.push(async () => {
    await projects.dispose();
    store.close();
    if (!root.startsWith(join(tmpdir(), 'gen-outcomes-lease-'))) throw Error('Unexpected fixture path');
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return { root, path, data, store, projects, github, projectId, thread, binding, hostA, hostB };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Seed the crash-state journal record a died-before-write host leaves behind:
 * prepared, never started, carrying no live lease. */
function seedPrepared(f: Fixture, id: string, type: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  f.store.internal('test.seed', null, () =>
    f.store.put('workspaceActionOutcome', id, f.thread.id, {
      version: 1,
      command: { id, type, threadId: f.thread.id, payload: { ...payload, projectId: f.projectId } },
      ownerFence: 'synthetic-crashed-host',
      status: 'prepared',
      ...extra,
    }));
}

it('stamps every prepared reservation with the executing host instance lease', async () => {
  const f = await fixture();
  await writeFile(join(f.binding.path, 'one.txt'), 'private staged contents\n');
  const dirty = await f.projects.gitStatus(f.projectId, f.thread.id);
  const id = randomUUID();
  const result = await f.hostA.execute(f.projectId, {
    id,
    type: 'stage',
    payload: { paths: ['one.txt'], expectedHead: dirty.head, revision: dirty.revision },
    threadId: f.thread.id,
  });
  expect(result.state).toBe('confirmed');
  const record = f.hostA.journaled(f.projectId, f.thread.id, id);
  expect(record?.leaseOwner).toBeTruthy();
  expect(Date.parse(record?.leaseExpiresAt ?? '')).toBeGreaterThan(Date.now());
  // A second host instance cannot claim the live lease even though the write
  // itself already confirmed (terminal generations are never leased).
  expect(f.hostB.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('terminal');
});

it('lets exactly one of two racing recovery hosts acquire the close-out lease', async () => {
  const f = await fixture(), id = randomUUID();
  seedPrepared(f, id, 'project.commit', { message: 'crashed', expectedHead: 'a'.repeat(40), revision: 'b'.repeat(64) });
  const first = await Promise.all([
    Promise.resolve().then(() => f.hostA.acquireRecoveryLease(f.projectId, f.thread.id, id)),
    Promise.resolve().then(() => f.hostB.acquireRecoveryLease(f.projectId, f.thread.id, id)),
  ]);
  expect(first.sort()).toEqual(['acquired', 'held']);
  // The outcome is deterministic under repetition: the loser keeps losing
  // while the winner's lease is live, and the winner can re-enter its own lease.
  const winner = first[0] === 'acquired' ? f.hostA : f.hostB,
    loser = first[0] === 'acquired' ? f.hostB : f.hostA;
  expect(loser.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('held');
  expect(winner.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('acquired');
  expect(loser.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('held');
});

it('hands the lease off after the holder releases', async () => {
  const f = await fixture(), id = randomUUID();
  seedPrepared(f, id, 'project.commit', { message: 'crashed', expectedHead: 'a'.repeat(40), revision: 'b'.repeat(64) });
  expect(f.hostA.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('acquired');
  expect(f.hostB.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('held');
  // Nobody else can release the holder's lease.
  expect(f.hostB.releaseRecoveryLease(f.projectId, f.thread.id, id)).toBe(false);
  expect(f.hostB.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('held');
  expect(f.hostA.releaseRecoveryLease(f.projectId, f.thread.id, id)).toBe(true);
  expect(f.hostB.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('acquired');
});

it('hands the lease off after the holder lease expires, never before', async () => {
  const f = await fixture(), id = randomUUID();
  // A crashed host's lease: live first, then expired.
  seedPrepared(f, id, 'project.commit', { message: 'crashed', expectedHead: 'a'.repeat(40), revision: 'b'.repeat(64) }, {
    leaseOwner: 'dead-host-token',
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  expect(f.hostA.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('held');
  seedPrepared(f, id, 'project.commit', { message: 'crashed', expectedHead: 'a'.repeat(40), revision: 'b'.repeat(64) }, {
    leaseOwner: 'dead-host-token',
    leaseExpiresAt: new Date(Date.now() - 1_000).toISOString(),
  });
  expect(f.hostA.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('acquired');
});

it('never leases a confirmed generation and reports unstarted generations as unnecessary', async () => {
  const f = await fixture(), id = randomUUID();
  expect(f.hostA.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('unnecessary');
  seedPrepared(f, id, 'project.commit', { message: 'crashed', expectedHead: 'a'.repeat(40), revision: 'b'.repeat(64) }, { status: 'confirmed' });
  expect(f.hostA.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('terminal');
});

it('executes each GitHub write at most once when two independent hosts recover one publish operation concurrently', async () => {
  const f = await fixture();
  const status = await f.projects.gitStatus(f.projectId, f.thread.id);
  const request = {
    id: 'publish-race',
    threadId: f.thread.id,
    head: status.head,
    revision: status.revision,
    selectedPaths: [] as string[],
    commitMessage: 'Publish reviewed changes',
    title: 'Publish reviewed changes',
    body: 'Reviewed body',
    base: 'main',
  };
  // Crash state: the operation exists with no step progress, and the first
  // push/PR generation is journaled prepared — the host died before its write.
  f.store.internal('test.seed', null, () =>
    f.store.put('workspacePublish', request.id, f.thread.id, {
      id: request.id,
      owner: { projectId: f.projectId, threadId: f.thread.id },
      createdAt: new Date().toISOString(),
      request,
      steps: {
        commit: { state: 'not-started', at: new Date().toISOString() },
        push: { state: 'not-started', at: new Date().toISOString() },
        pr: { state: 'not-started', at: new Date().toISOString() },
        link: { state: 'not-started', at: new Date().toISOString() },
      },
    }));
  seedPrepared(f, 'publish-race:pr', 'project.create-pr', {
    title: request.title, body: request.body, base: 'main', push: true, head: status.head, revision: status.revision,
  });
  let creates = 0, pushes = 0;
  const run = vi.fn(async (_path: string, args: string[]) => {
    if (args[0] === 'api') return JSON.stringify({ object: { sha: status.head } });
    if (args[0] === 'pr' && args[1] === 'create') { creates++; return 'https://github.com/example/fixture/pull/14'; }
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ headRefOid: status.head });
    throw Error('Unexpected synthetic CLI call: ' + args.join(' '));
  });
  (f.github as unknown as { run: typeof run }).run = run;
  const git = f.projects.git.bind(f.projects);
  vi.spyOn(f.projects, 'git').mockImplementation(async (...args) => {
    if (args[1].includes('push')) { pushes++; return ''; }
    return git(...args);
  });
  const publishA = new PublishService(f.projects, f.github, f.hostA, () => true),
    publishB = new PublishService(f.projects, f.github, f.hostB, () => true);
  const [a, b] = await Promise.all([
    publishA.execute(f.projectId, request),
    publishB.execute(f.projectId, request),
  ]);
  // Exactly one recovery writer owned the close-out: exactly one push and one
  // PR creation across both hosts, and exactly one host saw the write confirm.
  expect(pushes).toBe(1);
  expect(creates).toBe(1);
  const confirmations = [a, b].filter((operation) => operation.steps.push.state === 'confirmed');
  expect(confirmations).toHaveLength(1);
  // The losing host duplicated nothing: its view of the operation never
  // advanced past the leased generation gate.
  const loser = a.steps.push.state === 'confirmed' ? b : a;
  expect(loser.steps.push.state).toBe('not-started');
  expect(loser.steps.pr.state).toBe('not-started');
});

it('resumes the retry after the winning host lease expires without a second write', async () => {
  const f = await fixture();
  const status = await f.projects.gitStatus(f.projectId, f.thread.id);
  const id = 'publish-race:pr';
  seedPrepared(f, id, 'project.create-pr', {
    title: 'Publish reviewed changes', body: 'Reviewed body', base: 'main', push: true, head: status.head, revision: status.revision,
  });
  // Host A owns the close-out and dies before writing anything: generation 1
  // stays prepared with A's lease inside it.
  expect(f.hostA.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('acquired');
  expect(f.hostB.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('held');
  // A's lease expires; B picks the close-out up without any write having run.
  const record = f.hostA.journaled(f.projectId, f.thread.id, id);
  f.store.internal('test.expire', null, () =>
    f.store.put('workspaceActionOutcome', id, f.thread.id, {
      version: 1,
      command: { id, type: 'project.create-pr', threadId: f.thread.id, payload: { projectId: f.projectId } },
      ownerFence: 'synthetic-crashed-host',
      status: 'prepared',
      leaseOwner: record?.leaseOwner,
      leaseExpiresAt: new Date(Date.now() - 1_000).toISOString(),
    }));
  expect(f.hostB.acquireRecoveryLease(f.projectId, f.thread.id, id)).toBe('acquired');
});
