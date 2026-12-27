import { expect, it } from 'vitest';
import { attentionEnvelopeSchema } from '../packages/contracts/attention.ts';
import { serverTestApp } from './fixtures/server-test-app.ts';

async function fixture() {
  const {store, app, headers} = await serverTestApp('attention-inventory-');
  return { store, app, headers };
}

it('serves the attention inbox without caching and rejects malformed commands', async () => {
  const { app, headers } = await fixture();
  const inbox = await app.inject({ url: '/api/attention', headers });
  expect(inbox.statusCode).toBe(200);
  expect(inbox.headers['cache-control']).toBe('no-store');
  expect(attentionEnvelopeSchema.safeParse(inbox.json()).success).toBe(true);
  expect(await app.inject({ method: 'POST', url: '/api/attention/event-1/commands', headers, payload: { id: 'c1', type: 'explode' } })).toMatchObject({ statusCode: 400 });
});

it('returns 404 for commands on unknown attention items', async () => {
  const { app, headers } = await fixture();
  const response = await app.inject({ method: 'POST', url: '/api/attention/no-such-event/commands', headers, payload: { id: 'c1', type: 'read' } });
  expect(response.statusCode).toBe(404);
  expect(response.json().error.code).toBe('NOT_FOUND');
});
