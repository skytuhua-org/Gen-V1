import { expect, it } from 'vitest';
import { serverTestApp } from './fixtures/server-test-app.ts';

it('validates the operation execution review target and 404s unknown operations', async () => {
  const { app, headers } = await serverTestApp('read-model-routes-');
  for (const url of [
    '/api/operation-execution-review',
    '/api/operation-execution-review?threadId=thread-1&operationId=op-1&operationRevision=0',
    '/api/operation-execution-review?threadId=thread-1&operationId=op-1&operationRevision=abc',
    '/api/operation-execution-review?threadId=thread-1&operationId=op-1&operationRevision=1&extra=1',
  ]) {
    const response = await app.inject({ url, headers });
    expect(response.statusCode).toBe(400);
  }
  const missing = await app.inject({ url: '/api/operation-execution-review?threadId=thread-1&operationId=op-1&operationRevision=1', headers });
  expect(missing.statusCode).toBe(404);
  expect(missing.headers['cache-control']).toBe('no-store');
  expect(missing.json().error.code).toBe('NOT_FOUND');
});

it('serves integration secret reference status without caching and rejects query keys', async () => {
  const { app, headers } = await serverTestApp('read-model-routes-');
  const response = await app.inject({ url: '/api/integrations/secret-references', headers });
  expect([200, 400]).toContain(response.statusCode);
  expect(response.headers['cache-control']).toBe('no-store');
  if (response.statusCode === 400) expect(response.json().error.code).toBe('INTEGRATION_UNAVAILABLE');
  const extra = await app.inject({ url: '/api/integrations/secret-references?x=1', headers });
  expect(extra.statusCode).toBe(400);
});
