import { afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../../packages/storage/store.ts';
import { ReadSyncHost } from '../../packages/core/read-sync.ts';
import { DevicePairingHost } from '../../apps/server/device-pairing.ts';
import { __setCapabilityFlagForTests } from '../../packages/core/capability-flags.ts';

export type M17Cleanup = () => Promise<void> | void;

const ISO = new Date(1_700_000_000_000).toISOString();

export function registerM17RemoteCleanup(cleanup: M17Cleanup[], restoreMocks = true): void {
  afterEach(async () => {
    if (restoreMocks) vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) await fn();
    __setCapabilityFlagForTests('remote.readSyncV1', undefined);
    __setCapabilityFlagForTests('remote.submitInputV1', undefined);
  });
}

type M17RemoteFixtureOptions = {
  cleanup: M17Cleanup[];
  prefix: string;
  projectEvent?: string;
  seedThreads?: boolean;
  submitInputAvailable?: () => boolean;
};

export function createM17RemoteFixture(options: M17RemoteFixtureOptions) {
  const root = mkdtempSync(join(tmpdir(), options.prefix));
  const dir = join(root, 'data');
  const store = new Store(dir);
  const now = { value: 1_700_000_000_000 };
  const pairing = new DevicePairingHost(store, { now: () => now.value, ...(options.submitInputAvailable ? { submitInputAvailable: options.submitInputAvailable } : {}) });
  const sync = new ReadSyncHost(store, { now: () => now.value });
  options.cleanup.push(() => { try { store.close(); } catch { /* closed */ } rmSync(root, { recursive: true, force: true }); });
  store.internal(options.projectEvent ?? 'fixture.projects', null, () => {
    store.put('workspaceProject', 'p1', null, { id: 'p1', name: 'Project One', authority: { kind: 'local' } });
    store.put('workspaceProject', 'p2', null, { id: 'p2', name: 'Project Two', authority: { kind: 'local' } });
  });
  if (options.seedThreads) {
    for (const [id, projectId] of [['t1', 'p1'], ['t2', 'p1'], ['t3', 'p2'], ['t4', null]] as const) {
      store.internal('fixture.thread', id, () => store.put('thread', id, id, {
        id, title: `Task ${id}`, status: 'open', epoch: 1,
        projectId, projectName: projectId === 'p1' ? 'Project One' : projectId === 'p2' ? 'Project Two' : null,
        kind: 'main', updatedAt: ISO,
      }));
    }
  }
  __setCapabilityFlagForTests('remote.readSyncV1', true);
  return { root, dir, store, now, pairing, sync };
}
