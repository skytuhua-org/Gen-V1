import { z } from 'zod';
import type { AdvisoryDatabase, AdvisoryQueryResult, PackageIdentity } from '../core/package-screening.ts';

/** Host-owned OSV advisory adapter. The maintainer-approved free provider is
 * the live OSV npm query API. Only public package name/version are sent; the
 * local inventory digest remains part of the local cache identity and is never
 * uploaded. The HTTP Date header is the live response-time attestation used as
 * the advisory snapshot time for this provider contract. */
const OSV_ADVISORY_DATABASE = 'osv.dev:npm:v1-query';
export const OSV_ADVISORY_ENDPOINT = 'https://api.osv.dev/v1/query';
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_ADVISORIES = 256;

const osvResponseSchema = z.object({
  vulns: z.array(z.object({
    id: z.string().min(1).max(128),
  }).loose()).max(MAX_ADVISORIES).optional(),
});

export interface OsvAdvisoryOptions {
  fetchImplementation?: typeof fetch;
  endpoint?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxResponseBytes?: number;
}

const unavailable = (): AdvisoryQueryResult => ({ status: 'UNAVAILABLE' });

async function boundedResponseText(response: Response, limit: number): Promise<string> {
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        try { await reader.cancel(); } catch { /* Cancellation is best-effort cleanup. */ }
        throw new Error('OSV response is too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function responseTime(headers: Headers): string | undefined {
  const value = headers.get('date');
  if (!value) return undefined;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return undefined;
  return new Date(time).toISOString();
}

/** Create the host-owned OSV npm advisory database. Transport injection is a
 * test seam; production composition must use the fixed endpoint and global
 * fetch, and plug-ins/models have no input to transport selection. */
export function createOsvAdvisoryDatabase(options: OsvAdvisoryOptions = {}): AdvisoryDatabase {
  const endpoint = options.endpoint ?? OSV_ADVISORY_ENDPOINT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) throw new Error('OSV timeout must be an integer between 1 and 30000 milliseconds.');
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1024 || maxResponseBytes > MAX_RESPONSE_BYTES) throw new Error('OSV response cap is invalid.');
  const fetcher = options.fetchImplementation ?? fetch;
  return Object.freeze({
    database: OSV_ADVISORY_DATABASE,
    async query(identity: Readonly<PackageIdentity>): Promise<AdvisoryQueryResult> {
      if (options.signal?.aborted) return unavailable();
      const controller = new AbortController();
      const stop = () => controller.abort();
      const timer = setTimeout(stop, timeoutMs);
      options.signal?.addEventListener('abort', stop, { once: true });
      try {
        // Exact public identity only. In particular, `identity.digest`, source
        // bytes, inventory rows, environment and credentials are never sent.
        const payload = {
          package: { name: identity.name, ecosystem: 'npm' },
          version: identity.version,
        };
        const response = await fetcher(endpoint, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            'user-agent': 'gen-v1-plugin-screening/1',
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
          redirect: 'error',
          credentials: 'omit',
        });
        if (!response.ok) return unavailable();
        const asOf = responseTime(response.headers);
        if (!asOf) return unavailable();
        const text = await boundedResponseText(response, maxResponseBytes);
        const parsed = osvResponseSchema.safeParse(JSON.parse(text));
        if (!parsed.success) return unavailable();
        const ids = [...new Set((parsed.data.vulns ?? []).map(row => row.id))];
        return ids.length
          ? { status: 'MATCH', advisoryIds: ids, asOf }
          : { status: 'NO_MATCH', asOf };
      } catch {
        return unavailable();
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', stop);
      }
    },
  });
}
