import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex as sha } from '../packages/core/hash.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { HarnessError, type ResourceGrant } from '../packages/contracts/index.ts';
import { currentResearchGrant, researchDenied, researchHash } from '../packages/research/capture.ts';
import type { ResearchContext } from '../packages/contracts/research.ts';
import { Store } from '../packages/storage/store.ts';

const grant = (id: string, path = '/work/x.pdf'): ResourceGrant => ({ id, threadId: 'thread-a', kind: 'file', path, label: 'x', writable: true, createdAt: '2026-01-01T00:00:00.000Z' });

describe('researchHash', () => {
  it('computes the sha256 hex of the exact bytes', () => {
    expect(researchHash(new TextEncoder().encode('abc'))).toBe(sha('abc'));
    expect(researchHash(new Uint8Array())).toBe(sha(''));
    expect(researchHash(new TextEncoder().encode('é'))).toBe(sha(Buffer.from([0xc3, 0xa9])));
  });
});

describe('currentResearchGrant', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => { for (const fn of cleanups.splice(0)) fn(); });
  const context: ResearchContext = { authority: { kind: 'personal' }, threadId: 'thread-a', projectId: null };
  const setup = (over: Partial<ResourceGrant> = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'gen-research-'));
    const store = new Store(dir);
    cleanups.push(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
    const resource: ResourceGrant = { id: 'res-1', threadId: 'thread-a', kind: 'file', path: '/work/doc.txt', label: 'doc', writable: false, createdAt: '2026-01-01T00:00:00.000Z', identity: { dev: '1', ino: '2' }, ...over };
    store.internal('fixture.grant', 'thread-a', () => store.put('resource', resource.id, resource.threadId, resource));
    return { store, resource };
  };
  it('returns the grant when it is well bound to the thread', () => {
    const { store, resource } = setup();
    expect(currentResearchGrant(store, context, 'res-1')).toEqual(resource);
  });
  it.each([['project' as const], ['attachment' as const]])('accepts the %s kind', kind => {
    const { store } = setup({ kind });
    expect(currentResearchGrant(store, context, 'res-1').kind).toBe(kind);
  });
  it.each([
    ['a missing grant', (s: Store) => { s.internal('fixture', 'thread-a', () => s.remove('resource', 'res-1')); }],
    ['a grant for another thread', (s: Store) => { s.internal('fixture', 'thread-b', () => s.put('resource', 'res-1', 'thread-b', { ...grant('res-1'), threadId: 'thread-b', identity: { dev: '1', ino: '2' } })); }],
    ['a grant without file identity', (s: Store) => { s.internal('fixture', 'thread-a', () => s.put('resource', 'res-1', 'thread-a', { ...grant('res-1'), identity: undefined })); }],
    ['a non-document kind', (s: Store) => { s.internal('fixture', 'thread-a', () => s.put('resource', 'res-1', 'thread-a', { ...grant('res-1'), kind: 'database' as const, identity: { dev: '1', ino: '2' } })); }],
  ])('denies %s', (_name, mutate) => {
    const { store } = setup();
    mutate(store);
    expect(() => currentResearchGrant(store, context, 'res-1')).toThrowError(HarnessError);
  });
  it.each([
    '/work/../secret.txt', '/work/.env', '/work/.env.local', '/home/u/.ssh/id_rsa', '/a/.git/config',
    '/a/credentials.json', '/a/auth.json', '/a/.npmrc', '/a/.netrc', '/a/id_ed25519', '/a/key.pem',
    '/a/key.key', '/a/cert.pfx', '/a/vault.kdbx', '/a/.aws/credentials', 'nul\0byte',
  ])('denies sensitive path %s', path => {
    const { store } = setup({ path });
    expect(() => currentResearchGrant(store, context, 'res-1')).toThrowError(/not authorized/);
  });
  it('denies denied paths even inside allowed parents, case-insensitively', () => {
    const { store } = setup({ path: '/WORK/Sub/.ENV' });
    expect(() => currentResearchGrant(store, context, 'res-1')).toThrowError(/not authorized/);
  });
  it('normalizes backslashes before checking path components', () => {
    const { store } = setup({ path: 'C:\\work\\..\\secret.txt' });
    expect(() => currentResearchGrant(store, context, 'res-1')).toThrowError(/not authorized/);
  });
  it('throws CAPABILITY_DENIED via researchDenied', () => {
    try {
      researchDenied();
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(HarnessError);
      expect((error as HarnessError).code).toBe('CAPABILITY_DENIED');
    }
  });
});
