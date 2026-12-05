import { expect, it } from 'vitest';
import { serverTestApp } from './fixtures/server-test-app.ts';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags.ts';

async function fixture() {
  const {store, app, headers} = await serverTestApp('source-workbench-', { beforeClose: () => __setCapabilityFlagForTests('ui.sourceWorkbenchV1', undefined) });
  const seed = () => store.internal('test.workbench.seeded', 'thread-1', () => {
    store.put('thread', 'thread-1', 'thread-1', { id: 'thread-1', title: 'Thread', projectName: null, createdAt: '2026-11-20T00:00:00Z', updatedAt: '2026-11-20T00:00:00Z', status: 'ready', epoch: 0, runId: null, modelId: null, sessionPath: null, kind: 'main', projectId: null, workspaceId: null, accountId: null, sideParentId: null });
  });
  return { app, headers, seed };
}

it('serves no-store read models for an owned thread and denies unknown owners', async () => {
  const { app, headers, seed } = await fixture();
  const denied = await app.inject({ url: '/api/workbench/threads/no-such-thread', headers });
  expect(denied.statusCode).toBe(403);
  expect(denied.json().error.code).toBe('CAPABILITY_DENIED');
  seed();
  const list = await app.inject({ url: '/api/workbench/threads/thread-1', headers });
  expect(list.statusCode).toBe(200);
  expect(list.headers['cache-control']).toBe('no-store');
  expect(list.json()).toMatchObject({ logicalOwner: { threadId: 'thread-1' }, enabled: false, sources: [] });
  for (const path of ['evidence', 'context', 'inputs']) {
    const response = await app.inject({ url: `/api/workbench/threads/thread-1/${path}`, headers });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
  }
});

it('rejects malformed thread ids and unexpected query parameters', async () => {
  const { app, headers, seed } = await fixture();
  seed();
  for (const url of [
    '/api/workbench/threads/bad%20id',
    '/api/workbench/threads/thread-1?extra=1',
    '/api/workbench/threads/thread-1/context?x=y',
  ]) {
    const response = await app.inject({ url, headers });
    expect(response.statusCode).toBe(400);
  }
});

it('gates mutations on the workbench flag and CSRF, then validates bodies', async () => {
  const { app, headers, seed } = await fixture();
  seed();
  const validRead = { logicalOwner: { threadId: 'thread-1', projectId: null, workspaceId: null }, messageIds: ['m1'], sourceRevision: 'a'.repeat(64) };
  const malformed = await app.inject({ method: 'POST', url: '/api/workbench/output/read', headers, payload: {} });
  expect(malformed.statusCode).toBe(400);
  const disabled = await app.inject({ method: 'POST', url: '/api/workbench/output/read', headers, payload: validRead });
  expect(disabled.statusCode).toBe(403);
  expect(disabled.json().error.code).toBe('CAPABILITY_DENIED');
  const noCsrf = { host: headers.host, cookie: headers.cookie };
  const unauthenticated = await app.inject({ method: 'POST', url: '/api/workbench/output/read', headers: noCsrf, payload: {} });
  expect(unauthenticated.statusCode).toBe(403);
  __setCapabilityFlagForTests('ui.sourceWorkbenchV1', true);
  const missingMessage = await app.inject({ method: 'POST', url: '/api/workbench/output/read', headers, payload: validRead });
  expect(missingMessage.statusCode).toBe(403);
});
