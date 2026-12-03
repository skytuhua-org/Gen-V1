import { createHash } from 'node:crypto';
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PackageScreeningV1 } from '../packages/contracts/execution-profile.ts';
import type { AdvisoryDatabase } from '../packages/core/package-screening.ts';
import { createOsvAdvisoryDatabase, OSV_ADVISORY_ENDPOINT } from '../packages/plugins/osv-advisory.ts';
import { createStoreScreeningCache } from '../packages/plugins/screening-cache.ts';
import { installPluginPackage, readPluginIndex } from '../packages/plugins/installation.ts';

const identity = { name: 'example-plugin', version: '1.0.0', digest: 'a'.repeat(64) };
// This advisory snapshot must stay fresh relative to the test run: screening
// correctly treats a clean answer older than 24 hours as unavailable.
const responseDate = new Date().toUTCString();
const responseIso = new Date(responseDate).toISOString();

function response(body: unknown, init: { status?: number; date?: string | null } = {}) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (init.date !== null) headers.set('date', init.date ?? responseDate);
  return new Response(JSON.stringify(body), { status: init.status ?? 200, headers });
}

function screeningRecord(overrides: Partial<PackageScreeningV1>): PackageScreeningV1 {
  return {
    version: 1,
    screeningId: 'screen-test',
    pkg: { ...identity },
    source: { kind: 'registry', locator: 'current-db' },
    advisory: { database: 'osv.dev:npm:v1-query', asOf: '2026-12-02T03:00:00.000Z' },
    status: 'KNOWN_BAD',
    decision: 'DENY',
    reason: 'test',
    checkedAt: '2026-12-02T03:00:00.000Z',
    cacheAgeMs: 0,
    ...overrides,
  };
}

async function writePackageFixture(source: string, version = '1.0.0', id = identity.name) {
  await mkdir(source, { recursive: true });
  await mkdir(join(source, 'frontend'));
  await mkdir(join(source, 'host'));
  const files = {
    'plugin.json': JSON.stringify({
      id, name: 'Screening fixture', version,
      apiVersion: 1, compatibleGenVersions: '>=0.6.3 <0.7.0',
      frontendEntry: 'frontend/index.html', hostEntry: 'host/main.mjs',
    }),
    'frontend/index.html': '<p>Screening fixture</p>',
    'host/main.mjs': 'export default { activate() { throw Error("must not execute"); } };',
  };
  const sha = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
  const inventory = JSON.stringify({ version: 1, files: Object.entries(files).map(([path, bytes]) => ({
    path, bytes: Buffer.byteLength(bytes), sha256: sha(bytes),
  })) });
  for (const [path, bytes] of Object.entries(files)) await writeFile(join(source, path), bytes);
  await writeFile(join(source, 'plugin-files.json'), inventory);
  return { digest: sha(inventory), files };
}

describe('M03 OSV advisory composition', () => {
  it('sends only public npm name/version and maps a dated empty response to a neutral no-match', async () => {
    const calls: Array<{ url: unknown; init: RequestInit | undefined }> = [];
    const fetcher: typeof fetch = async (url, init) => {
      calls.push({ url, init });
      return response({});
    };
    const advisory = createOsvAdvisoryDatabase({ fetchImplementation: fetcher });
    await expect(advisory.query(identity)).resolves.toEqual({ status: 'NO_MATCH', asOf: responseIso });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(OSV_ADVISORY_ENDPOINT);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      package: { name: identity.name, ecosystem: 'npm' },
      version: identity.version,
    });
    expect(String(calls[0].init?.body)).not.toContain(identity.digest);
  });

  it('maps exact vulnerability ids to a known-bad match', async () => {
    const advisory = createOsvAdvisoryDatabase({
      fetchImplementation: async () => response({ vulns: [{ id: 'GHSA-test', extra: 'ignored' }] }),
    });
    await expect(advisory.query(identity)).resolves.toEqual({
      status: 'MATCH', advisoryIds: ['GHSA-test'], asOf: responseIso,
    });
  });

  it('fails unavailable on transport, non-2xx, malformed, missing-date and pre-aborted responses', async () => {
    const cases: Array<{ label: string; fetcher: typeof fetch; aborted?: boolean }> = [
      { label: 'transport', fetcher: async () => { throw new Error('offline'); } },
      { label: 'non-2xx', fetcher: async () => response({}, { status: 503 }) },
      { label: 'malformed', fetcher: async () => new Response('not-json', { headers: { date: responseDate } }) },
      { label: 'missing date', fetcher: async () => response({}, { date: null }) },
      { label: 'aborted', fetcher: async () => { throw new Error('must not fetch'); }, aborted: true },
    ];
    for (const row of cases) {
      const controller = new AbortController();
      if (row.aborted) controller.abort();
      const advisory = createOsvAdvisoryDatabase({ fetchImplementation: row.fetcher, signal: controller.signal });
      await expect(advisory.query(identity), row.label).resolves.toEqual({ status: 'UNAVAILABLE' });
    }
  });

  it('persists cache records in SQLite without replacing known-bad with an older clean write', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'screening-cache-'));
    const cache = createStoreScreeningCache(directory);
    try {
      const key = JSON.stringify([identity.name, identity.version, identity.digest]);
      const denied = screeningRecord({});
      cache.put(key, denied);
      cache.put(key, screeningRecord({
        status: 'NO_KNOWN_MATCH', decision: 'ALLOW',
        advisory: { database: 'osv.dev:npm:v1-query', asOf: '2026-12-02T02:59:00.000Z' },
      }));
      expect(cache.get(key)).toMatchObject({ status: 'KNOWN_BAD', decision: 'DENY' });
      cache.put(key, screeningRecord({
        status: 'NO_KNOWN_MATCH', decision: 'ALLOW',
        advisory: { database: 'osv.dev:npm:v1-query', asOf: '2026-12-02T03:01:00.000Z' },
      }));
      expect(cache.get(key)).toMatchObject({ status: 'NO_KNOWN_MATCH', decision: 'ALLOW' });
    } finally {
      cache.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects a package whose source bytes change during the asynchronous advisory lookup before index mutation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'screening-composition-'));
    try {
      const source = join(directory, 'source');
      const destination = join(directory, 'installed');
      const fixture = await writePackageFixture(source);
      let started!: () => void;
      let finish!: (result: Awaited<ReturnType<AdvisoryDatabase['query']>>) => void;
      const queryStarted = new Promise<void>(resolve => { started = resolve; });
      const pending = new Promise<Awaited<ReturnType<AdvisoryDatabase['query']>>>(resolve => { finish = resolve; });
      const advisory: AdvisoryDatabase = {
        database: 'osv.dev:npm:v1-query',
        query: () => { started(); return pending; },
      };
      const installed = installPluginPackage(source, destination, fixture.digest, '0.6.5', { screening: { advisory } });
      await queryStarted;
      await writeFile(join(source, 'host/main.mjs'), 'export default { activate() { return null; } };\n');
      finish({ status: 'NO_MATCH', asOf: responseIso });
      await expect(installed).rejects.toThrow(/integrity|changed/i);
      await expect(readPluginIndex(destination)).resolves.toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps an unavailable interrupted lookup before the index lock from mutating the prior installation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'screening-interrupt-'));
    try {
      const destination = join(directory, 'installed');
      const firstSource = join(directory, 'first-source');
      const first = await writePackageFixture(firstSource, '1.0.0', 'first-plugin');
      const allow: AdvisoryDatabase = {
        database: 'osv.dev:npm:v1-query',
        query: async () => ({ status: 'NO_MATCH', asOf: responseIso }),
      };
      await installPluginPackage(firstSource, destination, first.digest, '0.6.5', { screening: { advisory: allow } });
      const before = await readPluginIndex(destination);

      const secondSource = join(directory, 'second-source');
      const second = await writePackageFixture(secondSource, '1.0.0', 'second-plugin');
      let started!: () => void;
      let finish!: (result: Awaited<ReturnType<AdvisoryDatabase['query']>>) => void;
      const queryStarted = new Promise<void>(resolve => { started = resolve; });
      const pending = new Promise<Awaited<ReturnType<AdvisoryDatabase['query']>>>(resolve => { finish = resolve; });
      const interrupted: AdvisoryDatabase = {
        database: 'osv.dev:npm:v1-query',
        query: () => { started(); return pending; },
      };
      const attempt = installPluginPackage(secondSource, destination, second.digest, '0.6.5', { screening: { advisory: interrupted } });
      await queryStarted;

      expect(await readPluginIndex(destination)).toEqual(before);
      expect((await readdir(destination)).filter(entry => entry === '.registry-lock' || entry.startsWith('.install-') || entry.startsWith('.active-'))).toEqual([]);
      finish({ status: 'UNAVAILABLE' });
      await expect(attempt).rejects.toThrow(/denied activation/i);
      expect(await readPluginIndex(destination)).toEqual(before);
      expect(await readFile(join(destination, 'first-plugin', '1.0.0', 'plugin.json'), 'utf8')).toContain('first-plugin');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('recovers a promoted interrupted successor while preserving the prior package and index row', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'screening-crash-recovery-'));
    try {
      const destination = join(directory, 'installed');
      const firstSource = join(directory, 'first-source');
      const first = await writePackageFixture(firstSource, '1.0.0', 'first-plugin');
      const secondSource = join(directory, 'second-source');
      const second = await writePackageFixture(secondSource, '1.0.0', 'second-plugin');
      const allow: AdvisoryDatabase = {
        database: 'osv.dev:npm:v1-query',
        query: async () => ({ status: 'NO_MATCH', asOf: responseIso }),
      };
      await installPluginPackage(firstSource, destination, first.digest, '0.6.5', { screening: { advisory: allow } });
      const before = await readPluginIndex(destination);

      // Crash window: the successor's immutable version directory was promoted,
      // while its staging and index publication artifacts were abandoned before
      // active.json changed. Recovery may publish the verified successor, but
      // must not drop or rewrite the prior active package row.
      const promoted = join(destination, 'second-plugin', '1.0.0');
      await mkdir(join(destination, 'second-plugin'), { recursive: true });
      await cp(secondSource, promoted, { recursive: true });
      const orphan = '.install-' + crypto.randomUUID();
      const temporaryIndex = '.active-' + crypto.randomUUID() + '.json';
      await mkdir(join(destination, orphan));
      await writeFile(join(destination, orphan, 'partial.txt'), 'interrupted staging');
      await writeFile(join(destination, temporaryIndex), '{"version":1,"plugins":[]');

      await installPluginPackage(secondSource, destination, second.digest, '0.6.5', { screening: { advisory: allow } });
      expect(await readPluginIndex(destination)).toEqual([
        ...before,
        { id: 'second-plugin', version: '1.0.0', digest: second.digest },
      ]);
      expect(await readFile(join(destination, 'first-plugin', '1.0.0', 'plugin.json'), 'utf8')).toContain('first-plugin');
      expect(await readFile(join(destination, 'second-plugin', '1.0.0', 'plugin.json'), 'utf8')).toContain('second-plugin');
      const entries = await readdir(destination);
      expect(entries).not.toContain(orphan);
      expect(entries).not.toContain(temporaryIndex);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
