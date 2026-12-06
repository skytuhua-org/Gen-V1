import Fastify, {type FastifyInstance} from 'fastify';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {z} from 'zod';
import { githubAuthCancelResponseSchema, githubAuthPollResponseSchema, githubDeviceFlowResponseSchema } from '../packages/contracts/github-auth.ts';
import {registerGitHubAuthRoutes} from '../apps/server/github-auth-routes.ts';
import type {GitHubAuth} from '../packages/workspace/github-auth.ts';

const apps: FastifyInstance[] = [];
afterEach(async () => { for (const app of apps.splice(0)) await app.close(); });

const flowId = '123e4567-e89b-42d3-a456-426614174000';

async function fixture() {
  const app = Fastify();
  apps.push(app);
  app.setErrorHandler((error, _request, reply) => {
    const malformed = error instanceof z.ZodError;
    return reply.code(malformed ? 400 : 500).send({error: {code: malformed ? 'INVALID_INPUT' : 'INTERNAL'}});
  });
  const auth = {
    start: vi.fn(async () => ({id: flowId, userCode: 'ABCD-EFGH', url: 'https://github.com/login/device', expiresAt: 1_800_000_000_000, interval: 5000})),
    poll: vi.fn(async () => ({status: 'pending' as const})),
    cancel: vi.fn(async () => ({status: 'cancelled' as const})),
  };
  registerGitHubAuthRoutes(app, auth as unknown as GitHubAuth);
  await app.ready();
  return {app, auth};
}

describe('github auth routes', () => {
  it('starts a device flow without storing cacheable data', async () => {
    const {app, auth} = await fixture();
    const response = await app.inject({method: 'POST', url: '/api/github/auth/start', payload: {}});
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(githubDeviceFlowResponseSchema.safeParse(response.json()).success).toBe(true);
    expect(response.json()).toMatchObject({id: flowId, userCode: 'ABCD-EFGH'});
    expect(auth.start).toHaveBeenCalledOnce();
  });

  it('rate-limits the sixth start within one minute', async () => {
    const {app, auth} = await fixture();
    for (let index = 0; index < 5; index++) {
      expect((await app.inject({method: 'POST', url: '/api/github/auth/start', payload: {}})).statusCode).toBe(200);
    }
    const limited = await app.inject({method: 'POST', url: '/api/github/auth/start', payload: {}});
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['cache-control']).toBe('no-store');
    expect(limited.json().error.code).toBe('RATE_LIMITED');
    expect(auth.start).toHaveBeenCalledTimes(5);
  });

  it('rejects malformed start bodies before spending a device-code grant', async () => {
    const {app, auth} = await fixture();
    for (const payload of [{extra: true}, {flowId}, []]) {
      const response = await app.inject({method: 'POST', url: '/api/github/auth/start', payload});
      expect(response.statusCode).toBe(400);
    }
    expect(auth.start).not.toHaveBeenCalled();
  });

  it('polls only a strict UUID flow id and passes the exact id through', async () => {
    const {app, auth} = await fixture();
    const response = await app.inject({method: 'POST', url: '/api/github/auth/poll', payload: {flowId}});
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(githubAuthPollResponseSchema.safeParse(response.json()).success).toBe(true);
    expect(response.json()).toEqual({status: 'pending'});
    expect(auth.poll).toHaveBeenCalledWith(flowId);
  });

  it('rejects malformed poll bodies without calling the auth service', async () => {
    const {app, auth} = await fixture();
    for (const payload of [{}, {flowId: 'not-a-uuid'}, {flowId, extra: true}, {flowId: flowId.toUpperCase() + '0'}]) {
      expect((await app.inject({method: 'POST', url: '/api/github/auth/poll', payload})).statusCode).toBe(400);
    }
    expect(auth.poll).not.toHaveBeenCalled();
  });

  it('cancels only a strict UUID flow id and passes the exact id through', async () => {
    const {app, auth} = await fixture();
    const response = await app.inject({method: 'POST', url: '/api/github/auth/cancel', payload: {flowId}});
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(githubAuthCancelResponseSchema.safeParse(response.json()).success).toBe(true);
    expect(response.json()).toEqual({status: 'cancelled'});
    expect(auth.cancel).toHaveBeenCalledWith(flowId);
  });

  it('rejects malformed cancel bodies without calling the auth service', async () => {
    const {app, auth} = await fixture();
    for (const payload of [{}, {flowId: 'not-a-uuid'}, {flowId, extra: true}]) {
      expect((await app.inject({method: 'POST', url: '/api/github/auth/cancel', payload})).statusCode).toBe(400);
    }
    expect(auth.cancel).not.toHaveBeenCalled();
  });
});
