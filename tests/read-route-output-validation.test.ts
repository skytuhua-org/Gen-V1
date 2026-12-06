import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { registerConversationReadRoutes } from '../apps/server/conversation-read-routes.ts';
import { validatedResponse } from '../apps/server/response-validation.ts';
import { shellNavigationPageSchema } from '../packages/contracts/shell-read-models.ts';

const hash = 'a'.repeat(64);
const owner = { threadId: 'thread-1', title: 'Thread', projectId: null, projectName: null, epoch: 1, runId: null, status: 'ready', modelId: null };
const context = { authority: 'personal', owner, scopeKey: hash, revision: hash, sequence: 1, readOnly: true, archived: false, includeArchived: false, researchEligible: false, checkpoint: 'checkpoint' };
const message = { id: 'message-1', threadId: 'thread-1', role: 'user', createdAt: '2026-11-06T00:00:00.000Z', runId: null, revision: hash, content: 'hello', contentOffset: 0, contentLength: 5, nextContentCursor: null };
const responses = {
  context: () => context,
  history: () => ({ authority: 'personal', threadId: 'thread-1', scopeKey: hash, sequence: 1, messages: [message], nextCursor: null }),
  content: () => ({ authority: 'personal', threadId: 'thread-1', scopeKey: hash, sequence: 1, message }),
  updates: () => ({ authority: 'personal', threadId: 'thread-1', scopeKey: hash, fromSequence: 0, sequence: 1, owner: context, transcriptChanged: true, checkpoint: 'checkpoint' }),
};

async function appWith(reads: typeof responses) {
  const app = Fastify();
  registerConversationReadRoutes(app, { authority: 'personal', ...reads });
  await app.ready();
  return app;
}

it('serves canonical conversation read responses after host output validation', async () => {
  const app = await appWith(responses);
  try {
    expect((await app.inject({ url: '/api/conversations/thread-1?authority=personal' })).statusCode).toBe(200);
    expect((await app.inject({ url: `/api/conversations/thread-1/transcript?authority=personal&scopeKey=${hash}` })).statusCode).toBe(200);
    expect((await app.inject({ url: `/api/conversations/thread-1/content?authority=personal&scopeKey=${hash}&cursor=cursor` })).statusCode).toBe(200);
    expect((await app.inject({ url: `/api/conversations/thread-1/updates?authority=personal&scopeKey=${hash}&checkpoint=checkpoint` })).statusCode).toBe(200);
  } finally { await app.close(); }
});

it('rejects malformed or foreign conversation host evidence before serialization', async () => {
  const app = await appWith({ ...responses, context: () => ({ ...context, transcript: 'private transcript', owner: { ...owner, sessionPath: 'C:/private/session' } }) });
  try {
    const response = await app.inject({ url: '/api/conversations/thread-1?authority=personal' });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toMatch(/private transcript|private\/session/);
  } finally { await app.close(); }
});

it('fails closed when a shell read model response loses required public fields', () => {
  const page = { sequence: 1, total: 0, items: [], nextCursor: null, order: 'created-desc', stats: { pinned: 0, working: 0, waiting: 0, settled: 0, minOrder: 0, maxOrder: 0 } };
  expect(validatedResponse(shellNavigationPageSchema, page)).toEqual(page);
  expect(() => validatedResponse(shellNavigationPageSchema, { ...page, items: [{ id: 'corrupt' }] })).toThrowError('The host read model response is invalid.');
});
