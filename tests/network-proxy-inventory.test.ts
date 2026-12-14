import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { networkProxyChildEnvFor } from '../packages/core/network-proxy-env.ts';
import { NetworkProxySettings } from '../packages/core/network-proxy-settings.ts';
import {
  initNetworkProxyTransport,
  networkProxyChildEnv,
  networkProxyDispatcher,
  refreshNetworkProxyTransport,
  resetNetworkProxyTransport,
} from '../packages/core/network-proxy-transport.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

vi.mock('undici', () => {
  class Agent {
    static instances: Agent[] = [];
    closed = false;
    constructor() { Agent.instances.push(this); }
    dispatch() { return true; }
    close() { this.closed = true; return Promise.resolve(); }
    destroy() { return Promise.resolve(); }
  }
  class ProxyAgent {
    static instances: ProxyAgent[] = [];
    closed = false;
    readonly uri: string;
    constructor(options: { uri: string }) { this.uri = options.uri; ProxyAgent.instances.push(this); }
    dispatch() { return true; }
    close() { this.closed = true; return Promise.resolve(); }
    destroy() { return Promise.resolve(); }
  }
  return { Agent, ProxyAgent };
});

import { Agent, ProxyAgent } from 'undici';

/**
 * #1531 T01 （， loopback，）：
 * 「」≠「」。
 * -  fetch（undici  dispatcher） HTTP_PROXY/NO_PROXY；
 * - --use-env-proxy（Node 24 ）；
 * -  env ：planFetch  fetch ；
 * - undici  env-proxy ： CONNECT ，NO_PROXY 。
 */

let target: http.Server, proxy: http.Server;
let targetUrl = '', proxyUrl = '';
let proxyHits = 0, connectHits = 0;

beforeAll(async () => {
  target = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ via: 'direct', url: req.url }));
  });
  proxy = http.createServer((req, res) => {
    proxyHits++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ via: 'proxy', url: req.url }));
  });
  // undici's env ProxyAgent tunnels every scheme through CONNECT.
  proxy.on('connect', (req, client, head) => {
    connectHits++;
    const [host, port] = String(req.url).split(':');
    const upstream = net.connect(Number(port), host);
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    upstream.once('error', () => client.destroy());
    client.once('error', () => upstream.destroy());
  });
  await Promise.all([
    new Promise<void>(r => target.listen(0, '127.0.0.1', r)),
    new Promise<void>(r => proxy.listen(0, '127.0.0.1', r)),
  ]);
  targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}/probe`;
  proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});

const stubCodec = { protect: async (value: string) => `enc(${value})`, unprotect: async (value: string) => value.slice(4, -1) };
const agents = () => (Agent as unknown as { instances: { closed: boolean }[] }).instances;
const proxies = () => (ProxyAgent as unknown as { instances: { closed: boolean; uri: string }[] }).instances;

let lifecycleDir = '';
beforeEach(async () => {
  lifecycleDir = await mkdtemp(join(tmpdir(), 'gen-proxy-lifecycle-'));
  agents().length = 0;
  proxies().length = 0;
  resetNetworkProxyTransport();
});
afterEach(async () => {
  resetNetworkProxyTransport();
  if (lifecycleDir) await rm(lifecycleDir, { recursive: true, force: true });
});

afterAll(async () => {
  await Promise.all([
    new Promise<void>(r => target.close(() => r())),
    new Promise<void>(r => proxy.close(() => r())),
  ]);
});

function probe(env: NodeJS.ProcessEnv, args: string[] = [], startup: 'explicit-off' | 'default' = 'explicit-off'): Promise<{ code: number | null; out: string }> {
  return new Promise(done => {
    // Only the explicit baseline disables env-proxy via argv. The default probe
    // must exercise Node's actual startup default, without either proxy flag.
    const startupArgs = startup === 'default' ? [] : ['--no-use-env-proxy'];
    const child = spawn(process.execPath, [...startupArgs, ...args, '--input-type=module', '-e',
      `const r = await fetch(${JSON.stringify(targetUrl)}); const j = await r.json(); console.log(j.via);`],
      { env, timeout: 15000 });
    let out = '';
    child.stdout.on('data', d => out += d);
    child.on('error', error => done({ code: null, out: error.message }));
    child.on('exit', code => done({ code, out: out.trim() }));
  });
}

function fixtureEnvironment(overrides: NodeJS.ProcessEnv = {}, inherited: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...inherited };
  // A developer's lowercase proxy or loopback bypass must not choose the route
  // of this owned fixture. Keep the parent environment unchanged.
  for (const key of Object.keys(env)) {
    if (/^(?:(?:https?|all|no)_proxy|node_use_env_proxy)$/i.test(key)) delete env[key];
  }
  return { ...env, HTTP_PROXY: proxyUrl, ...overrides };
}

function defaultFetchEnvironment(inherited: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = fixtureEnvironment({}, inherited);
  // A fresh default-dispatcher process must not inherit startup flags or hooks.
  // Keep NODE_OPTIONS unchanged for the separate explicit-off/opt-in probes.
  for (const key of Object.keys(env)) {
    if (/^node_options$/i.test(key)) delete env[key];
  }
  return env;
}

describe('network proxy inventory — env honored vs copied', () => {
  it('preserves percent-encoded proxy userinfo exactly once in copied child env', () => {
    const env = networkProxyChildEnvFor({ revision: 1, url: 'http://proxy.corp:3128', credentials: 'user%40corp:p%3A%2F', bypass: [] });
    expect(env.HTTP_PROXY).toBe('http://user%40corp:p%3A%2F@proxy.corp:3128/');
    expect(env.HTTP_PROXY).not.toContain('%25');
  });

  it('global fetch ignores HTTP_PROXY (undici default dispatcher)', async () => {
    const hitsBefore = proxyHits + connectHits;
    const r = await probe(defaultFetchEnvironment(), [], 'default');
    expect(r.code).toBe(0);
    expect(r.out).toBe('direct');
    expect(proxyHits + connectHits).toBe(hitsBefore);
  });

  it('default dispatcher probe isolates hostile inherited proxy startup settings', async () => {
    const inherited = {
      ...process.env,
      HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, ALL_PROXY: proxyUrl,
      http_proxy: proxyUrl, https_proxy: proxyUrl, all_proxy: proxyUrl,
      NO_PROXY: 'localhost', no_proxy: 'localhost',
      NODE_USE_ENV_PROXY: '1', NODE_OPTIONS: '--use-env-proxy',
      node_use_env_proxy: '1', node_options: '--use-env-proxy'
    };
    const hitsBefore = proxyHits + connectHits;
    const r = await probe(defaultFetchEnvironment(inherited), [], 'default');
    expect(r.code).toBe(0);
    expect(r.out).toBe('direct');
    expect(proxyHits + connectHits).toBe(hitsBefore);
    expect(inherited.NODE_OPTIONS).toBe('--use-env-proxy');
    expect(inherited.node_options).toBe('--use-env-proxy');
    expect(inherited.NODE_USE_ENV_PROXY).toBe('1');
    expect(inherited.HTTP_PROXY).toBe(proxyUrl);
    expect(inherited.NO_PROXY).toBe('localhost');
  });

  it('child with copied proxy env still goes direct (copy != honored)', async () => {
    const hitsBefore = proxyHits + connectHits;
    const r = await probe(fixtureEnvironment());
    expect(r.code).toBe(0);
    expect(r.out).toBe('direct');
    expect(proxyHits + connectHits).toBe(hitsBefore);
  });

  it('child baseline stays direct when NODE_OPTIONS enables env proxy support', async () => {
    const hitsBefore = proxyHits + connectHits;
    const r = await probe(fixtureEnvironment({ NODE_OPTIONS: '--use-env-proxy' }));
    expect(r.code).toBe(0);
    expect(r.out).toBe('direct');
    expect(proxyHits + connectHits).toBe(hitsBefore);
  });

  it('--use-env-proxy makes the same fetch cross the proxy (CONNECT tunnel)', async () => {
    const before = connectHits;
    const r = await probe(fixtureEnvironment(), ['--use-env-proxy']);
    expect(r.code).toBe(0);
    expect(r.out).toBe('direct'); // tunneled to target returns its own payload
    expect(connectHits).toBeGreaterThan(before); // this probe's CONNECT hop proves it crossed the proxy
  });

  it('NO_PROXY keeps loopback direct even under --use-env-proxy', async () => {
    const before = connectHits;
    const r = await probe(fixtureEnvironment({ NO_PROXY: '127.0.0.1' }), ['--use-env-proxy']);
    expect(r.code).toBe(0);
    expect(r.out).toBe('direct');
    expect(connectHits).toBe(before);
  });
});

describe('network proxy credential and agent lifecycle', () => {
  it('passes single-encoded credentials to the upstream transport', async () => {
    const settings = new NetworkProxySettings(lifecycleDir, stubCodec);
    await settings.save({ baseRevision: 0, url: 'http://user%40corp:p%3A%2F@proxy.corp:3128', bypass: [] });
    await initNetworkProxyTransport(settings);
    expect(networkProxyDispatcher()).toBeDefined();
    expect(proxies()).toHaveLength(1);
    expect(proxies()[0].uri).toBe('http://user%40corp:p%3A%2F@proxy.corp:3128/');
  });

  it('closes replaced and removed upstream agents without closing the shared direct agent', async () => {
    const settings = new NetworkProxySettings(lifecycleDir, stubCodec);
    await settings.save({ baseRevision: 0, url: 'http://one.corp:1', bypass: [] });
    await initNetworkProxyTransport(settings);
    expect(networkProxyDispatcher()).toBeDefined();
    expect(proxies()).toHaveLength(1);
    expect(agents()).toHaveLength(1);

    await settings.save({ baseRevision: 1, url: 'http://two.corp:2', bypass: [] });
    await refreshNetworkProxyTransport();
    expect(networkProxyDispatcher()).toBeDefined();
    expect(proxies()).toHaveLength(2);
    expect(proxies()[0].closed).toBe(true);
    expect(proxies()[1].closed).toBe(false);
    expect(agents()).toHaveLength(1);
    expect(agents()[0].closed).toBe(false);

    await settings.remove({ baseRevision: 2 });
    await refreshNetworkProxyTransport();
    expect(networkProxyDispatcher()).toBeUndefined();
    expect(proxies()[1].closed).toBe(true);
    expect(agents()[0].closed).toBe(false);
  });

  it('fences an older overlapping refresh after newer revision evidence arrives', async () => {
    const pending: Array<(value: { revision: number; url: string | null; credentials: string | null; bypass: string[] }) => void> = [];
    const settings = { policy: vi.fn(() => new Promise<{ revision: number; url: string | null; credentials: string | null; bypass: string[] }>(resolve => pending.push(resolve))) } as unknown as NetworkProxySettings;
    const first = initNetworkProxyTransport(settings);
    const second = refreshNetworkProxyTransport();
    expect(settings.policy).toHaveBeenCalledTimes(2);
    pending[1]({ revision: 2, url: 'http://two.corp:2', credentials: null, bypass: [] });
    await second;
    expect(networkProxyChildEnv().HTTP_PROXY).toContain('two.corp:2');
    pending[0]({ revision: 1, url: 'http://one.corp:1', credentials: null, bypass: [] });
    await first;
    expect(networkProxyChildEnv().HTTP_PROXY).toContain('two.corp:2');
    expect(networkProxyDispatcher()).toBeDefined();
    expect(proxies()[0].uri).toBe('http://two.corp:2/');
  });

  it('does not apply a reset profile read after transport custody is reset', async () => {
    let release!: (value: { revision: number; url: string | null; credentials: string | null; bypass: string[] }) => void;
    const settings = { policy: vi.fn(() => new Promise<{ revision: number; url: string | null; credentials: string | null; bypass: string[] }>(resolve => { release = resolve; })) } as unknown as NetworkProxySettings;
    const reading = initNetworkProxyTransport(settings);
    await vi.waitFor(() => expect(settings.policy).toHaveBeenCalledTimes(1));
    resetNetworkProxyTransport();
    release({ revision: 1, url: 'http://stale.corp:1', credentials: null, bypass: [] });
    await reading;
    expect(networkProxyDispatcher()).toBeUndefined();
  });

  it('reset closes owned transport agents', async () => {
    const settings = new NetworkProxySettings(lifecycleDir, stubCodec);
    await settings.save({ baseRevision: 0, url: 'http://one.corp:1', bypass: [] });
    await initNetworkProxyTransport(settings);
    networkProxyDispatcher();
    resetNetworkProxyTransport();
    expect(proxies()[0].closed).toBe(true);
    expect(agents()[0].closed).toBe(true);
  });
});
