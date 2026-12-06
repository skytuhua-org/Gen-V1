import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  parseProxyUrl, parseBypassEntry, canonicalizeBypass, bypassesHost,
  NetworkProxySettings, MANDATORY_LOCAL_BYPASS,
} from '../packages/core/network-proxy-settings.ts';

// #1531 T02 — parser/validator + revisioned atomic storage.
// A stub codec stands in for DPAPI so credential paths are testable off-Windows.
const stubCodec = { protect: async (v: string) => `enc(${v})`, unprotect: async (v: string) => v.slice(4, -1) };
const noCodec = { protect: async () => { throw new Error('no codec'); }, unprotect: async () => { throw new Error('no codec'); } };

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'gen-proxy-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('parseProxyUrl', () => {
  it('accepts http/https endpoint and splits userinfo out of the url', () => {
    expect(parseProxyUrl('http://proxy.corp:8080')).toEqual({ url: 'http://proxy.corp:8080', credentials: null });
    expect(parseProxyUrl('https://user:p%40ss@proxy.corp')).toEqual({ url: 'https://proxy.corp', credentials: 'user:p%40ss' });
  });
  it('rejects non-http schemes, paths, query, fragment, bad ports', () => {
    for (const bad of ['socks5://h', 'http://h/p', 'http://h?q=1', 'http://h#f', 'http://h:0', 'http://h:70000', 'http://', 'ftp://h:21']) {
      expect(() => parseProxyUrl(bad), bad).toThrowError();
    }
  });
  it('rejects malformed percent escapes in userinfo', () => {
    expect(() => parseProxyUrl('http://u%zz:p@h')).toThrowError();
  });
});

describe('parseBypassEntry / canonicalizeBypass', () => {
  it('accepts exact host, .suffix, host:port, IPv4, bracketed IPv6', () => {
    expect(parseBypassEntry(' CORP.local ')).toBe('corp.local');
    expect(parseBypassEntry('.Internal.Corp:8443')).toBe('.internal.corp:8443');
    expect(parseBypassEntry('10.0.0.1')).toBe('10.0.0.1');
    expect(parseBypassEntry('[FD00::1]:3128')).toBe('[fd00::1]:3128');
    expect(parseBypassEntry('[FD00:0:0:0:0:0:0:1]')).toBe('[fd00::1]');
    expect(parseBypassEntry('[::ffff:127.0.0.1]')).toBe('[::ffff:7f00:1]');
  });
  it('rejects wildcard, CIDR, scheme, path entries', () => {
    for (const bad of ['*.corp', '10.0.0.0/24', 'http://h', 'h/path', 'a:b:c', '10.0.0.999']) {
      expect(() => parseBypassEntry(bad), bad).toThrowError();
    }
  });
  it('rejects malformed IP and port evidence instead of silently mis-matching it', () => {
    for (const bad of ['[:::]', '[1:2:3:4:5:6:7:8:9]', 'host:0', '[fd00::1]:0', '010.0.0.1', '127.000.0.1', '[fd00::\t1]', '[fd00::\n1]']) {
      expect(() => parseBypassEntry(bad), bad).toThrowError();
    }
  });
  it('canonicalizes: trims, dedups, sorts', () => {
    expect(canonicalizeBypass(['B.corp', ' a.corp ', 'b.corp'])).toEqual(['a.corp', 'b.corp']);
  });
});

describe('bypassesHost', () => {
  const entries = canonicalizeBypass(['.corp.local', 'exact.host:8080', '[fd00::1]']);
  it('suffix matches apex and label-boundary subdomains only', () => {
    expect(bypassesHost(entries, 'corp.local', 443)).toBe(true);
    expect(bypassesHost(entries, 'a.b.corp.local', 443)).toBe(true);
    expect(bypassesHost(entries, 'notcorp.local', 443)).toBe(false);
    expect(bypassesHost(entries, 'corp.loca', 443)).toBe(false);
  });
  it('honors explicit port rules', () => {
    expect(bypassesHost(entries, 'exact.host', 8080)).toBe(true);
    expect(bypassesHost(entries, 'exact.host', 443)).toBe(false);
    expect(bypassesHost(entries, 'fd00::1', 443)).toBe(true);
    expect(bypassesHost(entries, '[fd00:0:0:0:0:0:0:1]', 443)).toBe(true);
    expect(bypassesHost(canonicalizeBypass(['[FD00:0:0:0:0:0:0:1]']), '[fd00::1]', 443)).toBe(true);
  });
  it('mandatory local bypass wins', () => {
    const all = [...MANDATORY_LOCAL_BYPASS];
    expect(bypassesHost(all, 'localhost', 8080)).toBe(true);
    expect(bypassesHost(all, 'app.localhost', 8080)).toBe(true);
    expect(bypassesHost(all, '127.4.5.6', 8080)).toBe(true);
    expect(bypassesHost(all, '::1', 8080)).toBe(true);
    expect(bypassesHost(all, '[::ffff:7f00:1]', 8080)).toBe(true);
    expect(bypassesHost(all, '::ffff:7f00:1', 8080)).toBe(true);
    expect(bypassesHost(all, new URL('http://[::ffff:127.0.0.1]').hostname, 8080)).toBe(true);
    expect(bypassesHost(all, '[::ffff:8000:1]', 8080)).toBe(false);
    expect(bypassesHost(all, 'example.com', 8080)).toBe(false);
  });
});

describe('NetworkProxySettings storage', () => {
  it('round-trips save/read/remove with revisions and no plaintext credentials', async () => {
    const s = new NetworkProxySettings(dir, stubCodec);
    expect((await s.read()).revision).toBe(0);
    const r1 = await s.save({ baseRevision: 0, url: 'http://u:p@proxy.corp:3128', bypass: ['.corp'] });
    expect(r1.revision).toBe(1);
    expect(r1.url).toBe('http://proxy.corp:3128'); // userinfo stripped
    expect(r1.hasCredentials).toBe(true);
    expect(JSON.stringify(r1)).not.toContain('u:p');
    // persisted doc keeps only the protected blob
    const fs = await import('node:fs/promises');
    const raw = await fs.readFile(join(dir, 'network-proxy', 'policy.json'), 'utf8');
    expect(raw).toContain('enc(u:p)');
    expect(raw).not.toContain('"u:p"');
    // stale revision conflicts
    await expect(s.save({ baseRevision: 0, url: 'http://x', bypass: [] })).rejects.toMatchObject({ code: 'NETWORK_PROXY_CHANGED' });
    const r2 = await s.remove({ baseRevision: 1 });
    expect(r2.revision).toBe(2);
    expect(r2.url).toBeNull();
    expect(r2.hasCredentials).toBe(false);
  });
  it('drops credentials when the endpoint changes and honors clearCredentials', async () => {
    const s = new NetworkProxySettings(dir, stubCodec);
    await s.save({ baseRevision: 0, url: 'http://u:p@a.corp:1', bypass: [] });
    const r = await s.save({ baseRevision: 1, url: 'http://b.corp:2', bypass: [] });
    expect(r.hasCredentials).toBe(false);
    await s.save({ baseRevision: 2, url: 'http://u:p@b.corp:2', bypass: [] });
    const r3 = await s.save({ baseRevision: 3, url: 'http://b.corp:2', bypass: [], clearCredentials: true });
    expect(r3.hasCredentials).toBe(false);
    // explicit clear wins over userinfo supplied in the same save
    const r4 = await s.save({ baseRevision: 4, url: 'http://u:p@b.corp:2', bypass: [], clearCredentials: true });
    expect(r4.hasCredentials).toBe(false);
  });
  it('keeps malformed durable bypass evidence inactive without locking recovery', async () => {
    const s = new NetworkProxySettings(dir, stubCodec);
    await mkdir(join(dir, 'network-proxy'), { recursive: true });
    await writeFile(join(dir, 'network-proxy', 'policy.json'), JSON.stringify({ version: 1, revision: 0, url: 'http://proxy.corp', bypass: ['[:::]', 'build.corp:0', 'valid.corp'], credentials: null }));
    const state = await s.read();
    expect(state.bypass).toEqual(['valid.corp']);
    const repaired = await s.save({ baseRevision: state.revision, url: 'http://proxy.corp', bypass: ['valid.corp'] });
    expect(repaired.revision).toBe(1);
  });
  it('keeps malformed durable endpoint and credential evidence inactive without locking recovery', async () => {
    const s = new NetworkProxySettings(dir, stubCodec);
    await mkdir(join(dir, 'network-proxy'), { recursive: true });
    await writeFile(join(dir, 'network-proxy', 'policy.json'), JSON.stringify({ version: 1, revision: 0, url: 'not a proxy url', bypass: ['valid.corp'], credentials: 'enc(u:p)' }));
    const state = await s.read();
    expect(state).toMatchObject({ revision: 0, url: null, bypass: [], hasCredentials: false });
    const repaired = await s.save({ baseRevision: state.revision, url: 'http://proxy.corp:3128', bypass: ['valid.corp'] });
    expect(repaired).toMatchObject({ revision: 1, url: 'http://proxy.corp:3128', bypass: ['valid.corp'] });
  });
  it('rejects a hard-linked policy document through the opened-file boundary', async () => {
    const s = new NetworkProxySettings(dir, stubCodec);
    const file = join(dir, 'network-proxy', 'policy.json');
    await mkdir(join(dir, 'network-proxy'), { recursive: true });
    await writeFile(file, JSON.stringify({ version: 1, revision: 0, url: null, bypass: [], credentials: null }));
    await link(file, join(dir, 'policy-alias.json'));
    await expect(s.read()).rejects.toMatchObject({ code: 'NETWORK_PROXY_UNAVAILABLE' });
  });
  it('refuses credentials when no secret codec exists (no plaintext fallback)', async () => {
    const s = new NetworkProxySettings(dir, noCodec);
    // codec.protect throws → the error propagates and nothing is written
    await expect(s.save({ baseRevision: 0, url: 'http://u:p@a.corp', bypass: [] })).rejects.toThrowError();
    expect((await s.read()).url).toBeNull();
  });
  it('policy() returns host-private snapshot incl. mandatory bypass', async () => {
    const s = new NetworkProxySettings(dir, stubCodec);
    await s.save({ baseRevision: 0, url: 'http://u:p@a.corp', bypass: ['mine.local'] });
    const p = await s.policy();
    expect(p.credentials).toBe('u:p');
    expect(p.bypass).toContain('mine.local');
    expect(p.bypass).toContain('localhost');
    expect(p.bypass).toContain('127.0.0.0/8');
  });
});
