import {expect, it} from 'vitest';
import {Store} from '../packages/storage/store.ts';
import {serverTestApp} from './fixtures/server-test-app.ts';

it('rejects retired research commands without writing records or replaying old receipts', async () => {
  const command = (id: string, type: string, payload: Record<string, unknown>) => ({id, type: 'research.' + type, threadId: 'thread-a', payload: {authority: {kind: 'personal'}, threadId: 'thread-a', projectId: 'project-a', ...payload}});
  const { app, service, headers, store } = await serverTestApp('research-http-', { removeRoot: 'guarded' });
  const stamp = '2026-01-01T00:00:00Z';
  store.internal('fixture', 'thread-a', () => store.put('thread', 'thread-a', 'thread-a', {
    id: 'thread-a', projectId: 'project-a', title: 'Research', projectName: 'Project A', status: 'ready',
    createdAt: stamp, updatedAt: stamp, epoch: 0, runId: null, modelId: null, sessionPath: null,
  }));
  const c = command('capture', 'source.capture', {sourceId: 'source-a', expectedRevision: 0, title: 'Source A', input: {kind: 'text', text: 'abc'}}), seq = store.sequence;
  await expect(service.command(c)).rejects.toMatchObject({code: 'UNKNOWN_COMMAND'});
  for (const type of ['source.bookmark', 'document.save']) {
    await expect(service.command(command('retired-' + type, type, {}))).rejects.toMatchObject({code: 'UNKNOWN_COMMAND'});
  }
  expect(store.sequence).toBe(seq);
  expect(store.all('researchSource')).toEqual([]);
  store.command(c, () => ({sourceId: 'old', revision: 1}));
  await expect(service.command(c)).rejects.toMatchObject({code: 'UNKNOWN_COMMAND'});

  expect((await app.inject({method: 'POST', url: '/api/research/commands', headers, payload: c})).statusCode).toBe(404);
  expect((await app.inject({method: 'POST', url: '/api/commands', headers, payload: c})).statusCode).not.toBe(200);
});

it('opens old profiles without interpreting or rewriting retired entity rows', async () => {
  const kinds = ['researchSource', 'researchDocument', 'codeIntelligenceObservation', 'codeIntelligencePreviewOperation',
    'toolProgram', 'toolProgramPrivate', 'toolProgramRequest', 'programToolDisclosure', 'programJournal', 'nestedCall', 'pythonKernel', 'privateToolResult', 'privateToolResultAccess'];
  const body = '{ "legacy": true, "revision": 1 }';
  const {store} = await serverTestApp('legacy-entities-', {
    removeRoot: 'guarded', recover: true,
    storePath(root) {
      const old = new Store(root);
      try {
        const insert = old.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)');
        for (const kind of kinds) insert.run(kind, 'old', 'thread-a', body);
      } finally { old.close(); }
      return root;
    },
  });
  const row = store.db.prepare("SELECT thread_id,body FROM entities WHERE kind=? AND id='old'");
  for (const kind of kinds) expect(row.get(kind), kind).toEqual({thread_id: 'thread-a', body});
});
