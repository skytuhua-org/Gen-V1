import Fastify from 'fastify';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { HarnessError } from '../packages/contracts/index.ts';
import type { Service } from '../packages/core/service.ts';
import { resetNetworkProxyTransport } from '../packages/core/network-proxy-transport.ts';
import { registerNetworkProxyRoutes } from '../apps/server/network-proxy-routes.ts';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  resetNetworkProxyTransport();
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'gen-network-proxy-routes-'));
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) return reply.code(400).send({ error: { code: 'INVALID_INPUT', message: 'Command envelope is invalid.' } });
    if (error instanceof HarnessError) return reply.code(400).send({ error: { code: error.code, message: error.message } });
    return reply.code(500).send({ error: { code: 'HOST_ERROR', message: 'The host could not complete the request.' } });
  });
  registerNetworkProxyRoutes(app, { store: { dataDir: root } } as Service);
  cleanup.push(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return { app };
}

const put = (app: Awaited<ReturnType<typeof fixture>>['app'], payload: object) =>
  app.inject({ method: 'PUT', url: '/api/network-proxy', payload });
const del = (app: Awaited<ReturnType<typeof fixture>>['app'], payload: object) =>
  app.inject({ method: 'DELETE', url: '/api/network-proxy', payload });

describe('network proxy routes', () => {
  it('returns the initial public state without caching', async () => {
    const { app } = await fixture();
    const response = await app.inject({ url: '/api/network-proxy' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({ revision: 0, url: null, bypass: [], hasCredentials: false });
    expect(response.json().mandatoryBypass).toContain('localhost');
    expect(typeof response.json().secretStorageAvailable).toBe('boolean');
  });

  it('saves canonicalized public settings, rereads them, and deletes them by revision', async () => {
    const { app } = await fixture();
    const saved = await put(app, { baseRevision: 0, url: 'http://PROXY.corp:8080', bypass: [' CORP.local ', '.Internal.Corp:8443', 'corp.local'] });
    expect(saved.statusCode).toBe(200);
    expect(saved.headers['cache-control']).toBe('no-store');
    expect(saved.json()).toMatchObject({
      revision: 1,
      url: 'http://proxy.corp:8080',
      bypass: ['.internal.corp:8443', 'corp.local'],
      hasCredentials: false,
    });
    expect(saved.body).not.toContain('PROXY.corp');

    const reread = await app.inject({ url: '/api/network-proxy' });
    expect(reread.statusCode).toBe(200);
    expect(reread.json()).toMatchObject({ revision: 1, url: 'http://proxy.corp:8080', bypass: ['.internal.corp:8443', 'corp.local'] });

    const removed = await del(app, { baseRevision: 1 });
    expect(removed.statusCode).toBe(200);
    expect(removed.headers['cache-control']).toBe('no-store');
    expect(removed.json()).toMatchObject({ revision: 2, url: null, bypass: [], hasCredentials: false });
  });

  it('rejects malformed save and delete envelopes before mutation', async () => {
    const { app } = await fixture();
    for (const payload of [
      {},
      { baseRevision: -1, url: null },
      { baseRevision: '0', url: null },
      { baseRevision: 0 },
      { baseRevision: 0, url: null, extra: true },
      { baseRevision: 0, url: 'x'.repeat(4097) },
      { baseRevision: 0, url: null, bypass: Array.from({ length: 65 }, () => 'x') },
      { baseRevision: 0, url: null, bypass: ['x'.repeat(201)] },
      { baseRevision: 0, url: null, clearCredentials: false },
    ]) {
      const response = await put(app, payload);
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      expect(response.json().error.code).toBe('INVALID_INPUT');
    }
    for (const payload of [{}, { baseRevision: -1 }, { baseRevision: '0' }, { baseRevision: 0, extra: true }]) {
      const response = await del(app, payload);
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      expect(response.json().error.code).toBe('INVALID_INPUT');
    }
    const state = await app.inject({ url: '/api/network-proxy' });
    expect(state.json()).toMatchObject({ revision: 0, url: null, bypass: [] });
  });

  it('returns semantic proxy validation errors without mutating state', async () => {
    const { app } = await fixture();
    for (const payload of [
      { baseRevision: 0, url: 'socks5://proxy.corp:1080' },
      { baseRevision: 0, url: 'http://proxy.corp:8080/path' },
      { baseRevision: 0, url: 'http://proxy.corp:70000' },
      { baseRevision: 0, url: 'http://proxy.corp:8080', bypass: ['*.corp'] },
      { baseRevision: 0, url: 'http://proxy.corp:8080', bypass: ['10.0.0.999'] },
    ]) {
      const response = await put(app, payload);
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      expect(response.json().error.code).toBe('NETWORK_PROXY_INVALID');
    }
    const state = await app.inject({ url: '/api/network-proxy' });
    expect(state.json()).toMatchObject({ revision: 0, url: null, bypass: [] });
  });

  it('rejects stale save and delete revisions while preserving the current state', async () => {
    const { app } = await fixture();
    const saved = await put(app, { baseRevision: 0, url: 'http://proxy.corp:8080', bypass: ['exact.corp'] });
    expect(saved.statusCode).toBe(200);

    const staleSave = await put(app, { baseRevision: 0, url: 'http://other.corp:8080', bypass: [] });
    expect(staleSave.statusCode).toBe(400);
    expect(staleSave.json().error.code).toBe('NETWORK_PROXY_CHANGED');
    const staleDelete = await del(app, { baseRevision: 0 });
    expect(staleDelete.statusCode).toBe(400);
    expect(staleDelete.json().error.code).toBe('NETWORK_PROXY_CHANGED');

    const state = await app.inject({ url: '/api/network-proxy' });
    expect(state.json()).toMatchObject({ revision: 1, url: 'http://proxy.corp:8080', bypass: ['exact.corp'] });
    const removed = await del(app, { baseRevision: 1 });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toMatchObject({ revision: 2, url: null });
  });
});
