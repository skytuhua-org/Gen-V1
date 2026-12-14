import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HarnessError } from '../packages/contracts/index.ts';
import { Store } from '../packages/storage/store.ts';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 5 })));
});

async function openFixtureStore() {
  const root = await mkdtemp(join(tmpdir(), 'store-tx-ownership-'));
  roots.push(root);
  return new Store(join(root, 'state'));
}

async function listTsFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      files.push(...await listTsFiles(full));
    } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
      files.push(full);
    }
  }
  return files;
}

describe('Store SQLite transaction ownership (#3721)', () => {
  it('tracks read transactions, supports safe read nesting, and rejects nested writes without corrupting the outer read', async () => {
    const store = await openFixtureStore();
    try {
      store.internal('fixture.seed', 't1', () => {
        store.put('thread', 't1', 't1', { id: 't1', title: 'Initial' });
      });

      expect(store.inTransaction).toBe(false);
      expect(store.inReadTransaction).toBe(false);

      const result = store.readTransaction(() => {
        expect(store.inReadTransaction).toBe(true);
        expect(store.inTransaction).toBe(false);
        expect(store.db.isTransaction).toBe(true);

        // Nested readTransaction reuses the outer read snapshot cleanly.
        const nested = store.readTransaction(() => {
          expect(store.inReadTransaction).toBe(true);
          return store.get<{ id: string; title: string }>('thread', 't1');
        });

        // Attempting a write transaction inside a readTransaction must fail closed
        // without rolling back the enclosing read transaction.
        expect(() => store.internal('fixture.nestedWrite', 't1', () => {
          store.put('thread', 't1', 't1', { id: 't1', title: 'Mutated' });
        })).toThrow('Nested command transaction');
        expect(store.inReadTransaction).toBe(true);
        expect(store.db.isTransaction).toBe(true);

        return nested?.title;
      });

      expect(result).toBe('Initial');
      expect(store.inReadTransaction).toBe(false);
      expect(store.db.isTransaction).toBe(false);
      expect(store.get<{ title: string }>('thread', 't1')?.title).toBe('Initial');
    } finally {
      store.close();
    }
  });

  it('reuses an enclosing write transaction for nested readTransaction and runs after-commit callbacks outside the transaction', async () => {
    const store = await openFixtureStore();
    try {
      const listenerObservations: Array<{ inTx: boolean; inReadTx: boolean; isTx: boolean; title: string | undefined }> = [];
      store.subscribe(event => {
        if (event.type !== 'fixture.commit') return;
        const observedTitle = store.readTransaction(() => store.get<{ title: string }>('thread', 't1')?.title);
        listenerObservations.push({
          inTx: store.inTransaction,
          inReadTx: store.inReadTransaction,
          isTx: store.db.isTransaction,
          title: observedTitle,
        });
      });

      const observedInsideWrite = store.internal('fixture.commit', 't1', () => {
        store.put('thread', 't1', 't1', { id: 't1', title: 'Committed' });
        expect(store.inTransaction).toBe(true);
        return store.readTransaction(() => store.get<{ title: string }>('thread', 't1')?.title);
      });

      expect(observedInsideWrite).toBe('Committed');
      expect(listenerObservations).toEqual([{ inTx: false, inReadTx: false, isTx: false, title: 'Committed' }]);
    } finally {
      store.close();
    }
  });

  it('rolls back cleanly on thrown errors, rejects async readTransaction callbacks, and leaves no receipt on failed commands', async () => {
    const store = await openFixtureStore();
    try {
      expect(() => store.readTransaction(() => {
        throw new HarnessError('NOT_FOUND', 'Synthetic read failure');
      })).toThrowError(expect.objectContaining({ code: 'NOT_FOUND' }));
      expect(store.inReadTransaction).toBe(false);
      expect(store.db.isTransaction).toBe(false);

      expect(() => store.readTransaction((async () => 'nope') as unknown as () => string)).toThrow(
        'Async work cannot run in a SQLite transaction',
      );
      expect(store.inReadTransaction).toBe(false);
      expect(store.db.isTransaction).toBe(false);

      const failingCommand = { id: 'cmd-fail-1', type: 'thread.create', payload: {} } as unknown as Parameters<Store['command']>[0];
      expect(() => store.command(failingCommand, () => {
        store.put('thread', 't-fail', 't-fail', { id: 't-fail', title: 'Should rollback' });
        throw new HarnessError('INVALID_INPUT', 'abort command');
      })).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }));

      expect(store.inTransaction).toBe(false);
      expect(store.db.isTransaction).toBe(false);
      expect(store.get('thread', 't-fail')).toBeNull();
      expect(store.receipt(failingCommand)).toBeNull();
    } finally {
      store.close();
    }
  });

  it('enforces that no production module outside Store executes raw BEGIN/COMMIT/ROLLBACK on Store.db', async () => {
    const repoRoot = resolve(process.cwd());
    const rootsToScan = [join(repoRoot, 'packages'), join(repoRoot, 'apps')];
    const allowedOwners = new Set([
      'packages/storage/store.ts',
    ]);
    const violations: string[] = [];
    const rawStoreTx = /\.db\.exec\s*\(\s*['"`]\s*(BEGIN|COMMIT|ROLLBACK)\b/i;

    for (const dir of rootsToScan) {
      for (const file of await listTsFiles(dir)) {
        const rel = relative(repoRoot, file).replace(/\\/g, '/');
        if (allowedOwners.has(rel)) continue;
        const content = await readFile(file, 'utf8');
        if (rawStoreTx.test(content)) violations.push(rel);
      }
    }

    expect(violations).toEqual([]);
  });
});
