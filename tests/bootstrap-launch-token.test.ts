import {expect, it} from 'vitest';
import {serverTestApp} from './fixtures/server-test-app.ts';

async function fixture(launchToken?: string, dev = false) {
  return (await serverTestApp('gen-launch-token-', {authenticate: false, recover: true, removeRoot: 'guarded', serverOptions: {dev, launchToken}})).app;
}
const host = {host: '127.0.0.1:4317'};

it('fails closed before minting a production session when no launch token is configured', async () => {
  const app = await fixture();
  const response = await app.inject({url: '/api/bootstrap', headers: host});
  expect(response.statusCode).toBe(503);
  expect(response.json().error.code).toBe('LAUNCH_TOKEN_UNAVAILABLE');
  expect(response.headers['set-cookie']).toBeUndefined();
});

it('issues sessions without a launch token only in development mode', async () => {
  const app = await fixture(undefined, true);
  const response = await app.inject({url: '/api/bootstrap', headers: host});
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({csrfToken: expect.any(String)});
  expect(response.headers['set-cookie']).toContain('harness_session=');
});

it('requires the desktop launch token before minting a session', async () => {
  const app = await fixture('a'.repeat(64));
  for (const headers of [host, {...host, 'x-harness-launch': 'b'.repeat(64)}, {...host, 'x-harness-launch': 'short'}]) {
    const response = await app.inject({url: '/api/bootstrap', headers});
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('LAUNCH_TOKEN_REQUIRED');
    expect(response.headers['set-cookie']).toBeUndefined();
  }
  const response = await app.inject({url: '/api/bootstrap', headers: {...host, 'x-harness-launch': 'a'.repeat(64)}});
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({csrfToken: expect.any(String)});
  expect(response.headers['set-cookie']).toContain('harness_session=');
});

it('converges replacement sessions for concurrent bootstrap requests with the same invalid cookie', async () => {
  const app = await fixture(undefined, true);
  const stale = 'harness_session=' + 'a'.repeat(64);
  const [first, second] = await Promise.all([
    app.inject({url: '/api/bootstrap', headers: {...host, cookie: stale}}),
    app.inject({url: '/api/bootstrap', headers: {...host, cookie: stale}}),
  ]);
  expect(first.statusCode).toBe(200);
  expect(second.statusCode).toBe(200);
  expect(second.headers['set-cookie']).toBe(first.headers['set-cookie']);
  expect(second.json().csrfToken).toBe(first.json().csrfToken);
  const distinct = await app.inject({url: '/api/bootstrap', headers: {...host, cookie: 'harness_session=' + 'b'.repeat(64)}});
  expect(distinct.statusCode).toBe(200);
  expect(distinct.headers['set-cookie']).not.toBe(first.headers['set-cookie']);
  const probe = await app.inject({method: 'POST', url: '/api/commands', headers: {...host, cookie: String(first.headers['set-cookie']).split(';')[0], 'x-harness-csrf': second.json().csrfToken}, payload: {}});
  expect(probe.statusCode).toBe(400);
  expect(probe.json().error.code).not.toBe('CSRF_REQUIRED');
});
