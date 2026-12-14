import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../packages/core/hash.ts';
import { initializeEffectKey } from '../packages/core/host-effect-authenticator.ts';
import { HOST_FLAG_REGISTRY, hostFlagEnabled } from '../packages/core/host-flags.ts';
import { screenPackage, type AdvisoryDatabase } from '../packages/core/package-screening.ts';
import {
  installPluginPackage,
  readPluginIndex,
  removePlugin,
  validatePluginPackage,
} from '../packages/plugins/installation.ts';
import { createOsvAdvisoryDatabase } from '../packages/plugins/osv-advisory.ts';
import { createStoreScreeningCache } from '../packages/plugins/screening-cache.ts';
import { PluginScreeningExceptionAuthority } from '../packages/plugins/screening-exception.ts';
import { Store } from '../packages/storage/store.ts';
import { testEffectAuthenticator } from './fixtures/effect-authenticator.ts';

const operator = {
  actor: 'local-operator',
  account: 'fixture-account',
  reason: 'Approved offline lifecycle verification window.',
};
const unavailableAdvisory: AdvisoryDatabase = {
  database: 'osv.dev:npm:v1-query',
  query: async () => ({ status: 'UNAVAILABLE' }),
};

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function trackedRoot(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(async () => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  return root;
}

async function writePackageFixture(source: string, version = '1.0.0', id = 'example-plugin') {
  await mkdir(join(source, 'frontend'), { recursive: true });
  await mkdir(join(source, 'host'), { recursive: true });
  const files = {
    'plugin.json': JSON.stringify({
      id,
      name: `Lifecycle fixture ${id}@${version}`,
      version,
      apiVersion: 1,
      compatibleGenVersions: '>=0.6.3 <0.7.0',
      frontendEntry: 'frontend/index.html',
      hostEntry: 'host/main.mjs',
    }),
    'frontend/index.html': `<p>${id}@${version}</p>`,
    'host/main.mjs': 'export default { activate() { throw Error("must not execute"); } };',
  };
  const inventory = JSON.stringify({
    version: 1,
    files: Object.entries(files).map(([path, bytes]) => ({
      path,
      bytes: Buffer.byteLength(bytes),
      sha256: sha256Hex(bytes),
    })),
  });
  for (const [path, bytes] of Object.entries(files)) await writeFile(join(source, path), bytes);
  await writeFile(join(source, 'plugin-files.json'), inventory);
  const digest = sha256Hex(inventory);
  return { source, digest, pkg: { name: id, version, digest } };
}

function osvResponse(body: unknown, date = new Date().toUTCString(), status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', date },
  });
}

function orphanEntries(entries: string[]) {
  return entries.filter(
    entry => entry === '.registry-lock' || entry.startsWith('.install-') || entry.startsWith('.active-'),
  );
}

describe('M03 T05 production and exception activation lifecycle', () => {
  it('exercises real CLI production install, SQLite cache persistence, known-bad denial and default-off host flag', async () => {
    expect(HOST_FLAG_REGISTRY['security.executionProfilesV1'].default).toBe(false);
    expect(hostFlagEnabled('security.executionProfilesV1', {})).toBe(false);

    const root = await trackedRoot('gen-t05-cli-prod-');
    const v1 = await writePackageFixture(join(root, 'src-v1'), '1.0.0', 'example-plugin');
    const v2 = await writePackageFixture(join(root, 'src-v2'), '2.0.0', 'example-plugin');
    const pluginDir = join(root, 'plugins');
    const cacheDir = join(root, 'cache');
    const preload = join(root, 'mock-osv.mjs');
    await writeFile(
      preload,
      [
        'globalThis.fetch = async (_url, init) => {',
        '  const req = JSON.parse(String(init?.body ?? "{}"));',
        '  const headers = { "content-type": "application/json", date: new Date().toUTCString() };',
        '  if (req.version === "2.0.0") return new Response(JSON.stringify({ vulns: [{ id: "GHSA-t05-bad" }] }), { status: 200, headers });',
        '  return new Response("{}", { status: 200, headers });',
        '};',
        '',
      ].join('\n'),
    );

    const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    const script = fileURLToPath(new URL('../scripts/plugin.ts', import.meta.url));
    const env = {
      ...process.env,
      HARNESS_PLUGIN_DIR: pluginDir,
      HARNESS_PLUGIN_SCREENING_CACHE_DIR: cacheDir,
      HARNESS_FLAG_SECURITY_EXECUTION_PROFILES_V1: '1',
    };
    const run = (args: string[]) =>
      spawnSync(process.execPath, ['--import', loader, '--import', pathToFileURL(preload).href, script, ...args], {
        cwd: join(import.meta.dirname, '..'),
        env,
        encoding: 'utf8',
        windowsHide: true,
      });

    const installV1 = run(['install', v1.source, v1.digest]);
    expect(installV1.status, installV1.stderr + installV1.stdout).toBe(0);
    expect(await readPluginIndex(pluginDir)).toEqual([
      { id: 'example-plugin', version: '1.0.0', digest: v1.digest },
    ]);

    const cache = createStoreScreeningCache(cacheDir);
    cleanups.push(() => cache.close());
    const cachedV1 = cache.get(JSON.stringify([v1.pkg.name, v1.pkg.version, v1.pkg.digest]));
    expect(cachedV1).toMatchObject({
      status: 'NO_KNOWN_MATCH',
      decision: 'ALLOW',
      advisory: { database: 'osv.dev:npm:v1-query' },
      pkg: v1.pkg,
    });

    const denyV2 = run(['install', v2.source, v2.digest]);
    expect(denyV2.status).not.toBe(0);
    expect(denyV2.stderr).toMatch(/denied activation/i);
    expect(await readPluginIndex(pluginDir)).toEqual([
      { id: 'example-plugin', version: '1.0.0', digest: v1.digest },
    ]);
    await expect(validatePluginPackage(join(pluginDir, 'example-plugin', '1.0.0'), v1.digest)).resolves.toMatchObject({
      id: 'example-plugin',
      version: '1.0.0',
    });
    expect(orphanEntries(await readdir(pluginDir))).toEqual([]);
  }, 90_000);

  it('reuses fresh cache entries and denies on stale-cache refresh returning known-bad or unavailable', async () => {
    const root = await trackedRoot('gen-t05-cache-refresh-');
    const v1 = await writePackageFixture(join(root, 'src-v1'), '1.0.0', 'example-plugin');
    const v2 = await writePackageFixture(join(root, 'src-v2'), '2.0.0', 'example-plugin');
    const destination = join(root, 'plugins');
    const mirrorDestination = join(root, 'plugins-mirror');
    const cache = createStoreScreeningCache(join(root, 'cache'));
    cleanups.push(() => cache.close());

    let mode: 'clean' | 'known-bad' | 'unavailable' = 'clean';
    let fetchCalls = 0;
    const advisory = createOsvAdvisoryDatabase({
      fetchImplementation: async () => {
        fetchCalls += 1;
        if (mode === 'known-bad') return osvResponse({ vulns: [{ id: 'GHSA-stale-refresh' }] });
        if (mode === 'unavailable') return osvResponse({}, new Date().toUTCString(), 503);
        return osvResponse({});
      },
    });

    const first = await installPluginPackage(v1.source, destination, v1.digest, '0.6.5', {
      screening: { advisory, cache },
    });
    expect(first.screening).toMatchObject({ status: 'NO_KNOWN_MATCH', decision: 'ALLOW' });
    expect(fetchCalls).toBe(1);

    // Fresh cache hit: installing into a separate root reuses the cached record without another network fetch.
    const second = await installPluginPackage(v1.source, mirrorDestination, v1.digest, '0.6.5', {
      screening: { advisory, cache },
    });
    expect(second.screening).toMatchObject({ status: 'NO_KNOWN_MATCH', decision: 'ALLOW' });
    expect(fetchCalls).toBe(1);

    // Stale cache refresh returning KNOWN_BAD denies activation and preserves prior destination state.
    mode = 'known-bad';
    const staleDestination = join(root, 'plugins-stale-knownbad');
    await installPluginPackage(v2.source, staleDestination, v2.digest, '0.6.5', {
      screening: {
        advisory: createOsvAdvisoryDatabase({ fetchImplementation: async () => osvResponse({}) }),
      },
    });
    const beforeStale = await readPluginIndex(staleDestination);
    await expect(
      installPluginPackage(v1.source, staleDestination, v1.digest, '0.6.5', {
        screening: { advisory, cache, maxCacheAgeMs: 0 },
      }),
    ).rejects.toThrow(/denied activation/i);
    expect(fetchCalls).toBe(2);
    expect(await readPluginIndex(staleDestination)).toEqual(beforeStale);
    expect(cache.get(JSON.stringify([v1.pkg.name, v1.pkg.version, v1.pkg.digest]))).toMatchObject({
      status: 'KNOWN_BAD',
      decision: 'DENY',
    });

    // Stale cache refresh returning UNAVAILABLE denies activation and preserves prior active package.
    mode = 'unavailable';
    await expect(
      installPluginPackage(v2.source, destination, v2.digest, '0.6.5', {
        screening: { advisory, cache, maxCacheAgeMs: 0 },
      }),
    ).rejects.toThrow(/denied activation/i);
    expect(fetchCalls).toBe(3);
    expect(await readPluginIndex(destination)).toEqual([
      { id: 'example-plugin', version: '1.0.0', digest: v1.digest },
    ]);
  });

  it('aborts an in-flight OSV query cleanly without mutating the prior installation or index', async () => {
    const root = await trackedRoot('gen-t05-abort-');
    const destination = join(root, 'plugins');
    const first = await writePackageFixture(join(root, 'first'), '1.0.0', 'first-plugin');
    const second = await writePackageFixture(join(root, 'second'), '1.0.0', 'second-plugin');
    const clean = createOsvAdvisoryDatabase({ fetchImplementation: async () => osvResponse({}) });
    await installPluginPackage(first.source, destination, first.digest, '0.6.5', {
      screening: { advisory: clean },
    });
    const before = await readPluginIndex(destination);

    let queryEntered!: () => void;
    const entered = new Promise<void>(resolve => {
      queryEntered = resolve;
    });
    const controller = new AbortController();
    const cancellable = createOsvAdvisoryDatabase({
      signal: controller.signal,
      fetchImplementation: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          queryEntered();
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted mid-flight')), { once: true });
        }),
    });

    const attempt = installPluginPackage(second.source, destination, second.digest, '0.6.5', {
      screening: { advisory: cancellable },
    });
    await entered;
    controller.abort();

    await expect(attempt).rejects.toThrow(/denied activation/i);
    expect(await readPluginIndex(destination)).toEqual(before);
    await expect(validatePluginPackage(join(destination, 'first-plugin', '1.0.0'), first.digest)).resolves.toMatchObject({
      id: 'first-plugin',
      version: '1.0.0',
    });
    expect(orphanEntries(await readdir(destination))).toEqual([]);
  });

  it('blocks unattended retry after an exception crash around promotion and recovers only with a new grant', async () => {
    const root = await trackedRoot('gen-t05-exception-crash-');
    const destination = join(root, 'plugins');
    const storeDir = join(root, 'store');
    const first = await writePackageFixture(join(root, 'first'), '1.0.0', 'first-plugin');
    const second = await writePackageFixture(join(root, 'second'), '1.0.0', 'second-plugin');
    const clean = createOsvAdvisoryDatabase({ fetchImplementation: async () => osvResponse({}) });
    await installPluginPackage(first.source, destination, first.digest, '0.6.5', {
      screening: { advisory: clean },
    });
    const before = await readPluginIndex(destination);

    const signer = testEffectAuthenticator();
    let store = new Store(storeDir);
    let authority = new PluginScreeningExceptionAuthority(store, signer);
    const grant1 = authority.issueException({
      pkg: second.pkg,
      advisory: { database: unavailableAdvisory.database, asOf: null, unavailableReason: 'offline before crash' },
      operator,
    });
    const proven = authority.verifyException(grant1.grantId, second.pkg);
    const computation = await screenPackage(second.pkg, unavailableAdvisory, { exception: proven });
    authority.consumeException(grant1.grantId, second.pkg, computation.record);
    store.close();

    // Simulate process crash after version-directory promotion but before active.json publication.
    const promoted = join(destination, 'second-plugin', '1.0.0');
    await mkdir(join(destination, 'second-plugin'), { recursive: true });
    await cp(second.source, promoted, { recursive: true });
    const orphanStage = '.install-' + crypto.randomUUID();
    const orphanIndex = '.active-' + crypto.randomUUID() + '.json';
    await mkdir(join(destination, orphanStage));
    await writeFile(join(destination, orphanStage, 'partial.txt'), 'interrupted exception stage');
    await writeFile(join(destination, orphanIndex), '{"version":1,"plugins":[');

    // Restart store/authority: replaying the consumed grant fails closed (no unattended retry).
    store = new Store(storeDir);
    cleanups.push(() => store.close());
    authority = new PluginScreeningExceptionAuthority(store, signer);
    await expect(
      installPluginPackage(second.source, destination, second.digest, '0.6.5', {
        screening: {
          advisory: unavailableAdvisory,
          authenticatedException: { grantId: grant1.grantId, authority },
        },
      }),
    ).rejects.toThrow(/expired, revoked or already consumed/i);
    expect(await readPluginIndex(destination)).toEqual(before);
    expect(authority.audits().map(row => row.event)).toEqual(['ISSUED', 'CONSUMED']);

    // Explicit new exception grant recovers the promoted verified directory, cleans orphans and preserves prior package.
    const grant2 = authority.issueException({
      pkg: second.pkg,
      advisory: { database: unavailableAdvisory.database, asOf: null, unavailableReason: 'explicit recovery grant' },
      operator,
    });
    const recovered = await installPluginPackage(second.source, destination, second.digest, '0.6.5', {
      screening: {
        advisory: unavailableAdvisory,
        authenticatedException: { grantId: grant2.grantId, authority },
      },
    });
    expect(recovered.screening).toMatchObject({ status: 'UNAVAILABLE', decision: 'OPERATOR_EXCEPTION' });
    expect(await readPluginIndex(destination)).toEqual([
      ...before,
      { id: 'second-plugin', version: '1.0.0', digest: second.digest },
    ]);
    await expect(validatePluginPackage(join(destination, 'first-plugin', '1.0.0'), first.digest)).resolves.toMatchObject({
      id: 'first-plugin',
      version: '1.0.0',
    });
    expect(orphanEntries(await readdir(destination))).toEqual([]);
    expect(authority.audits().map(row => row.event)).toEqual(['ISSUED', 'CONSUMED', 'ISSUED', 'CONSUMED']);
    expect(authority.audits()[3].screeningRecord).toMatchObject({
      status: 'UNAVAILABLE',
      decision: 'OPERATOR_EXCEPTION',
      pkg: second.pkg,
    });
  });

  it('denies future activation after exception revocation and retains historical package/audit data on rollback', async () => {
    const root = await trackedRoot('gen-t05-revoke-rollback-');
    const destination = join(root, 'plugins');
    const v1 = await writePackageFixture(join(root, 'v1'), '1.0.0', 'example-plugin');
    const v2 = await writePackageFixture(join(root, 'v2'), '2.0.0', 'example-plugin');
    const store = new Store(join(root, 'store'));
    cleanups.push(() => store.close());
    const authority = new PluginScreeningExceptionAuthority(store, testEffectAuthenticator());

    const grantV1 = authority.issueException({
      pkg: v1.pkg,
      advisory: { database: unavailableAdvisory.database, asOf: null, unavailableReason: 'offline v1' },
      operator,
    });
    await installPluginPackage(v1.source, destination, v1.digest, '0.6.5', {
      screening: { advisory: unavailableAdvisory, authenticatedException: { grantId: grantV1.grantId, authority } },
    });

    const grantV2 = authority.issueException({
      pkg: v2.pkg,
      advisory: { database: unavailableAdvisory.database, asOf: null, unavailableReason: 'offline v2' },
      operator,
    });
    authority.revokeException(grantV2.grantId);
    await expect(
      installPluginPackage(v2.source, destination, v2.digest, '0.6.5', {
        screening: { advisory: unavailableAdvisory, authenticatedException: { grantId: grantV2.grantId, authority } },
      }),
    ).rejects.toThrow(/expired, revoked or already consumed/i);
    expect(await readPluginIndex(destination)).toEqual([
      { id: 'example-plugin', version: '1.0.0', digest: v1.digest },
    ]);

    // Rollback/deactivation removes the active row while retaining installed immutable version bytes and audit history.
    await removePlugin(destination, 'example-plugin');
    expect(await readPluginIndex(destination)).toEqual([]);
    expect(await readFile(join(destination, 'example-plugin', '1.0.0', 'plugin.json'), 'utf8')).toContain('1.0.0');
    await expect(validatePluginPackage(join(destination, 'example-plugin', '1.0.0'), v1.digest)).resolves.toMatchObject({
      id: 'example-plugin',
      version: '1.0.0',
    });
    expect(authority.audits().map(row => row.event)).toEqual(['ISSUED', 'CONSUMED', 'ISSUED', 'REVOKED']);
  });

  it.skipIf(process.platform !== 'win32')(
    'exercises real CLI revoke-exception and remove rollback through protected key custody',
    async () => {
      const root = await trackedRoot('gen-t05-cli-revoke-');
      const fix = await writePackageFixture(join(root, 'src'), '1.0.0', 'example-plugin');
      const dataDir = join(root, 'data');
      const pluginDir = join(root, 'active');
      const cacheDir = join(root, 'cache');
      await mkdir(dataDir, { recursive: true });
      const custody = await initializeEffectKey(dataDir);
      await custody.close();
      const preload = join(root, 'offline-fetch.mjs');
      await writeFile(preload, 'globalThis.fetch = async () => { throw new Error("offline cli lifecycle test"); };\n');

      const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
      const script = fileURLToPath(new URL('../scripts/plugin.ts', import.meta.url));
      const env = {
        ...process.env,
        HARNESS_DATA_DIR: dataDir,
        HARNESS_PLUGIN_DIR: pluginDir,
        HARNESS_PLUGIN_SCREENING_CACHE_DIR: cacheDir,
        HARNESS_FLAG_SECURITY_EXECUTION_PROFILES_V1: '1',
      };
      const run = (args: string[]) =>
        spawnSync(process.execPath, ['--import', loader, '--import', pathToFileURL(preload).href, script, ...args], {
          cwd: join(import.meta.dirname, '..'),
          env,
          encoding: 'utf8',
          windowsHide: true,
        });

      const approve1 = run(['approve-exception', fix.source, fix.digest, 'Revocation test']);
      expect(approve1.status, approve1.stderr + approve1.stdout).toBe(0);
      const grant1 = (JSON.parse(approve1.stdout) as { grantId: string }).grantId;

      const revoke = run(['revoke-exception', grant1]);
      expect(revoke.status, revoke.stderr + revoke.stdout).toBe(0);
      expect(JSON.parse(revoke.stdout)).toEqual({ grantId: grant1, revoked: true });

      const deniedRevoked = run(['install', fix.source, fix.digest, grant1]);
      expect(deniedRevoked.status).not.toBe(0);
      expect(await readPluginIndex(pluginDir)).toEqual([]);

      const approve2 = run(['approve-exception', fix.source, fix.digest, 'Install before rollback']);
      expect(approve2.status, approve2.stderr + approve2.stdout).toBe(0);
      const grant2 = (JSON.parse(approve2.stdout) as { grantId: string }).grantId;

      const installed = run(['install', fix.source, fix.digest, grant2]);
      expect(installed.status, installed.stderr + installed.stdout).toBe(0);
      expect(await readPluginIndex(pluginDir)).toEqual([
        { id: 'example-plugin', version: '1.0.0', digest: fix.digest },
      ]);

      const removed = run(['remove', 'example-plugin']);
      expect(removed.status, removed.stderr + removed.stdout).toBe(0);
      expect(await readPluginIndex(pluginDir)).toEqual([]);
      await expect(
        validatePluginPackage(join(pluginDir, 'example-plugin', '1.0.0'), fix.digest),
      ).resolves.toMatchObject({ id: 'example-plugin', version: '1.0.0' });
    },
    90_000,
  );
});
