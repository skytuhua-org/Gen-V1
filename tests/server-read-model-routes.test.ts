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
