import { expect, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { serviceTestFixture } from './fixtures/server-test-app.ts';
import { resolveGrant } from '../packages/core/security.ts';
import { accountProfileRoot } from '../packages/runtime/account-profile.ts';
import type { RuntimeAdapter, ResourceGrant, Thread } from '../packages/contracts/index.ts';

it('denies named account credentials at grant admission and use while retaining ordinary task files', async () => {
  const runtime: RuntimeAdapter = { configure() {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };
  const { root, service } = serviceTestFixture('harness-private-account-', { runtime, removeRoot: true, guardRoot: true });
  const thread = (await service.command({ id: randomUUID(), type: 'thread.create', payload: {} })).result as Thread;
  const profile = accountProfileRoot(root, { id: randomUUID(), providerId: 'openai', label: 'Synthetic', enabled: true, createdAt: '', updatedAt: '' });
  const privatePath = join(profile, 'pi', 'auth.json'), publicPath = join(root, 'resources', 'source.txt');
  await mkdir(join(profile, 'pi'), { recursive: true }); await writeFile(privatePath, '{"synthetic":true}');
  await mkdir(join(root, 'resources')); await writeFile(publicPath, 'Source fixture');
  await expect(service.command({ id: randomUUID(), type: 'resource.grant', threadId: thread.id, payload: { kind: 'file', path: privatePath, writable: false } })).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  const stale: ResourceGrant = { id: 'synthetic-stale', threadId: thread.id, kind: 'file', path: privatePath, label: 'auth.json', writable: false, createdAt: '' };
  await expect(resolveGrant(stale, undefined, false, root)).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  const allowed = (await service.command({ id: randomUUID(), type: 'resource.grant', threadId: thread.id, payload: { kind: 'file', path: publicPath, writable: false } })).result as ResourceGrant;
  await expect(resolveGrant(allowed, undefined, false, root)).resolves.toBe(publicPath);
});
