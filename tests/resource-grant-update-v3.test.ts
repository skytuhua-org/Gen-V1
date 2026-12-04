import { afterEach, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../packages/storage/store.ts';
import { Service } from '../packages/core/service.ts';
import type { ResourceGrant, RuntimeAdapter, Thread } from '../packages/contracts/index.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
const runtime: RuntimeAdapter = { configure() {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'harness-grant-update-')), store = new Store(root);
  const service = new Service(store, runtime);
  cleanups.push(async () => { await service.dispose(); store.close(); await rm(root, { recursive: true, force: true }); });
  const thread = (await service.command({ id: randomUUID(), type: 'thread.create', payload: {} })).result as Thread;
  await mkdir(join(root, 'resources'), { recursive: true });
  const path = join(root, 'resources', 'doc.txt');
  await writeFile(path, 'fixture');
  const grant = (await service.command({ id: randomUUID(), type: 'resource.grant', threadId: thread.id, payload: { kind: 'file', path, writable: false } })).result as ResourceGrant;
  return { service, thread, grant };
}

it('updates the writable permission of an owned grant and preserves identity', async () => {
  const { service, thread, grant } = await fixture();
  expect(grant.writable).toBe(false);
  const updated = (await service.command({ id: randomUUID(), type: 'resource.update', threadId: thread.id, payload: { resourceId: grant.id, writable: true } })).result as ResourceGrant;
  expect(updated.writable).toBe(true);
  expect(updated.id).toBe(grant.id);
  expect(updated.path).toBe(grant.path);
  expect(updated.label).toBe(grant.label);
  expect(updated.createdAt).toBe(grant.createdAt);
  const updatedBack = (await service.command({ id: randomUUID(), type: 'resource.update', threadId: thread.id, payload: { resourceId: grant.id, writable: false } })).result as ResourceGrant;
  expect(updatedBack.writable).toBe(false);
});

it('rejects updates without a boolean writable flag, for unknown grants and for other threads', async () => {
  const { service, thread, grant } = await fixture();
  await expect(service.command({ id: randomUUID(), type: 'resource.update', threadId: thread.id, payload: { resourceId: grant.id } })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(service.command({ id: randomUUID(), type: 'resource.update', threadId: thread.id, payload: { resourceId: 'missing-grant', writable: true } })).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  const other = (await service.command({ id: randomUUID(), type: 'thread.create', payload: {} })).result as Thread;
  await expect(service.command({ id: randomUUID(), type: 'resource.update', threadId: other.id, payload: { resourceId: grant.id, writable: true } })).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  expect((service as never as { store: { get<T>(kind: string, id: string): T | undefined } }).store.get<ResourceGrant>('resource', grant.id)?.writable).toBe(false);
});

it('revoke removes an owned grant and rejects other threads', async () => {
  const { service, thread, grant } = await fixture();
  const other = (await service.command({ id: randomUUID(), type: 'thread.create', payload: {} })).result as Thread;
  await expect(service.command({ id: randomUUID(), type: 'resource.revoke', threadId: other.id, payload: { resourceId: grant.id } })).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  const result = (await service.command({ id: randomUUID(), type: 'resource.revoke', threadId: thread.id, payload: { resourceId: grant.id } })).result as { removed: string };
  expect(result.removed).toBe(grant.id);
  expect((service as never as { store: { get<T>(kind: string, id: string): T | undefined } }).store.get<ResourceGrant>("resource", grant.id)).toBeNull();
});
