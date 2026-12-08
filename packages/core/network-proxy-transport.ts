import { Agent, ProxyAgent, type Dispatcher } from 'undici';
import { bypassesHost, type NetworkProxySettings } from './network-proxy-settings.ts';
import { networkProxyChildEnvFor, networkProxyEndpointFor, type NetworkProxySnapshot } from './network-proxy-env.ts';

/**
 * #1531 T03 — scoped proxy transport for host fetch lanes and spawned workers.
 * Bound once per profile at service startup and refreshed after each policy
 * write: revision-snapshotted so admitted work keeps its revision and new work
 * picks up the saved one. Bypasses (incl. mandatory local) always go direct;
 * non-bypassed http(s) origins go through the configured upstream with
 * credentials confined to the CONNECT hop. Never mutates global dispatcher
 * or process.env.
 */

let settingsRef: NetworkProxySettings | null = null;
let snapshot: NetworkProxySnapshot | null = null;
let direct: Agent | null = null;
let upstream: ProxyAgent | null = null;
let upstreamRevision = -1;
let refreshQueue: Promise<void> = Promise.resolve();

/** Bind a profile's policy store and load the initial snapshot. */
export async function initNetworkProxyTransport(settings: NetworkProxySettings) {
  settingsRef = settings;
  await refreshNetworkProxyTransport();
}
/** Re-read the policy snapshot; call after every successful save/remove.
 *  An unreadable/corrupt policy keeps the last good snapshot (or unset) — the
 *  settings route surfaces NETWORK_PROXY_UNAVAILABLE to the caller; transport
 *  never downgrades a working proxy and never crashes the host. */
export function refreshNetworkProxyTransport(): Promise<void> {
  const operation = refreshQueue.then(async () => {
    const bound = settingsRef;
    if (!bound) return;
    try {
      const next = await bound.policy();
      if (settingsRef !== bound) return;
      snapshot = next;
      if (!snapshot.url) retireUpstream();
    } catch { /* keep last good snapshot */ }
  });
  refreshQueue = operation.catch(() => {});
  return operation;
}

const closeRetired = (agent: Agent | ProxyAgent | null) => {
  if (!agent) return;
  try { void agent.close().catch(() => {}); } catch { /* retired-agent cleanup must not fault new policy work */ }
};
function retireUpstream() {
  const retired = upstream;
  upstream = null; upstreamRevision = -1;
  closeRetired(retired);
}

const ensureAgents = () => {
  if (!snapshot || !snapshot.url || upstreamRevision === snapshot.revision) return;
  const replacement = new ProxyAgent({ uri: networkProxyEndpointFor(snapshot)! });
  const retired = upstream;
  upstream = replacement; upstreamRevision = snapshot.revision;
  direct ??= new Agent();
  closeRetired(retired);
};

/** Dispatcher for a single request init; undefined = default/global (no policy). */
export function networkProxyDispatcher(): Dispatcher | undefined {
  if (!snapshot?.url) return undefined;
  ensureAgents();
  const up = upstream!, dir = direct!, bypass = snapshot.bypass;
  const originOf = (origin: string | URL) => {
    const u = typeof origin === 'string' ? new URL(origin) : origin;
    return { host: u.hostname, port: u.port ? +u.port : (u.protocol === 'https:' ? 443 : 80) };
  };
  return {
    dispatch: (opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) => {
      const { host, port } = originOf(opts.origin as string | URL);
      return (bypassesHost(bypass, host, port) ? dir : up).dispatch(opts, handler);
    },
    close: () => Promise.resolve(),
    destroy: (err: Error | null, cb: (e: Error | null) => void) => { cb(err); return Promise.resolve(); },
  } as unknown as Dispatcher;
}

/** fetch with the current revision's dispatcher injected per call (never global). */
export const networkProxyFetch: typeof fetch = (input, init?) =>
  fetch(input, { ...init, dispatcher: networkProxyDispatcher() } as RequestInit);

/** Proxy env for spawned runtime/login processes; empty object when unset. */
export function networkProxyChildEnv(): NodeJS.ProcessEnv {
  return networkProxyChildEnvFor(snapshot);
}

/** Test seam: reset cached snapshot/agents. */
export function resetNetworkProxyTransport() {
  const retiredUpstream = upstream, retiredDirect = direct;
  settingsRef = null; snapshot = null; upstream = null; direct = null; upstreamRevision = -1;
  closeRetired(retiredUpstream); closeRetired(retiredDirect);
}
