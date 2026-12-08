import { afterEach, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, lstatSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../packages/storage/store.ts';
import { collectWorktreeGarbage, unboundWorktreeDirectories, WORKTREE_GC_BATCH_LIMIT } from '../packages/workspace/worktree-gc.ts';
import { directoryIdentity } from '../packages/workspace/git-storage.ts';
import type { WorkspaceBinding } from '../packages/workspace/tools.ts';
import type { Thread } from '../packages/contracts/index.ts';

const stores: Store[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harness-wtgc-'));
  dirs.push(root);
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  const store = new Store(dataDir);
  stores.push(store);
  return { store, dataDir, root };
}

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A real common-directory repo plus one managed worktree child, mirroring the
 * layout prepareWorkspace produces under <dataDir>/worktrees/<id>. */
async function makeWorktree(dataDir: string, root: string, workspaceId: string, threadId: string) {
  const common = join(root, 'common-' + workspaceId);
  mkdirSync(common, { recursive: true });
  git(['init', '--initial-branch=main'], common);
  git(['-c', 'user.email=test@example.com', '-c', 'user.name=test', 'commit', '--allow-empty', '-m', 'base'], common);
  const path = join(dataDir, 'worktrees', workspaceId);
  mkdirSync(join(dataDir, 'worktrees'), { recursive: true });
  git(['worktree', 'add', '-b', 'gen/' + threadId + '-' + workspaceId.slice(0, 8), path, 'HEAD'], common);
  const identity = await directoryIdentity(path);
  const binding: WorkspaceBinding = {
    id: workspaceId, threadId, projectId: 'project-1', path, branch: 'gen/' + threadId + '-' + workspaceId.slice(0, 8),
    gitDirectory: join(common, '.git', 'worktrees', workspaceId), commonDirectory: join(common, '.git'),
    identity, gitDirectoryIdentity: identity, commonDirectoryIdentity: identity,
  };
  return { binding, path, common };
}

const OLD = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();

function seedThread(store: Store, over: Record<string, unknown>) {
  const thread = { id: 'thread-1', title: 'T', projectId: 'project-1', status: 'completed', runId: null, updatedAt: OLD, kind: 'delegate', ...over } as Thread;
  store.internal('fixture.thread', thread.id, () => { store.put('thread', thread.id, thread.id, thread); });
  return thread;
}

function seedBinding(store: Store, binding: WorkspaceBinding) {
  store.internal('fixture.binding', binding.threadId, () => { store.put('workspaceBinding', binding.id, binding.threadId, binding); });
}

it('removes a clean expired worktree of a terminal thread and keeps its branch recoverable', async () => {
  const { store, dataDir, root } = fixture();
  seedThread(store, { id: 'thread-1' });
  const { binding, path, common } = await makeWorktree(dataDir, root, 'w1'.padEnd(8, '1'), 'thread-1');
  seedBinding(store, binding);

  const report = await collectWorktreeGarbage(store, { git: 'git' });
  expect(report.entries).toEqual([expect.objectContaining({ workspaceId: binding.id, outcome: 'removed' })]);
  expect(() => lstatSync(path)).toThrow();
  // Refs are recovery paths: the branch must survive worktree collection.
  expect(git(['branch', '--list', binding.branch], common)).toBe(binding.branch);
});

it('preserves active, immature, dirty, unmanaged and replaced worktrees with exact receipts', async () => {
  const { store, dataDir, root } = fixture();
  const cases = [
    { ws: 'a1'.padEnd(8, 'a'), thread: { id: 'th-active', status: 'working', runId: null, updatedAt: OLD }, expect: 'active-thread' },
    { ws: 'a2'.padEnd(8, 'b'), thread: { id: 'th-runid', status: 'completed', runId: 'run-1', updatedAt: OLD }, expect: 'active-thread' },
    { ws: 'a3'.padEnd(8, 'c'), thread: { id: 'th-young', status: 'completed', runId: null, updatedAt: new Date().toISOString() }, expect: 'immature' },
    { ws: 'a4'.padEnd(8, 'd'), thread: { id: 'th-stopped', status: 'stopped', runId: null, updatedAt: OLD }, expect: 'active-thread' },
  ];
  for (const c of cases) {
    seedThread(store, c.thread);
    const { binding } = await makeWorktree(dataDir, root, c.ws, c.thread.id as string);
    seedBinding(store, binding);
  }
  // dirty: terminal and mature but has uncommitted content
  seedThread(store, { id: 'th-dirty' });
  const dirty = await makeWorktree(dataDir, root, 'a5'.padEnd(8, 'e'), 'th-dirty');
  writeFileSync(join(dirty.path, 'dirty.txt'), 'uncommitted');
  seedBinding(store, dirty.binding);
  // unmanaged: outside the dataDir worktree root
  seedThread(store, { id: 'th-outside' });
  const outside = await makeWorktree(dataDir, root, 'a6'.padEnd(8, 'f'), 'th-outside');
  const moved = { ...outside.binding, path: join(root, 'elsewhere') };
  seedBinding(store, moved);
  // replaced: directory identity no longer matches the binding
  seedThread(store, { id: 'th-replaced' });
  const replaced = await makeWorktree(dataDir, root, 'a7'.padEnd(8, 'g'), 'th-replaced');
  seedBinding(store, { ...replaced.binding, identity: { dev: '0', ino: '0' } });

  const report = await collectWorktreeGarbage(store, { git: 'git' });
  const byId = new Map(report.entries.map(e => [e.workspaceId, e.outcome]));
  for (const c of cases) expect(byId.get(c.ws)).toBe(c.expect);
  expect(byId.get('a5'.padEnd(8, 'e'))).toBe('dirty');
  expect(byId.get('a6'.padEnd(8, 'f'))).toBe('unmanaged-path');
  expect(byId.get('a7'.padEnd(8, 'g'))).toBe('replaced');
  for (const c of [...cases.map(c => c.ws), 'a5'.padEnd(8, 'e'), 'a7'.padEnd(8, 'g')]) {
    expect(lstatSync(join(dataDir, 'worktrees', c)).isDirectory()).toBe(true);
  }
});

it('removes a worktree whose branch committed divergent content cleanly', async () => {
  const { store, dataDir, root } = fixture();
  seedThread(store, { id: 'thread-1' });
  const { path, binding, common } = await makeWorktree(dataDir, root, 'c1cccccc', 'thread-1');
  const branch = binding.branch;
  // The branch carries committed work the main checkout does not have: the
  // linked-worktree probe must still report clean. Probing through the common
  // directory would misreport this exact case as dirty.
  writeFileSync(join(path, 'branch-only.txt'), 'committed-on-branch');
  git(['add', 'branch-only.txt'], path);
  git(['-c', 'user.email=test@example.com', '-c', 'user.name=test', 'commit', '-m', 'branch work'], path);
  seedBinding(store, binding);
  const report = await collectWorktreeGarbage(store, { git: 'git' });
  expect(report.entries).toEqual([expect.objectContaining({ workspaceId: 'c1cccccc', outcome: 'removed' })]);
  expect(() => lstatSync(path)).toThrow();
  // Every committed byte stays recoverable through the preserved branch ref.
  const shown = git(['show', branch + ':branch-only.txt'], common);
  expect(shown).toBe('committed-on-branch');
});

it('preserves a worktree containing ignored files', async () => {
  const { store, dataDir, root } = fixture();
  seedThread(store, { id: 'thread-1' });
  const { path, binding } = await makeWorktree(dataDir, root, 'c2cccccc', 'thread-1');
  // Ignored content commonly includes credentials or operator state; plain
  // worktree remove deletes it without requiring force, so it must count as
  // dirty for collection purposes.
  writeFileSync(join(path, '.gitignore'), 'secret.txt\n');
  git(['add', '.gitignore'], path);
  git(['-c', 'user.email=test@example.com', '-c', 'user.name=test', 'commit', '-m', 'ignore rules'], path);
  writeFileSync(join(path, 'secret.txt'), 'operator-secret');
  seedBinding(store, binding);
  const report = await collectWorktreeGarbage(store, { git: 'git' });
  expect(report.entries[0]).toMatchObject({ outcome: 'dirty' });
  expect(lstatSync(join(path, 'secret.txt')).isFile()).toBe(true);
});

it('removes a production-shaped worktree carrying only the host pin marker', async () => {
  const { store, dataDir, root } = fixture();
  seedThread(store, { id: 'thread-1' });
  const { path, binding } = await makeWorktree(dataDir, root, 'c3cccccc', 'thread-1');
  writeFileSync(join(path, '.harness-directory-guard'), '');
  seedBinding(store, binding);
  const report = await collectWorktreeGarbage(store, { git: 'git' });
  expect(report.entries[0]).toMatchObject({ outcome: 'removed' });
  expect(() => lstatSync(path)).toThrow();
});

it('preserves terminal main and side threads as resumable', async () => {
  const { store, dataDir, root } = fixture();
  // Main and side conversation threads can be resumed after completion, so
  // their bindings are never eligible even when terminal and mature.
  seedThread(store, { id: 'th-main', kind: 'main' });
  seedThread(store, { id: 'th-side', kind: 'side' });
  const main = await makeWorktree(dataDir, root, 'c4cccccc', 'th-main');
  const side = await makeWorktree(dataDir, root, 'c5cccccc', 'th-side');
  seedBinding(store, main.binding);
  seedBinding(store, side.binding);
  const report = await collectWorktreeGarbage(store, { git: 'git' });
  const byId = new Map(report.entries.map(e => [e.workspaceId, e.outcome]));
  expect(byId.get('c4cccccc')).toBe('resumable-thread');
  expect(byId.get('c5cccccc')).toBe('resumable-thread');
  expect(lstatSync(main.path).isDirectory()).toBe(true);
  expect(lstatSync(side.path).isDirectory()).toBe(true);
});

it('persists a bounded operator receipt without private paths', async () => {
  const { store, dataDir, root } = fixture();
  seedThread(store, { id: 'thread-1' });
  const { binding } = await makeWorktree(dataDir, root, 'c6cccccc', 'thread-1');
  seedBinding(store, binding);
  await collectWorktreeGarbage(store, { git: 'git' });
  const receipt = store.get('maintenanceWorktreeGc', 'latest') as { removed?: number; entries?: { workspaceId: string }[]; recordedAt?: string } | null;
  expect(receipt).toBeTruthy();
  expect(receipt?.removed).toBe(1);
  expect(receipt?.entries?.[0]?.workspaceId).toBe('c6cccccc');
  expect(JSON.stringify(receipt)).not.toContain(binding.path);
});

it('reports missing worktrees without failure and never touches unbound directories', async () => {
  const { store, dataDir, root } = fixture();
  seedThread(store, { id: 'thread-1' });
  const { binding, path } = await makeWorktree(dataDir, root, 'm1'.padEnd(8, 'm'), 'thread-1');
  rmSync(path, { recursive: true, force: true });
  seedBinding(store, binding);
  const stray = join(dataDir, 'worktrees', 'stray-unbound');
  mkdirSync(stray, { recursive: true });

  const report = await collectWorktreeGarbage(store, { git: 'git' });
  expect(report.entries[0]).toMatchObject({ outcome: 'missing' });
  expect(lstatSync(stray).isDirectory()).toBe(true);
  expect(await unboundWorktreeDirectories(store)).toEqual(['stray-unbound']);
});

it('dry-run reports would-remove without deleting anything', async () => {
  const { store, dataDir, root } = fixture();
  seedThread(store, { id: 'thread-1' });
  const { binding, path } = await makeWorktree(dataDir, root, 'd1'.padEnd(8, 'd'), 'thread-1');
  seedBinding(store, binding);
  const report = await collectWorktreeGarbage(store, { git: 'git', dryRun: true });
  expect(report.entries[0]).toMatchObject({ outcome: 'would-remove' });
  expect(report.dryRun).toBe(true);
  expect(lstatSync(path).isDirectory()).toBe(true);
});

it('defers work beyond the batch limit and a repeated run finishes the remainder', async () => {
  const { store, dataDir, root } = fixture();
  for (let i = 0; i < 3; i++) {
    const tid = 'thread-' + i;
    seedThread(store, { id: tid });
    const { binding } = await makeWorktree(dataDir, root, ('b' + i).padEnd(8, String(i)), tid);
    seedBinding(store, binding);
  }
  const first = await collectWorktreeGarbage(store, { git: 'git', batchLimit: 2 });
  expect(first.removed).toBe(2);
  expect(first.deferred).toBe(1);
  const second = await collectWorktreeGarbage(store, { git: 'git', batchLimit: 2 });
  expect(second.entries.filter(e => e.outcome === 'removed')).toHaveLength(1);
  expect(readdirSync(join(dataDir, 'worktrees'))).toHaveLength(0);
});

it('tolerates a removal failure without losing the remaining worktrees or receipts', async () => {
  const { store, dataDir, root } = fixture();
  seedThread(store, { id: 'thread-1' });
  const one = await makeWorktree(dataDir, root, 'f1'.padEnd(8, 'f'), 'thread-1');
  seedBinding(store, one.binding);
  seedThread(store, { id: 'thread-2' });
  const two = await makeWorktree(dataDir, root, 'f2'.padEnd(8, 'e'), 'thread-2');
  seedBinding(store, two.binding);
  // Break the first worktree's metadata so Git refuses the removal.
  rmSync(join(one.common, '.git', 'worktrees', 'f1'.padEnd(8, 'f')), { recursive: true, force: true });

  const report = await collectWorktreeGarbage(store, { git: 'git' });
  const byId = new Map(report.entries.map(e => [e.workspaceId, e]));
  expect(byId.get('f2'.padEnd(8, 'e'))?.outcome).toBe('removed');
  // The interrupted first worktree keeps its directory and branch; a later
  // retry with intact metadata can still collect it.
  expect(['failed', 'unverified']).toContain(byId.get('f1'.padEnd(8, 'f'))?.outcome);
});

it('restores the production guard marker and persists only allowlisted reasons on removal failure', async () => {
  const { store, dataDir, root } = fixture();
  seedThread(store, { id: 'thread-1' });
  const { path, binding } = await makeWorktree(dataDir, root, 'g1'.padEnd(8, 'g'), 'thread-1');
  writeFileSync(join(path, '.harness-directory-guard'), 'guard-pin-v1');
  seedBinding(store, binding);
  // A locked worktree passes the cleanliness probe but refuses removal, so the
  // failure path runs against production-shaped state with a real marker.
  git(['worktree', 'lock', path], path);

  const report = await collectWorktreeGarbage(store, { git: 'git' });
  expect(report.entries[0]?.outcome).toBe('failed');
  // Compensating behavior: the preserved worktree keeps its exact guard state.
  expect(readFileSync(join(path, '.harness-directory-guard'), 'utf8')).toBe('guard-pin-v1');
  // The durable receipt carries only bounded allowlisted reason categories —
  // never raw exception text embedding absolute paths or path separators.
  const receipt = store.get('maintenanceWorktreeGc', 'latest') as { entries?: { reason?: string }[] } | null;
  const reason = receipt?.entries?.[0]?.reason ?? '';
  expect(reason.length).toBeGreaterThan(0);
  expect(reason).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(reason).not.toContain(path);
  expect(JSON.stringify(receipt)).not.toContain(String.fromCharCode(92));
  expect(JSON.stringify(receipt)).not.toContain(dataDir);
  git(['worktree', 'unlock', path], path);
});

it('bounds the batch limit constant for bounded rollout', () => {
  expect(WORKTREE_GC_BATCH_LIMIT).toBe(64);
});
