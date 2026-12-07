import {describe, expect, it} from 'vitest';
import type {Message, Operation, Thread} from '../packages/contracts/index.ts';
import {serverTestApp} from './fixtures/server-test-app.ts';

async function fixture(messages = 4) {
  const {store, app, headers, host} = await serverTestApp('gen-thread-export-', {recover: true, removeRoot: 'guarded', csrf: false});
  const thread: Thread = {id: 'export-me', title: 'Export Demo!', projectName: 'Demo project', createdAt: '2026-11-06T00:00:00Z', updatedAt: '2026-11-06T00:00:00Z', epoch: 1, runId: null, status: 'ready', modelId: null, sessionPath: null};
  store.internal('fixture', thread.id, () => {
    store.put('thread', thread.id, thread.id, thread);
    store.put('thread', 'archived', 'archived', {...thread, id: 'archived'});
    store.put('archivedThread', 'archived', 'archived', true);
    for (let i = 0; i < messages; i++) store.put('message', `m-${i}`, thread.id, {id: `m-${i}`, threadId: thread.id, role: i % 3 === 2 ? 'assistant' : 'user', content: `Stored body ${i}`, createdAt: '2026-11-06T00:00:0' + (i % 10) + 'Z', runId: null});
    store.put('dataVersion', `plan:${thread.id}@1`, thread.id, {id: `plan:${thread.id}`, threadId: thread.id, revision: 1, value: {version: 1, title: 'The plan', steps: [{id: 's1', title: 'Step one', status: 'completed', requirements: []}], agents: []}, provenance: 'harness:plan', createdAt: '2026-11-06T00:00:00Z'});
    store.put('operation', 'op-1', thread.id, {id: 'op-1', threadId: thread.id, revision: 1, kind: 'bash', description: 'Ran tests', args: {}, resourceIds: [], preconditions: {}, status: 'succeeded', approved: true, createdAt: '2026-11-06T00:00:00Z'});
  });
  return {app, store, headers, host};
}
const path = '/api/threads/export-me/export.md';

describe('thread markdown export route', () => {
  it('serves the whole stored thread as Markdown with the required headers', async () => {
    const f = await fixture(350), sequence = f.store.sequence;
    const response = await f.app.inject({url: path, headers: f.headers});
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(String(response.headers['x-gen-export-filename'])).toMatch(/^export-demo-\d{4}-\d{2}-\d{2}\.md$/);
    const body = response.body;
    expect(body.startsWith('<!-- gen-v1-thread-export v1 -->\n# Export Demo!')).toBe(true);
    expect(body).toContain('Stored body 0');
    expect(body).toContain('Stored body 349');
    expect(body.indexOf('Stored body 0')).toBeLessThan(body.indexOf('Stored body 349'));
    expect(body).toContain('### Plan · revision 1 — The plan');
    expect(body).toContain('| Messages | 350 |');
    expect(f.store.sequence).toBe(sequence);
  });

  it('keeps auth, host and origin gates and marks failures no-store', async () => {
    const f = await fixture();
    for (const [headers, status] of [[f.host, 401], [{...f.headers, host: 'untrusted.invalid'}, 403], [{...f.headers, origin: 'https://untrusted.invalid'}, 403]] as const) {
      const response = await f.app.inject({url: path, headers});
      expect(response.statusCode).toBe(status);
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });

  it('rejects missing, archived and invalid thread ids as NOT_FOUND', async () => {
    const f = await fixture();
    for (const id of ['missing', 'archived', 'not..real', '..%2Fetc']) {
      const response = await f.app.inject({url: `/api/threads/${id}/export.md`, headers: f.headers});
      expect(response.statusCode, id).toBe(404);
      expect(response.json().error.code).toBe('NOT_FOUND');
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });

  it('exports canonical untitled artifacts accepted by the host', async () => {
    const f = await fixture(1);
    f.store.internal('fixture.untitled-artifact', 'export-me', () => f.store.put('artifact', 'artifact-empty-title', 'export-me', {id: 'artifact-empty-title', threadId: 'export-me', title: '', purpose: 'Untitled interface', kind: 'structured'}));
    const response = await f.app.inject({url: path, headers: f.headers});
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('### Artifact');
  });

  it('exports canonical rows whose owner exists only in SQL custody', async () => {
    const f = await fixture(1);
    const message = f.store.get<Message>('message', 'm-0')!;
    f.store.internal('fixture.omit-redundant-owners', 'export-me', () => {
      const { threadId: _messageThread, ...messageWithoutOwner } = message;
      const operation = f.store.get<Operation>('operation', 'op-1')!;
      const { threadId: _operationThread, ...operationWithoutOwner } = operation;
      f.store.put('message', 'm-0', 'export-me', messageWithoutOwner);
      f.store.put('operation', 'op-1', 'export-me', operationWithoutOwner);
    });
    const response = await f.app.inject({url: path, headers: f.headers});
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('Stored body 0');
    expect(response.body).toContain('Ran tests');
  });

  it('rejects contradictory redundant owner fields', async () => {
    const f = await fixture(1);
    const message = f.store.get<Message>('message', 'm-0')!;
    f.store.internal('fixture.contradictory-owner', 'export-me', () => f.store.put('message', 'm-0', 'export-me', { ...message, threadId: 'other-thread' }));
    const response = await f.app.inject({url: path, headers: f.headers});
    expect(response.statusCode).toBe(500);
  });

  it('fails closed when durable message evidence is malformed', async () => {
    const f = await fixture(1);
    const message = f.store.get<Message>('message', 'm-0')!;
    f.store.internal('fixture.corrupt-message', 'export-me', () => f.store.put('message', 'm-0', 'export-me', { ...message, content: null }));
    const response = await f.app.inject({url: path, headers: f.headers});
    expect(response.statusCode).toBe(500);
  });

  it('fails exports over the byte bound as EXPORT_TOO_LARGE', async () => {
    const f = await fixture();
    f.store.internal('big', 'export-me', () => f.store.put('message', 'huge', 'export-me', {id: 'huge', threadId: 'export-me', role: 'user', content: 'x'.repeat(33 * 1024 * 1024), createdAt: '2026-11-06T00:00:00Z', runId: null}));
    const response = await f.app.inject({url: path, headers: f.headers});
    expect(response.statusCode).toBe(413);
    expect(response.json().error.code).toBe('EXPORT_TOO_LARGE');
    expect(response.headers['cache-control']).toBe('no-store');
  });
});
