import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../packages/storage/store.ts';
import { SourceWorkbench } from '../packages/core/source-workbench.ts';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'workbench-json-')), store = new Store(join(root, 'profile'));
  cleanup.push(() => { if (store.db.isOpen) store.close(); rmSync(root, { recursive: true, force: true }); });
  const stamp = '2026-12-04T00:00:00.000Z';
  store.internal('fixture.thread', 'thread', () => store.put('thread', 'thread', 'thread', {
    id: 'thread', title: 'Thread', projectName: null, createdAt: stamp, updatedAt: stamp, status: 'ready', epoch: 0,
    runId: null, modelId: null, sessionPath: null, projectId: null, workspaceId: null,
  }));
  return { store, workbench: new SourceWorkbench(store) };
}

it.each(['{malformed', 'null'])('rejects invalid queued-input JSON before source input projection: %s', async body => {
  const f = fixture();
  f.store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('outbox', 'input-1', 'thread', body);
  await expect(f.workbench.inputs('thread')).rejects.toMatchObject({ code: 'SOURCE_WORKBENCH_STORE_INVALID' });
});

it.each(['{malformed', 'null'])('rejects invalid source-capture JSON before account custody admission: %s', body => {
  const f = fixture();
  f.store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('sourceCapture', 'capture-1', 'thread', body);
  expect(() => f.workbench.prepareInitialAccountBinding('thread', 'input-1', 'account')).toThrow(expect.objectContaining({ code: 'SOURCE_WORKBENCH_STORE_INVALID' }));
});
