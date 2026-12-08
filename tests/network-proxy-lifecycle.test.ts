import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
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
import { networkProxyChildEnvFor } from '../packages/core/network-proxy-env.ts';
import { NetworkProxySettings } from '../packages/core/network-proxy-settings.ts';
import {
  initNetworkProxyTransport,
  networkProxyDispatcher,
  networkProxyChildEnv,
  refreshNetworkProxyTransport,
  resetNetworkProxyTransport,
} from '../packages/core/network-proxy-transport.ts';

const stubCodec = { protect: async (value: string) => `enc(${value})`, unprotect: async (value: string) => value.slice(4, -1) };
const agents = () => (Agent as unknown as { instances: { closed: boolean }[] }).instances;
const proxies = () => (ProxyAgent as unknown as { instances: { closed: boolean; uri: string }[] }).instances;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gen-proxy-lifecycle-'));
  agents().length = 0; proxies().length = 0;
  resetNetworkProxyTransport();
});
afterEach(async () => {
  resetNetworkProxyTransport();
  await rm(dir, { recursive: true, force: true });
});

describe('network proxy credential and agent lifecycle', () => {
  it('preserves percent-encoded proxy userinfo exactly once in child process env', () => {
    const env = networkProxyChildEnvFor({ revision: 1, url: 'http://proxy.corp:3128', credentials: 'user%40corp:p%3A%2F', bypass: [] });
    expect(env.HTTP_PROXY).toBe('http://user%40corp:p%3A%2F@proxy.corp:3128/');
    expect(env.HTTP_PROXY).not.toContain('%25');
  });

  it('passes single-encoded credentials to the upstream transport', async () => {
    const settings = new NetworkProxySettings(dir, stubCodec);
    await settings.save({ baseRevision: 0, url: 'http://user%40corp:p%3A%2F@proxy.corp:3128', bypass: [] });
    await initNetworkProxyTransport(settings);
    expect(networkProxyDispatcher()).toBeDefined();
    expect(proxies()).toHaveLength(1);
    expect(proxies()[0].uri).toBe('http://user%40corp:p%3A%2F@proxy.corp:3128/');
  });

  it('closes replaced and removed upstream agents without closing the shared direct agent', async () => {
    const settings = new NetworkProxySettings(dir, stubCodec);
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

  it('serializes refreshes so an earlier read cannot overwrite a newer revision', async () => {
    const pending: Array<(value: { revision: number; url: string | null; credentials: string | null; bypass: string[] }) => void> = [];
    const settings = { policy: vi.fn(() => new Promise<{ revision: number; url: string | null; credentials: string | null; bypass: string[] }>(resolve => pending.push(resolve))) } as unknown as NetworkProxySettings;
    const first = initNetworkProxyTransport(settings);
    const second = refreshNetworkProxyTransport();
    await vi.waitFor(() => expect(settings.policy).toHaveBeenCalledTimes(1));
    expect(settings.policy).toHaveBeenCalledTimes(1);
    pending[0]({ revision: 1, url: 'http://one.corp:1', credentials: null, bypass: [] });
    await vi.waitFor(() => expect(settings.policy).toHaveBeenCalledTimes(2));
    pending[1]({ revision: 2, url: 'http://two.corp:2', credentials: null, bypass: [] });
    await Promise.all([first, second]);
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
    const settings = new NetworkProxySettings(dir, stubCodec);
    await settings.save({ baseRevision: 0, url: 'http://one.corp:1', bypass: [] });
    await initNetworkProxyTransport(settings);
    networkProxyDispatcher();
    resetNetworkProxyTransport();
    expect(proxies()[0].closed).toBe(true);
    expect(agents()[0].closed).toBe(true);
  });
});
