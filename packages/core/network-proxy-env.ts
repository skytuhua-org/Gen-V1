/**
 * #1531 T03 — pure env builder shared by the backend transport and the desktop
 * main process. No imports: the desktop bundle must not pull in undici.
 */
export interface NetworkProxySnapshot {
  revision: number;
  url: string | null;
  credentials: string | null;
  bypass: string[];
}

/** Serialize the credential-bearing endpoint without re-encoding stored userinfo. */
export function networkProxyEndpointFor(snapshot: NetworkProxySnapshot): string | null {
  if (!snapshot.url) return null;
  const endpoint = new URL(snapshot.url);
  if (!snapshot.credentials) return endpoint.toString();
  const separator = snapshot.credentials.indexOf(':');
  if (separator < 0) throw Error('The stored proxy credentials are invalid.');
  const user = snapshot.credentials.slice(0, separator), password = snapshot.credentials.slice(separator + 1);
  try { decodeURIComponent(user); decodeURIComponent(password); } catch { throw Error('The stored proxy credentials are invalid.'); }
  return `${endpoint.protocol}//${snapshot.credentials}@${endpoint.host}/`;
}

/** Proxy env for spawned runtime/login processes; {} when unset. */
export function networkProxyChildEnvFor(snapshot: NetworkProxySnapshot | null): NodeJS.ProcessEnv {
  if (!snapshot?.url) return {};
  const proxy = networkProxyEndpointFor(snapshot)!;
  const noProxy = snapshot.bypass.join(',');
  return { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: noProxy, http_proxy: proxy, https_proxy: proxy, no_proxy: noProxy };
}
