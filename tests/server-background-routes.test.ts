import { expect, it } from 'vitest';
import { backgroundOutputPageResponseSchema, backgroundViewResponseSchema } from '../packages/contracts/background-work.ts';
import { serverTestApp } from './fixtures/server-test-app.ts';

async function fixture() {
  const {store, app, headers} = await serverTestApp('background-routes-');
  const seed = () => store.internal('test.background.seeded', 'thread-1', () => {
    const stamp = '2026-11-20T00:00:00.000Z', owner = { threadId: 'thread-1', runId: null, epoch: 1, projectId: null, workspaceId: null, accountBinding: null };
    store.put('thread', 'thread-1', 'thread-1', { id: 'thread-1', kind: 'main', projectId: null, workspaceId: null, accountId: null, sideParentId: null });
    store.put('backgroundWork', 'work-1', 'thread-1', {
      workId: 'work-1', owner, kind: 'COMMAND', effectId: null, processIdentity: null, lifetime: 'RUN', state: 'SETTLED', outcome: 'SUCCEEDED', blockedReason: null,
      leaseGeneration: 0, leaseExpiresAtMs: null, deadlineMs: 1_000, outputRef: null, title: 'Work', command: null, profileId: null, intakeId: null, projectId: null,
      idleProfileId: null, parentThreadId: null, advisory: false, invalidated: false, startedAtMs: null, settledAtMs: 1_000, lastRunAtMs: null, error: null,
      createdAt: stamp, updatedAt: stamp, history: [{ from: null, to: 'SETTLED', at: stamp }],
    });
    store.put('backgroundOutput', 'work-1', null, { workId: 'work-1', output: 'line-one\nline-two\n', start: 0, updatedAt: stamp });
  });
  return { app, headers, seed };
}

it('serves the background drawer without caching and validates the thread filter', async () => {
  const { app, headers } = await fixture();
  const drawer = await app.inject({ url: '/api/background', headers });
  expect(drawer.statusCode).toBe(200);
  expect(drawer.headers['cache-control']).toBe('no-store');
  expect(backgroundViewResponseSchema.safeParse(drawer.json()).success).toBe(true);
  for (const key of ['works', 'schedules', 'humanSteps', 'idleOptIns', 'intake', 'closeSummary', 'sequence'])
    expect(drawer.json()).toHaveProperty(key);
  const oversized = await app.inject({ url: `/api/background?threadId=${'x'.repeat(201)}`, headers });
  expect(oversized.statusCode).toBe(400);
});

it('reads owned work output with cursor paging and fences other owners', async () => {
  const { app, headers, seed } = await fixture();
  for (const url of [
    '/api/background/work/work-1/output',
    '/api/background/work/work-1/output?threadId=thread-1&cursor=abc',
    '/api/background/work/work-1/output?threadId=thread-1&cursor=-1',
  ]) {
    const response = await app.inject({ url, headers });
    expect(response.statusCode).toBe(400);
  }
  const missing = await app.inject({ url: '/api/background/work/no-such-work/output?threadId=thread-1', headers });
  expect(missing.statusCode).toBe(404);
  seed();
  const drawer = await app.inject({ url: '/api/background?threadId=thread-1', headers });
  expect(backgroundViewResponseSchema.safeParse(drawer.json()).success).toBe(true);
  expect(drawer.json().works[0]).not.toHaveProperty('effectId');
  expect(drawer.json().works[0]).not.toHaveProperty('history');
  const denied = await app.inject({ url: '/api/background/work/work-1/output?threadId=other-thread', headers });
  expect(denied.statusCode).toBe(403);
  expect(denied.json().error.code).toBe('CAPABILITY_DENIED');
  const page = await app.inject({ url: '/api/background/work/work-1/output?threadId=thread-1', headers });
  expect(page.statusCode).toBe(200);
  expect(page.headers['cache-control']).toBe('no-store');
  expect(page.json()).toMatchObject({ workId: 'work-1', output: 'line-one\nline-two\n', start: 0 });
  const tail = await app.inject({ url: `/api/background/work/work-1/output?threadId=thread-1&cursor=${page.json().cursor}`, headers });
  expect(backgroundOutputPageResponseSchema.safeParse(tail.json()).success).toBe(true);
  expect(tail.json()).toMatchObject({ output: '', truncated: false });
});
