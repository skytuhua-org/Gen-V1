import { expect, it } from 'vitest';
import { serverTestApp } from './fixtures/server-test-app.ts';

async function fixture() {
  const {store, app, headers} = await serverTestApp('attention-inventory-');
  return { store, app, headers };
}

it('serves the personal agent inventory and validates paging and scope', async () => {
  const { app, headers } = await fixture();
  const inventory = await app.inject({ url: '/api/agents', headers });
  expect(inventory.statusCode).toBe(200);
  expect(inventory.headers['cache-control']).toBe('no-store');
  for (const url of ['/api/agents?limit=0', '/api/agents?limit=101', '/api/agents?status=not-a-status', '/api/agents/history', '/api/agents/updates?scopeKey=all'])
    expect((await app.inject({ url, headers })).statusCode).toBe(400);
});

it('accepts the issued scope key and rejects a forged one on updates', async () => {
  const { app, headers } = await fixture();
  const page = (await app.inject({ url: '/api/agents', headers })).json() as { scopeKey: string; sequence: number };
  const updates = await app.inject({ url: `/api/agents/updates?scopeKey=${encodeURIComponent(page.scopeKey)}&after=${page.sequence}`, headers });
  expect(updates.statusCode).toBe(200);
  expect(updates.json()).toMatchObject({ authority: 'personal', scopeKey: page.scopeKey });
  const forged = await app.inject({ url: '/api/agents/updates?scopeKey=forged&after=0', headers });
  expect(forged.statusCode).toBe(400);
  expect(forged.json().error.code).toBe('INVALID_SCOPE');
});
