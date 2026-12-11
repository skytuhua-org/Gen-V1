import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PackageScreeningV1 } from '../packages/contracts/execution-profile.ts';
import { createOsvAdvisoryDatabase } from '../packages/plugins/osv-advisory.ts';
import { createStoreScreeningCache } from '../packages/plugins/screening-cache.ts';
import { PluginScreeningExceptionAuthority } from '../packages/plugins/screening-exception.ts';
import { Store } from '../packages/storage/store.ts';
import { testEffectAuthenticator } from './fixtures/effect-authenticator.ts';

const identity = { name: 'example-plugin', version: '1.0.0', digest: 'a'.repeat(64) };
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function trackedRoot(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(async () => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  return root;
}

function screeningRecord(): PackageScreeningV1 {
  return {
    version: 1,
    screeningId: 'screen-custody-test',
    pkg: { ...identity },
    source: { kind: 'registry', locator: 'osv.dev:npm:v1-query' },
    advisory: { database: 'osv.dev:npm:v1-query', asOf: new Date().toISOString() },
    status: 'KNOWN_BAD',
    decision: 'DENY',
    reason: 'custody fixture',
    checkedAt: new Date().toISOString(),
    cacheAgeMs: 0,
  };
}

describe('package screening evidence custody', () => {
  it('uses fixed-host transport hygiene and cancels oversized OSV bodies', async () => {
    const calls: Array<RequestInit | undefined> = [];
    const ok = createOsvAdvisoryDatabase({
      fetchImplementation: async (_url, init) => {
        calls.push(init);
        return new Response('{}', { headers: { date: new Date().toUTCString() } });
      },
    });
    await expect(ok.query(identity)).resolves.toMatchObject({ status: 'NO_MATCH' });
    expect(calls[0]).toMatchObject({ redirect: 'error', credentials: 'omit' });

    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(1025)); },
      cancel() { cancelled = true; },
    });
    const oversized = createOsvAdvisoryDatabase({
      maxResponseBytes: 1024,
      fetchImplementation: async () => new Response(body, { headers: { date: new Date().toUTCString() } }),
    });
    await expect(oversized.query(identity)).resolves.toEqual({ status: 'UNAVAILABLE' });
    expect(cancelled).toBe(true);
  });

  it('fails closed when a global screening cache row is rewritten into thread custody', async () => {
    const directory = await trackedRoot('screening-cache-custody-');
    const cache = createStoreScreeningCache(directory);
    cleanups.push(() => cache.close());
    const key = JSON.stringify([identity.name, identity.version, identity.digest]);
    cache.put(key, screeningRecord());

    const direct = new Store(directory);
    cleanups.push(() => direct.close());
    direct.db.prepare("UPDATE entities SET thread_id='foreign-thread' WHERE kind='packageScreening' AND id=?").run(key);

    expect(() => cache.get(key)).toThrowError(expect.objectContaining({ code: 'SCREENING_STORE_INVALID' }));
    expect(() => cache.put(key, screeningRecord())).toThrowError(expect.objectContaining({ code: 'SCREENING_STORE_INVALID' }));
  });

  it('fails closed when exception grant or audit custody contradicts global authority evidence', async () => {
    const root = await trackedRoot('screening-exception-custody-');
    const store = new Store(join(root, 'store'));
    cleanups.push(() => store.close());
    const authority = new PluginScreeningExceptionAuthority(store, testEffectAuthenticator());
    const grant = authority.issueException({
      pkg: identity,
      advisory: { database: 'offline-db', asOf: null, unavailableReason: 'offline-db transport unavailable' },
      operator: { actor: 'local-operator', account: 'fixture-account', reason: 'Approved offline validation window.' },
    });

    store.db.prepare("UPDATE entities SET thread_id='foreign-thread' WHERE kind='pluginScreeningExceptionGrant' AND id=?").run(grant.grantId);
    expect(() => authority.verifyException(grant.grantId, identity)).toThrowError(/custody is invalid/i);

    store.db.prepare("UPDATE entities SET thread_id=NULL WHERE kind='pluginScreeningExceptionGrant' AND id=?").run(grant.grantId);
    store.db.prepare("UPDATE entities SET thread_id='foreign-thread' WHERE kind='pluginScreeningExceptionAudit'").run();
    expect(() => authority.audits()).toThrowError(/custody is invalid/i);
  });
});
