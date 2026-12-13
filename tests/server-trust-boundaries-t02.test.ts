import { describe, expect, it } from 'vitest';
import { readHostOptions } from '../apps/server/host.ts';
import { buildServer } from '../apps/server/server.ts';
import {
  messageContentIncludes,
  readArtifactAuthority,
  readArtifactVersionAuthority,
  type SearchWorkloadBudget,
  type ServerArtifactAuthority,
  type ServerArtifactVersionAuthority,
} from '../apps/server/server-durable-state.ts';
import { serverTestApp } from './fixtures/server-test-app.ts';

describe('server HTTP and durable trust boundaries (#3782 T02)', () => {
  it('rejects malformed launch tokens in readHostOptions and buildServer without echoing the secret', async () => {
    const badSecret = 'super-secret-not-hex-token-12345';
    let caught: unknown;
    try {
      readHostOptions({ HARNESS_DESKTOP_LAUNCH_TOKEN: badSecret });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('32 to 128 hexadecimal');
    expect((caught as Error).message).not.toContain(badSecret);

    const validToken = 'a'.repeat(64);
    expect(readHostOptions({ HARNESS_DESKTOP_LAUNCH_TOKEN: validToken }).launchToken).toBe(validToken);

    const { app, service } = await serverTestApp('harness-t02-token-', { authenticate: false, removeRoot: true });
    await expect(buildServer(service, { port: 4317, dev: false, launchToken: badSecret })).rejects.toThrow(/32 to 128 hexadecimal/i);
    await app.close();
  });

  it('rejects non-dev bootstrap without a launch token (503 LAUNCH_TOKEN_UNAVAILABLE)', async () => {
    const { app, service } = await serverTestApp('harness-t02-nondev-', { authenticate: false, removeRoot: true });
    const prodApp = await buildServer(service, { port: 4317, dev: false });
    const res = await prodApp.inject({ url: '/api/bootstrap', headers: { host: '127.0.0.1:4317' } });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('LAUNCH_TOKEN_UNAVAILABLE');
    await prodApp.close();
    await app.close();
  });

  it('validates /api/threads/:id/control-action bodies at the HTTP route boundary', async () => {
    const { app, store, headers } = await serverTestApp('harness-t02-control-', { removeRoot: true });
    store.internal('fixture.seed', null, () => {
      store.put('thread', 't-control', 't-control', {
        id: 't-control',
        title: 'Control',
        createdAt: '2026-12-13T00:00:00.000Z',
        updatedAt: '2026-12-13T00:00:00.000Z',
        status: 'ready',
        epoch: 0,
        runId: null,
        modelId: null,
        sessionPath: null,
      });
    });

    const arrayType = await app.inject({
      method: 'POST',
      url: '/api/threads/t-control/control-action',
      headers,
      payload: { action: 'TYPE', parameters: { text: ['password: hunter2'] } },
    });
    expect(arrayType.statusCode).toBe(400);
    expect(arrayType.json().error.code).toBe('INVALID_INPUT');

    const unknownAction = await app.inject({
      method: 'POST',
      url: '/api/threads/t-control/control-action',
      headers,
      payload: { action: 'SHELL', parameters: { command: 'rm -rf /' } },
    });
    expect(unknownAction.statusCode).toBe(400);
    expect(unknownAction.json().error.code).toBe('INVALID_INPUT');

    const badClick = await app.inject({
      method: 'POST',
      url: '/api/threads/t-control/control-action',
      headers,
      payload: { action: 'CLICK', parameters: { x: '10', y: 20 } },
    });
    expect(badClick.statusCode).toBe(400);
    expect(badClick.json().error.code).toBe('INVALID_INPUT');

    await app.close();
  });

  it('validates artifact widget/spec authority shapes and rejects malformed rows before use', async () => {
    const { app, store } = await serverTestApp('harness-t02-artifact-', { authenticate: false, removeRoot: true });
    store.internal('fixture.seed', null, () => {
      store.put('artifact', 'art-valid', 'thread-1', {
        id: 'art-valid',
        threadId: 'thread-1',
        revision: 1,
        lifecycle: 'active',
        widget: {
          hash: 'abc123',
          html: '<p>ok</p>',
          inputSchema: {},
          eventSchema: {},
          stateSchema: {},
          stateSchemaVersion: 1,
        },
        spec: null,
      });
      store.put('artifactVersion', 'art-valid@1', 'thread-1', {
        id: 'art-valid',
        threadId: 'thread-1',
        widget: {
          hash: 'abc123',
          html: '<p>ok</p>',
          inputSchema: {},
          eventSchema: {},
          stateSchema: {},
          stateSchemaVersion: 1,
        },
      });
      store.put('artifact', 'art-bad-widget', 'thread-1', {
        id: 'art-bad-widget',
        threadId: 'thread-1',
        revision: 1,
        widget: { html: 42 },
      });
      store.put('artifact', 'art-bad-spec', 'thread-1', {
        id: 'art-bad-spec',
        threadId: 'thread-1',
        revision: 1,
        spec: { root: 123, elements: 'invalid' },
      });
      store.put('artifactVersion', 'art-bad-ver@1', 'thread-1', {
        id: 'art-bad-ver',
        threadId: 'thread-1',
        widget: 'not-an-object',
      });
    });

    const validArtifact: ServerArtifactAuthority | null = readArtifactAuthority(store, 'art-valid');
    expect(validArtifact?.widget?.html).toBe('<p>ok</p>');
    const validVersion: ServerArtifactVersionAuthority | null = readArtifactVersionAuthority(store, 'art-valid', 1);
    expect(validVersion?.widget?.hash).toBe('abc123');

    expect(() => readArtifactAuthority(store, 'art-bad-widget')).toThrow(/Durable server read state is invalid/i);
    expect(() => readArtifactAuthority(store, 'art-bad-spec')).toThrow(/Durable server read state is invalid/i);
    expect(() => readArtifactVersionAuthority(store, 'art-bad-ver', 1)).toThrow(/Durable server read state is invalid/i);
    await app.close();
  });

  it('enforces search workload row/byte budgets', async () => {
    const { app, store } = await serverTestApp('harness-t02-search-', { authenticate: false, removeRoot: true });
    store.internal('fixture.seed', null, () => {
      store.put('thread', 't-search', 't-search', {
        id: 't-search',
        title: 'Search',
        createdAt: '2026-12-13T00:00:00.000Z',
        updatedAt: '2026-12-13T00:00:00.000Z',
        status: 'ready',
        epoch: 0,
        runId: null,
        modelId: null,
        sessionPath: null,
      });
      for (let i = 0; i < 5; i += 1) {
        store.put('message', `m-${i}`, 't-search', {
          id: `m-${i}`,
          threadId: 't-search',
          role: 'assistant',
          content: `hello world ${i}`,
          runId: null,
          createdAt: '2026-12-13T00:00:00.000Z',
        });
      }
    });

    const generous: SearchWorkloadBudget = { remainingRows: 10, remainingBytes: 100_000 };
    await expect(messageContentIncludes(store, 't-search', 'world 4', generous)).resolves.toBe(true);

    const tightRows: SearchWorkloadBudget = { remainingRows: 2, remainingBytes: 100_000 };
    await expect(messageContentIncludes(store, 't-search', 'world 4', tightRows)).rejects.toThrow(/workload budget/i);

    const tightBytes: SearchWorkloadBudget = { remainingRows: 10, remainingBytes: 10 };
    await expect(messageContentIncludes(store, 't-search', 'world 4', tightBytes)).rejects.toThrow(/workload budget/i);
    await app.close();
  });
});
