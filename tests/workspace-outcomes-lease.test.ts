import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../packages/storage/store.ts';
import type { ProjectTools } from '../packages/workspace/tools.ts';
import type { GitHubTools } from '../packages/workspace/github.ts';
import { WorkspaceActionOutcomes } from '../packages/workspace/action-outcomes.ts';

// Cross-process recovery lease primitive coverage for issue #4207. These tests
// exercise only the lease state machine on a bare store — no file-access
// broker, git family, or workspace binding — so they run in both platform
// lanes. The broker-dependent integration coverage (execute() reservation
// stamping and the two-host publish write race) lives in
// tests/workspace-outcomes-lease-integration.test.ts.
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function leaseFixture() {
  const root = await mkdtemp(join(tmpdir(), 'gen-lease-primitive-')),
    store = new Store(join(root, 'data'));
  cleanup.push(async () => {
    store.close();
    if (!root.startsWith(join(tmpdir(), 'gen-lease-primitive-'))) throw Error('Unexpected fixture path');
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  // The lease methods never touch projects or github — only the shared store.
  const projects = { store } as unknown as ProjectTools, github = null as unknown as GitHubTools;
  // Two independent host instances sharing one store: separate lease tokens
  // simulate separate app processes exactly, and the store's own transaction
  // serialization stands in for the cross-process SQLite locking production
  // relies on.
  return {
    store,
    projectId: 'project',
    threadId: 'thread',
    hostA: new WorkspaceActionOutcomes(projects, github),
    hostB: new WorkspaceActionOutcomes(projects, github),
  };
}
type Fixture = Awaited<ReturnType<typeof leaseFixture>>;

/** Seed the crash-state journal record a died-before-write host leaves behind:
 * prepared, never started, carrying no live lease. */
function seed(f: Fixture, id: string, extra: Record<string, unknown> = {}) {
  f.store.internal('test.seed', null, () =>
    f.store.put('workspaceActionOutcome', id, f.threadId, {
      version: 1,
      command: { id, type: 'project.commit', threadId: f.threadId, payload: { projectId: f.projectId } },
      ownerFence: 'synthetic-crashed-host',
      status: 'prepared',
      ...extra,
    }));
}

it('lets exactly one of two racing recovery hosts acquire the close-out lease', async () => {
  const f = await leaseFixture(), id = randomUUID();
  seed(f, id);
  const first = await Promise.all([
    Promise.resolve().then(() => f.hostA.acquireRecoveryLease(f.projectId, f.threadId, id)),
    Promise.resolve().then(() => f.hostB.acquireRecoveryLease(f.projectId, f.threadId, id)),
  ]);
  expect(first.sort()).toEqual(['acquired', 'held']);
  // The outcome is deterministic under repetition: the loser keeps losing
  // while the winner's lease is live, and the winner can re-enter its own lease.
  const winner = first[0] === 'acquired' ? f.hostA : f.hostB,
    loser = first[0] === 'acquired' ? f.hostB : f.hostA;
  expect(loser.acquireRecoveryLease(f.projectId, f.threadId, id)).toBe('held');
  expect(winner.acquireRecoveryLease(f.projectId, f.threadId, id)).toBe('acquired');
  expect(loser.acquireRecoveryLease(f.projectId, f.threadId, id)).toBe('held');
});

it('hands the lease off after the holder releases', async () => {
  const f = await leaseFixture(), id = randomUUID();
  seed(f, id);
  expect(f.hostA.acquireRecoveryLease(f.projectId, f.threadId, id)).toBe('acquired');
  expect(f.hostB.acquireRecoveryLease(f.projectId, f.threadId, id)).toBe('held');
  // Nobody else can release the holder's lease.
  expect(f.hostB.releaseRecoveryLease(f.projectId, f.threadId, id)).toBe(false);
  expect(f.hostB.acquireRecoveryLease(f.projectId, f.threadId, id)).toBe('held');
  expect(f.hostA.releaseRecoveryLease(f.projectId, f.threadId, id)).toBe(true);
  expect(f.hostB.acquireRecoveryLease(f.projectId, f.threadId, id)).toBe('acquired');
});

it('hands the lease off after the holder lease expires, never before', async () => {
  const f = await leaseFixture(), id = randomUUID();
  // A crashed host's lease: live first, then expired.
  seed(f, id, { leaseOwner: 'dead-host-token', leaseExpiresAt: new Date(Date.now() + 60_000).toISOString() });
  expect(f.hostA.acquireRecoveryLease(f.projectId, f.threadId, id)).toBe('held');
  seed(f, id, { leaseOwner: 'dead-host-token', leaseExpiresAt: new Date(Date.now() - 1_000).toISOString() });
  expect(f.hostA.acquireRecoveryLease(f.projectId, f.threadId, id)).toBe('acquired');
});

it('never leases a confirmed generation and reports unstarted generations as unnecessary', async () => {
  const f = await leaseFixture(), id = randomUUID();
  expect(f.hostA.acquireRecoveryLease(f.projectId, f.threadId, id)).toBe('unnecessary');
  seed(f, id, { status: 'confirmed' });
  expect(f.hostA.acquireRecoveryLease(f.projectId, f.threadId, id)).toBe('terminal');
});

it('leases not-applied generations too: the generation-inflation race is identical', async () => {
  const f = await leaseFixture(), id = randomUUID();
  seed(f, id, { status: 'not-applied' });
  expect(f.hostA.acquireRecoveryLease(f.projectId, f.threadId, id)).toBe('acquired');
  expect(f.hostB.acquireRecoveryLease(f.projectId, f.threadId, id)).toBe('held');
});

it('refuses lease reads across thread custody boundaries', async () => {
  const f = await leaseFixture(), id = randomUUID();
  seed(f, id);
  expect(() => f.hostA.acquireRecoveryLease(f.projectId, 'other-thread', id)).toThrow();
  expect(() => f.hostA.acquireRecoveryLease('other-project', f.threadId, id)).toThrow();
});
