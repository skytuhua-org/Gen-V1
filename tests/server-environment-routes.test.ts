import { expect, it } from 'vitest';
import { serverTestApp } from './fixtures/server-test-app.ts';

it('serves empty environment metadata without caching', async () => {
  const { app, headers } = await serverTestApp('environment-routes-');
  const response = await app.inject({ url: '/api/environment', headers });
  expect(response.statusCode).toBe(200);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.json()).toMatchObject({ revision: 0, appliesTo: 'new-project-terminals', entries: [] });
});

it('saves and removes a device-scoped value with revision fencing', async () => {
  const { app, headers } = await serverTestApp('environment-routes-');
  const saved = await app.inject({ method: 'PUT', url: '/api/environment', headers, payload: { scope: 'device', name: 'EXAMPLE_SWEEP_VALUE', value: 'one', secret: false, baseRevision: 0 } });
  expect(saved.statusCode).toBe(200);
  expect(saved.json()).toMatchObject({ revision: 1 });
  const entry = saved.json().entries[0];
  expect(entry).toMatchObject({ scope: 'device', name: 'EXAMPLE_SWEEP_VALUE', configured: true });
  expect(entry).not.toHaveProperty('stored');
  const stale = await app.inject({ method: 'PUT', url: '/api/environment', headers, payload: { scope: 'device', name: 'EXAMPLE_SWEEP_VALUE', value: 'two', secret: false, baseRevision: 0 } });
  expect(stale.statusCode).toBe(400);
  expect(stale.json().error.code).toBe('ENVIRONMENT_CHANGED');
  const removed = await app.inject({ method: 'DELETE', url: '/api/environment', headers, payload: { scope: 'device', name: 'EXAMPLE_SWEEP_VALUE', baseRevision: 1 } });
  expect(removed.statusCode).toBe(200);
  expect(removed.json().entries).toHaveLength(0);
});

it('rejects invalid scopes, reserved names and unauthenticated writes', async () => {
  const { app, headers } = await serverTestApp('environment-routes-');
  const base = { name: 'EXAMPLE_SWEEP_VALUE', value: 'x', secret: false, baseRevision: 0 };
  for (const payload of [
    { ...base, scope: 'bogus' },
    { ...base, scope: 'project:no-such-project' },
    { ...base, scope: 'device', name: 'PATH' },
    { ...base, scope: 'device', name: 'lowercase' },
    { ...base, scope: 'device', value: '' },
  ]) {
    const response = await app.inject({ method: 'PUT', url: '/api/environment', headers, payload });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
  }
  const projectScope = await app.inject({ method: 'PUT', url: '/api/environment', headers, payload: { ...base, scope: 'project:no-such-project' } });
  expect(projectScope.json().error.code).toBe('CAPABILITY_DENIED');
  const noCsrf = { host: headers.host, cookie: headers.cookie };
  const unauthenticated = await app.inject({ method: 'PUT', url: '/api/environment', headers: noCsrf, payload: { ...base, scope: 'device' } });
  expect(unauthenticated.statusCode).toBe(403);
});

it('rejects contradictory workspace project SQL custody before environment mutation', async () => {
  const { app, headers, store } = await serverTestApp('environment-routes-');
  store.internal('fixture.project', null, () => store.put('workspaceProject', 'project', null, { id: 'project', name: 'Project', authority: { kind: 'local' }, createdAt: '2026-01-01T00:00:00.000Z' }));
  const project = store.get<{ id: string }>('workspaceProject', 'project')!;
  store.internal('fixture.foreign-project-custody', 'foreign', () => store.put('workspaceProject', 'project', 'foreign', project));
  const response = await app.inject({ method: 'PUT', url: '/api/environment', headers, payload: { scope: 'project:project', name: 'EXAMPLE_SWEEP_VALUE', value: 'x', secret: false, baseRevision: 0 } });
  expect(response.statusCode).toBeGreaterThanOrEqual(400);
  expect(response.json().error.code).toBe('WORKSPACE_CUSTODY_STORE_INVALID');
});
