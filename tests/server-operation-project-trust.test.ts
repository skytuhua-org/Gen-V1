import { expect, it } from 'vitest';
import { serverTestApp } from './fixtures/server-test-app.ts';

const target = 'threadId=thread-1&operationId=op-1&operationRevision=1';

it('validates the trust target query on read endpoints', async () => {
  const { app, headers } = await serverTestApp('operation-project-trust-');
  for (const url of [
    '/api/operation-project-trust',
    '/api/operation-project-trust?threadId=thread-1&operationId=op-1&operationRevision=0',
    '/api/operation-project-trust?threadId=thread-1&operationId=op-1&operationRevision=abc',
    '/api/operation-project-trust?threadId=thread-1&operationId=op-1&operationRevision=1&extra=1',
    '/api/operation-project-trust/status',
    '/api/operation-project-trust/status?threadId=thread-1&operationId=op-1&operationRevision=-1',
  ]) {
    const response = await app.inject({ url, headers });
    expect(response.statusCode).toBe(400);
  }
});

it('reports unknown prepared operations without caching', async () => {
  const { app, headers } = await serverTestApp('operation-project-trust-');
  for (const path of ['/api/operation-project-trust', '/api/operation-project-trust/status']) {
    const response = await app.inject({ url: `${path}?${target}`, headers });
    expect(response.statusCode).toBe(404);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json().error.code).toBe('NOT_FOUND');
  }
});

it('validates decision and revocation bodies and requires CSRF', async () => {
  const { app, headers } = await serverTestApp('operation-project-trust-');
  for (const [path, payload] of [
    ['/api/operation-project-trust/decisions', {}],
    ['/api/operation-project-trust/decisions', { threadId: 'thread-1', operationId: 'op-1', operationRevision: 1, reviewId: 'r1', expectedTrustRevision: 0, decision: 'bogus' }],
    ['/api/operation-project-trust/decisions', { threadId: 'thread-1', operationId: 'op-1', operationRevision: 1, reviewId: 'r1', expectedTrustRevision: 0, decision: 'trusted' }],
    ['/api/operation-project-trust/revocations', {}],
    ['/api/operation-project-trust/revocations', { threadId: 'thread-1', operationId: 'op-1', operationRevision: 1, trustId: 't1', expectedTrustRevision: 0 }],
  ] as const) {
    const response = await app.inject({ method: 'POST', url: path, headers, payload });
    expect(response.statusCode).toBe(400);
  }
  const noCsrf = { host: headers.host, cookie: headers.cookie };
  const unauthenticated = await app.inject({ method: 'POST', url: '/api/operation-project-trust/decisions', headers: noCsrf, payload: {} });
  expect(unauthenticated.statusCode).toBe(403);
  const declined = await app.inject({ method: 'POST', url: '/api/operation-project-trust/decisions', headers, payload: { threadId: 'thread-1', operationId: 'op-1', operationRevision: 1, reviewId: 'r1', expectedTrustRevision: 0, decision: 'declined' } });
  expect(declined.statusCode).toBe(400);
  expect(['PROJECT_TRUST_DISABLED', 'PROJECT_TRUST_REVIEW_STALE']).toContain(declined.json().error.code);
});
