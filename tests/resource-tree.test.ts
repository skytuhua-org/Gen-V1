import { expect, it } from 'vitest';
import { mkdirSync, writeFileSync, linkSync } from 'node:fs';
import { join } from 'node:path';
import type { Thread, ResourceGrant } from '../packages/contracts/index.ts';
import { serverTestApp } from './fixtures/server-test-app.ts';
it('lists one granted directory lazily, omits unsafe leaves and denies traversal', async () => {
  const { root: dir, service, app, headers } = await serverTestApp('harness-tree-', { removeRoot: true, csrf: false, storePath: root => join(root, 'state') });
  const root = join(dir, 'project'); mkdirSync(root);
  mkdirSync(join(root, 'src')); writeFileSync(join(root, 'readme.md'), 'visible'); writeFileSync(join(dir, 'private.txt'), 'private');
  linkSync(join(dir, 'private.txt'), join(root, 'alias.txt'));
  const thread = (await service.command({ id: 'thread-tree', type: 'thread.create', payload: {} })).result as Thread;
  const grant = (await service.command({ id: 'grant-tree', type: 'resource.grant', threadId: thread.id, payload: { path: root, kind: 'project' } })).result as ResourceGrant;
  const tree = await app.inject({ url: `/api/resources/${grant.id}/tree`, headers });
  expect(tree.statusCode).toBe(200); expect(tree.json()).toMatchObject({ path: '', truncated: false, entries: [{ name: 'src', path: 'src', kind: 'directory' }, { name: 'readme.md', path: 'readme.md', kind: 'file' }] });
  expect(tree.body).not.toContain('private'); expect(tree.body).not.toContain('alias');
  expect((await app.inject({ url: `/api/resources/${grant.id}/tree?path=src`, headers })).json().entries).toEqual([]);
  expect((await app.inject({ url: `/api/resources/${grant.id}/tree?path=..`, headers })).statusCode).toBe(403);
  expect((await app.inject({ url: `/api/resources/${grant.id}/tree` })).statusCode).toBe(403);
}, 15_000);
