import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Store } from '../packages/storage/store.ts';
import { checkedDurableState, durableStateRow, durableStateRows, parseDurableStateJson } from '../packages/storage/durable-rows.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'gen-durable-rows-'));
  const store = new Store(join(root, 'data'));
  cleanups.push(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  return store;
}
const invalid = (): never => { throw new Error('invalid durable fixture'); };

it('reads SQL custody and parsed row bodies without changing ordering semantics', async () => {
  const store = await fixture();
  store.internal('fixture', null, () => {
    store.put('evidence', 'b', 'thread-b', { n: 2 });
    store.put('evidence', 'a', null, { n: 1 });
  });
  expect(durableStateRow(store, 'evidence', 'b', invalid)).toEqual({ threadId: 'thread-b', value: { n: 2 } });
  expect(durableStateRow(store, 'evidence', 'missing', invalid)).toBeNull();
  expect(durableStateRows(store, 'evidence', invalid).map(row => row.id)).toEqual(['b', 'a']);
  expect(durableStateRows(store, 'evidence', invalid, { orderBy: 'id' }).map(row => row.id)).toEqual(['a', 'b']);
  expect(durableStateRows(store, 'evidence', invalid, { threadId: 'thread-b' })).toEqual([{ id: 'b', threadId: 'thread-b', value: { n: 2 } }]);
});

it('fails closed through the caller invalid hook for malformed JSON or schema drift', async () => {
  const store = await fixture();
  store.internal('fixture', null, () => store.put('evidence', 'bad', null, { n: 1 }));
  store.db.prepare('UPDATE entities SET body=? WHERE kind=? AND id=?').run('{bad', 'evidence', 'bad');
  expect(() => durableStateRow(store, 'evidence', 'bad', invalid)).toThrow('invalid durable fixture');
  expect(() => parseDurableStateJson('{bad', invalid)).toThrow('invalid durable fixture');
  expect(() => checkedDurableState(z.strictObject({ n: z.number() }), { n: '1' }, invalid)).toThrow('invalid durable fixture');
  expect(checkedDurableState(z.strictObject({ n: z.number() }), { n: 1 }, invalid)).toEqual({ n: 1 });
});
