import { afterEach, describe, expect, it, vi } from 'vitest';
import { dependencyCapability, dependencyResult, dependencyScanStatus } from '../apps/web/src/dependency-check-api.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stubBootstrappedFetch(responses: Response[]) {
  let index = 0;
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/api/bootstrap')) return jsonResponse({ csrfToken: 'test-csrf' });
    const next = responses[index++];
    if (!next) throw new Error(`Unexpected fetch #${index} to ${url}`);
    return next;
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('dependency-check web response validation (#3782 T04)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns null only for 404 and surfaces 403/429/500 errors from dependencyResult', async () => {
    stubBootstrappedFetch([
      jsonResponse({ error: { code: 'NOT_FOUND', message: 'No scan yet' } }, 404),
      jsonResponse({ error: { code: 'FORBIDDEN', message: 'Denied' } }, 403),
      jsonResponse({ error: { code: 'RATE_LIMITED', message: 'Slow down' } }, 429),
      jsonResponse({ error: { code: 'INTERNAL', message: 'Server error' } }, 500),
    ]);

    await expect(dependencyResult('proj-1', 'thread-1')).resolves.toBeNull();
    await expect(dependencyResult('proj-1', 'thread-1')).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Denied' });
    await expect(dependencyResult('proj-1', 'thread-1')).rejects.toMatchObject({ code: 'RATE_LIMITED', message: 'Slow down' });
    await expect(dependencyResult('proj-1', 'thread-1')).rejects.toMatchObject({ code: 'INTERNAL', message: 'Server error' });
  });

  it('accepts valid dependency-check payloads and rejects malformed responses', async () => {
    const validResult = {
      scanId: 'scan-1',
      status: 'complete',
      checkedAt: '2026-12-13T00:00:00.000Z',
      scopeKey: 'scope-1',
      inputDigest: 'a'.repeat(64),
      fresh: true,
      coverage: [],
      queriedCount: 0,
      findings: [],
      remoteAlerts: [],
      remoteAlertState: 'not_requested',
    };
    stubBootstrappedFetch([
      jsonResponse({ available: true, sources: { osv: true, github: false } }),
      jsonResponse({ available: 'yes' }),
      jsonResponse(validResult),
      jsonResponse({ ...validResult, inputDigest: 'not-a-sha256' }),
      jsonResponse({ id: 'op-1', status: 'running' }),
      jsonResponse({ id: 'op-1', status: 'bogus' }),
    ]);

    await expect(dependencyCapability('proj-1', 'thread-1')).resolves.toEqual({ available: true, sources: { osv: true, github: false } });
    await expect(dependencyCapability('proj-1', 'thread-1')).rejects.toThrow(/capability response is invalid/i);
    await expect(dependencyResult('proj-1', 'thread-1')).resolves.toEqual(validResult);
    await expect(dependencyResult('proj-1', 'thread-1')).rejects.toThrow(/result response is invalid/i);
    await expect(dependencyScanStatus('proj-1', 'thread-1', 'op-1')).resolves.toEqual({ id: 'op-1', status: 'running' });
    await expect(dependencyScanStatus('proj-1', 'thread-1', 'op-1')).rejects.toThrow(/status response is invalid/i);
  });
});
