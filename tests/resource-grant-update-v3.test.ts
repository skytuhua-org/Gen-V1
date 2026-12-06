import { expect, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { serviceTestFixture } from './fixtures/server-test-app.ts';
import type { ResourceGrant, RuntimeAdapter, Thread } from '../packages/contracts/index.ts';

const runtime: RuntimeAdapter = { configure() {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };

async function fixture() {
  const { root, service } = serviceTestFixture('harness-grant-update-', { runtime, removeRoot: true });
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


it.each(['resource.update', 'resource.revoke'] as const)('fails closed on malformed resource evidence before %s', async commandType => {
  const { service, thread, grant } = await fixture();
  const store = (service as never as { store: { internal(command: string, threadId: string, work: () => void): void; put(kind: string, id: string, threadId: string, value: unknown): void } }).store;
  store.internal('fixture.corrupt-resource', thread.id, () => store.put('resource', grant.id, thread.id, { ...grant, path: null }));
  const payload = commandType === 'resource.update' ? { resourceId: grant.id, writable: true } : { resourceId: grant.id };
  await expect(service.command({ id: randomUUID(), type: commandType, threadId: thread.id, payload })).rejects.toMatchObject({ code: 'TOOL_AUTHORITY_STORE_INVALID' });
});

it('fails closed on mismatched resource SQL custody before update', async () => {
  const { service, thread, grant } = await fixture();
  const other = (await service.command({ id: randomUUID(), type: 'thread.create', payload: {} })).result as Thread;
  const store = (service as never as { store: { internal(command: string, threadId: string, work: () => void): void; put(kind: string, id: string, threadId: string, value: unknown): void } }).store;
  store.internal('fixture.corrupt-resource-custody', thread.id, () => store.put('resource', grant.id, other.id, grant));
  await expect(service.command({ id: randomUUID(), type: 'resource.update', threadId: thread.id, payload: { resourceId: grant.id, writable: true } })).rejects.toMatchObject({ code: 'TOOL_AUTHORITY_STORE_INVALID' });
});

it('revoke removes an owned grant and rejects other threads', async () => {
  const { service, thread, grant } = await fixture();
  const other = (await service.command({ id: randomUUID(), type: 'thread.create', payload: {} })).result as Thread;
  await expect(service.command({ id: randomUUID(), type: 'resource.revoke', threadId: other.id, payload: { resourceId: grant.id } })).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  const result = (await service.command({ id: randomUUID(), type: 'resource.revoke', threadId: thread.id, payload: { resourceId: grant.id } })).result as { removed: string };
  expect(result.removed).toBe(grant.id);
  expect((service as never as { store: { get<T>(kind: string, id: string): T | undefined } }).store.get<ResourceGrant>("resource", grant.id)).toBeNull();
});
