import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AdvisoryDatabase } from '../packages/core/package-screening.ts';
import { installPluginPackage, readPluginIndex } from '../packages/plugins/installation.ts';
import { PluginScreeningExceptionAuthority } from '../packages/plugins/screening-exception.ts';
import { Store } from '../packages/storage/store.ts';
import { testEffectAuthenticator } from './fixtures/effect-authenticator.ts';
import { initializeEffectKey } from '../packages/core/host-effect-authenticator.ts';

const unavailable: AdvisoryDatabase = { database: 'offline-db', query: async () => ({ status: 'UNAVAILABLE' }) };
const knownBad: AdvisoryDatabase = { database: 'offline-db', query: async () => ({ status: 'MATCH', advisoryIds: ['GHSA-test'], asOf: '2026-12-02T03:00:00.000Z' }) };
const operator = { actor: 'local-operator', account: 'fixture-account', reason: 'Approved offline validation window.' };

async function fixture(root: string) {
  const source = join(root, 'source'), destination = join(root, 'plugins');
  await mkdir(join(source, 'frontend'), { recursive: true });
  await mkdir(join(source, 'host'), { recursive: true });
  const files = {
    'plugin.json': JSON.stringify({
      id: 'example-plugin', name: 'Exception fixture', version: '1.0.0',
      apiVersion: 1, compatibleGenVersions: '>=0.6.3 <0.7.0',
      frontendEntry: 'frontend/index.html', hostEntry: 'host/main.mjs',
    }),
    'frontend/index.html': '<p>Exception fixture</p>',
    'host/main.mjs': 'export default { activate() { throw Error("must not execute"); } };',
  };
  const sha = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
  const inventory = JSON.stringify({ version: 1, files: Object.entries(files).map(([path, bytes]) => ({ path, bytes: Buffer.byteLength(bytes), sha256: sha(bytes) })) });
  for (const [path, bytes] of Object.entries(files)) await writeFile(join(source, path), bytes);
  await writeFile(join(source, 'plugin-files.json'), inventory);
  const digest = sha(inventory);
  return { source, destination, digest, pkg: { name: 'example-plugin', version: '1.0.0', digest } };
}

function authorityFixture(root: string) {
  const store = new Store(join(root, 'store'));
  const authority = new PluginScreeningExceptionAuthority(store, testEffectAuthenticator());
  return { store, authority };
}

function issue(authority: PluginScreeningExceptionAuthority, pkg: { name: string; version: string; digest: string }, ttlMs?: number) {
  return authority.issueException({
    pkg,
    advisory: { database: unavailable.database, asOf: null, unavailableReason: 'offline-db transport unavailable' },
    operator,
    ...(ttlMs === undefined ? {} : { ttlMs }),
  });
}

async function installWithGrant(fix: Awaited<ReturnType<typeof fixture>>, authority: PluginScreeningExceptionAuthority, grantId: string, advisory = unavailable) {
  return installPluginPackage(fix.source, fix.destination, fix.digest, '0.6.5', {
    screening: { advisory, authenticatedException: { grantId, authority } },
  });
}

describe('M03 authenticated durable screening exceptions', () => {
  it('activates one authorized unavailable exception once with separate issue/consume audit rows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-exception-positive-'));
    try {
      const fix = await fixture(root), { store, authority } = authorityFixture(root);
      const grant = issue(authority, fix.pkg);
      const installed = await installWithGrant(fix, authority, grant.grantId);
      expect(installed.screening).toMatchObject({ status: 'UNAVAILABLE', decision: 'OPERATOR_EXCEPTION' });
      expect(await readPluginIndex(fix.destination)).toEqual([{ id: fix.pkg.name, version: fix.pkg.version, digest: fix.digest }]);
      expect(authority.audits().map(row => row.event)).toEqual(['ISSUED', 'CONSUMED']);
      expect(authority.audits()[1].screeningRecord).toMatchObject({ status: 'UNAVAILABLE', decision: 'OPERATOR_EXCEPTION', pkg: fix.pkg });

      const replay = await fixture(join(root, 'replay'));
      await expect(installWithGrant(replay, authority, grant.grantId)).rejects.toThrow(/expired, revoked or already consumed/i);
      expect(await readPluginIndex(replay.destination)).toEqual([]);
      store.close();
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  });

  it('rejects unauthenticated and forged grant input without activation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-exception-forged-'));
    try {
      const fix = await fixture(root), { store, authority } = authorityFixture(root);
      await expect(installPluginPackage(fix.source, fix.destination, fix.digest, '0.6.5', {
        screening: { advisory: unavailable, exception: { ...operator, recordedAt: new Date().toISOString() } },
      })).rejects.toThrow(/authenticated approval and durable audit/i);
      expect(await readPluginIndex(fix.destination)).toEqual([]);

      const grant = issue(authority, fix.pkg);
      const stored = store.get<Record<string, unknown>>('pluginScreeningExceptionGrant', grant.grantId)!;
      stored.operator = { actor: 'forged-operator', account: 'fixture-account', reason: 'forged reason' };
      store.internal('test.forgedGrant', null, () => store.put('pluginScreeningExceptionGrant', grant.grantId, null, stored));
      await expect(installWithGrant(fix, authority, grant.grantId)).rejects.toThrow(/authenticator is invalid/i);
      expect(await readPluginIndex(fix.destination)).toEqual([]);
      expect(authority.audits().map(row => row.event)).toEqual(['ISSUED']);
      store.close();
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  });

  it('rejects expired, revoked, replayed and changed-digest grants before activation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-exception-negative-'));
    try {
      const fix = await fixture(root), store = new Store(join(root, 'store'));
      let now = Date.parse('2026-12-02T04:00:00.000Z');
      const authority = new PluginScreeningExceptionAuthority(store, testEffectAuthenticator(), { now: () => now });
      const expired = issue(authority, fix.pkg, 1000);
      now += 2000;
      await expect(installWithGrant(fix, authority, expired.grantId)).rejects.toThrow(/expired/i);

      now = Date.parse('2026-12-02T04:00:00.000Z');
      const revoked = issue(authority, fix.pkg);
      authority.revokeException(revoked.grantId);
      await expect(installWithGrant(fix, authority, revoked.grantId)).rejects.toThrow(/expired, revoked or already consumed/i);

      const changed = { ...fix.pkg, digest: 'b'.repeat(64) };
      const wrongPackage = issue(authority, changed);
      await expect(installWithGrant(fix, authority, wrongPackage.grantId)).rejects.toThrow(/different package/i);
      expect(await readPluginIndex(fix.destination)).toEqual([]);
      expect(authority.audits().map(row => row.event)).toEqual(['ISSUED', 'ISSUED', 'REVOKED', 'ISSUED']);
      store.close();
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  });

  it('never consumes or activates an exception for a known-bad package', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-exception-knownbad-'));
    try {
      const fix = await fixture(root), { store, authority } = authorityFixture(root);
      const grant = issue(authority, fix.pkg);
      await expect(installWithGrant(fix, authority, grant.grantId, knownBad)).rejects.toThrow(/denied activation/i);
      expect(await readPluginIndex(fix.destination)).toEqual([]);
      expect(authority.audits().map(row => row.event)).toEqual(['ISSUED']);
      store.close();
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  });

  it('fails closed when revocation occurs after consumption but before index publication', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-exception-late-revoke-'));
    try {
      const fix = await fixture(root), { store, authority } = authorityFixture(root);
      const grant = issue(authority, fix.pkg);
      let revoked = false;
      const racingAuthority = {
        verifyException: authority.verifyException.bind(authority),
        consumeException: authority.consumeException.bind(authority),
        assertConsumedExceptionCurrent: (grantId: string, pkg: typeof fix.pkg) => {
          if (!revoked) { revoked = true; authority.revokeException(grantId); }
          authority.assertConsumedExceptionCurrent(grantId, pkg);
        },
      };
      await expect(installPluginPackage(fix.source, fix.destination, fix.digest, '0.6.5', {
        screening: { advisory: unavailable, authenticatedException: { grantId: grant.grantId, authority: racingAuthority } },
      })).rejects.toThrow(/not durably consumed|expired|revoked/i);
      expect(await readPluginIndex(fix.destination)).toEqual([]);
      expect(authority.audits().map(row => row.event)).toEqual(['ISSUED', 'CONSUMED', 'REVOKED']);
      store.close();
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  });

  it('persists grant consumption and audit history across store restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-exception-restart-'));
    try {
      const fix = await fixture(root), dir = join(root, 'store');
      const signer = testEffectAuthenticator();
      let store = new Store(dir), authority = new PluginScreeningExceptionAuthority(store, signer);
      const grant = issue(authority, fix.pkg);
      await installWithGrant(fix, authority, grant.grantId);
      store.close();

      store = new Store(dir);
      authority = new PluginScreeningExceptionAuthority(store, signer);
      expect(authority.audits().map(row => row.event)).toEqual(['ISSUED', 'CONSUMED']);
      expect(() => authority.assertConsumedExceptionCurrent(grant.grantId, fix.pkg)).not.toThrow();
      const replay = await fixture(join(root, 'replay'));
      await expect(installWithGrant(replay, authority, grant.grantId)).rejects.toThrow(/expired, revoked or already consumed/i);
      expect(await readPluginIndex(replay.destination)).toEqual([]);
      store.close();
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  });

  it('does not consume an exception when the advisory database returns a neutral match state', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-exception-neutral-'));
    try {
      const fix = await fixture(root), { store, authority } = authorityFixture(root);
      const grant = issue(authority, fix.pkg);
      const neutral: AdvisoryDatabase = { database: unavailable.database, query: async () => ({ status: 'NO_MATCH', asOf: new Date(Date.now() - 60_000).toISOString() }) };
      const installed = await installWithGrant(fix, authority, grant.grantId, neutral);
      expect(installed.screening).toMatchObject({ status: 'NO_KNOWN_MATCH', decision: 'ALLOW' });
      expect(authority.audits().map(row => row.event)).toEqual(['ISSUED']);
      store.close();
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  });

  it('rolls back consumption when its audit row cannot persist and never activates', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-exception-consume-atomic-'));
    try {
      const fix = await fixture(root), { store, authority } = authorityFixture(root);
      const grant = issue(authority, fix.pkg);
      const original = store.put.bind(store);
      store.put = ((kind: string, id: string, threadId: string | null, value: unknown) => {
        if (kind === 'pluginScreeningExceptionAudit' && store.all('pluginScreeningExceptionAudit').length > 0) throw new Error('injected consume audit persistence failure');
        return original(kind, id, threadId, value);
      }) as Store['put'];
      await expect(installWithGrant(fix, authority, grant.grantId)).rejects.toThrow(/injected consume audit persistence failure/i);
      expect(await readPluginIndex(fix.destination)).toEqual([]);
      store.put = original;
      expect((store.get<{ state: string }>('pluginScreeningExceptionGrant', grant.grantId))?.state).toBe('ACTIVE');
      store.close();
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  });

  it('rejects consumption when the unavailable screening uses a different advisory database', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-exception-database-'));
    try {
      const fix = await fixture(root), { store, authority } = authorityFixture(root);
      const grant = issue(authority, fix.pkg);
      const other: AdvisoryDatabase = { database: 'other-db', query: async () => ({ status: 'UNAVAILABLE' }) };
      await expect(installWithGrant(fix, authority, grant.grantId, other)).rejects.toThrow(/different advisory database/i);
      expect(await readPluginIndex(fix.destination)).toEqual([]);
      expect(authority.audits().map(row => row.event)).toEqual(['ISSUED']);
      store.close();
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  });

  it('rejects a grant when the host operator account changes after issue', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-exception-account-'));
    try {
      const fix = await fixture(root), store = new Store(join(root, 'store'));
      let account = 'fixture-account';
      const authority = new PluginScreeningExceptionAuthority(store, testEffectAuthenticator(), { account: () => account });
      const grant = issue(authority, fix.pkg);
      account = 'other-account';
      await expect(installWithGrant(fix, authority, grant.grantId)).rejects.toThrow(/different operator account/i);
      expect(await readPluginIndex(fix.destination)).toEqual([]);
      expect(authority.audits().map(row => row.event)).toEqual(['ISSUED']);
      store.close();
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  });

  it('keeps grant and audit absent when the issue transaction cannot persist both rows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-exception-atomic-'));
    try {
      const { store, authority } = authorityFixture(root);
      const original = store.put.bind(store);
      store.put = ((kind: string, id: string, threadId: string | null, value: unknown) => {
        if (kind === 'pluginScreeningExceptionAudit') throw new Error('injected audit persistence failure');
        return original(kind, id, threadId, value);
      }) as Store['put'];
      const pkg = { name: 'example-plugin', version: '1.0.0', digest: 'c'.repeat(64) };
      expect(() => issue(authority, pkg)).toThrow(/injected audit persistence failure/i);
      expect(store.get('pluginScreeningExceptionGrant', 'unused')).toBeNull();
      expect(store.all('pluginScreeningExceptionGrant')).toEqual([]);
      expect(store.all('pluginScreeningExceptionAudit')).toEqual([]);
      store.close();
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  });

  it.skipIf(process.platform !== 'win32')('exercises the real CLI approve/install/replay route through protected key custody', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-exception-cli-'));
    try {
      const fix = await fixture(root), dataDir = join(root, 'data'), pluginDir = join(root, 'active'), cacheDir = join(root, 'cache');
      await mkdir(dataDir, { recursive: true });
      const custody = await initializeEffectKey(dataDir);
      await custody.close();
      const preload = join(root, 'offline-fetch.mjs');
      await writeFile(preload, 'globalThis.fetch=async()=>{throw new Error("offline test advisory")};\n');
      const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
      const script = fileURLToPath(new URL('../scripts/plugin.ts', import.meta.url));
      const env = { ...process.env, HARNESS_DATA_DIR: dataDir, HARNESS_PLUGIN_DIR: pluginDir, HARNESS_PLUGIN_SCREENING_CACHE_DIR: cacheDir, HARNESS_FLAG_SECURITY_EXECUTION_PROFILES_V1: '1' };
      const run = (args: string[]) => spawnSync(process.execPath, ['--import', loader, '--import', pathToFileURL(preload).href, script, ...args], { cwd: join(import.meta.dirname, '..'), env, encoding: 'utf8', windowsHide: true });
      const approve = run(['approve-exception', fix.source, fix.digest, 'Offline validation approved']);
      expect(approve.status, approve.stderr + approve.stdout).toBe(0);
      const grantId = (JSON.parse(approve.stdout) as { grantId: string }).grantId;
      const denied = run(['install', fix.source, fix.digest]);
      expect(denied.status).not.toBe(0);
      expect(await readPluginIndex(pluginDir)).toEqual([]);
      const install = run(['install', fix.source, fix.digest, grantId]);
      expect(install.status, install.stderr + install.stdout).toBe(0);
      expect(await readPluginIndex(pluginDir)).toEqual([{ id: fix.pkg.name, version: fix.pkg.version, digest: fix.digest }]);
      const replay = run(['install', fix.source, fix.digest, grantId]);
      expect(replay.status).not.toBe(0);
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  }, 90_000);
});
