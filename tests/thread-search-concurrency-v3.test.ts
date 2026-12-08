import { expect, it } from 'vitest';
import { serverTestApp } from './fixtures/server-test-app.ts';

// H8 acceptance surface: deep-history search keeps exact substring semantics
// while large scans yield to the event loop so concurrent routes stay fast.
const seed = (store: any, threadId: string, contents: string[]) => {
  store.internal('fixture.seed', null, () => {
    store.put('thread', threadId, threadId, { id: threadId, title: threadId, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', status: 'ready', epoch: 0, runId: null, modelId: null, sessionPath: null });
    contents.forEach((content, n) => store.put('message', threadId + '-m' + n, threadId, { id: threadId + '-m' + n, threadId, role: 'assistant', content, runId: null, createdAt: '2026-01-01T00:00:00Z' }));
  });
};
const open = async (app: any) => {
  const boot = await app.inject({ url: '/api/bootstrap', headers: { host: '127.0.0.1:4317' } });
  return { host: '127.0.0.1:4317', cookie: String(boot.headers['set-cookie']).split(';')[0] };
};

it('preserves exact substring parity across mixed case, UTF-8, empty and multi-thread inputs', async () => {
  const { app, store } = await serverTestApp('harness-search-', { authenticate: false, removeRoot: true });
  seed(store, 'alpha', ['Mixed CASE needle here', 'café UTF-8 content', 'plain']);
  seed(store, 'beta', ['nothing relevant']);
  const headers = await open(app);
  const search = async (q: string, threads = 'alpha,beta') => (await app.inject({ url: `/api/threads/search?q=${encodeURIComponent(q)}&threads=${threads}`, headers })).json().threadIds;
  expect(await search('case needle')).toEqual(['alpha']);
  expect(await search('CASE NEEDLE')).toEqual(['alpha']);
  expect(await search('café')).toEqual(['alpha']);
  expect(await search('CAFÉ')).toEqual(['alpha']);
  expect(await search('absent-everywhere')).toEqual([]);
  expect((await app.inject({ url: '/api/threads/search?q=&threads=alpha', headers })).json().threadIds).toEqual([]);
  // Inaccessible/unknown threads are skipped without failing the search.
  expect(await search('needle', 'alpha,missing-thread')).toEqual(['alpha']);
  await app.close();
});

it('keeps concurrent lightweight routes responsive during a large-history scan', async () => {
  const { app, store } = await serverTestApp('harness-search-big-', { authenticate: false, removeRoot: true });
  seed(store, 'big', Array.from({ length: 20000 }, (_, n) => 'transcript line ' + n + ' ordinary words'));
  const headers = await open(app);
  await app.inject({ url: '/api/threads/search?q=warm&threads=big', headers });
  // Start a full-scan no-match search, then measure a concurrent light route.
  const scan = app.inject({ url: '/api/threads/search?q=zzz-no-match&threads=big', headers });
  const worst = await (async () => {
    let worstDelay = 0;
    for (let n = 0; n < 10; n += 1) {
      const start = performance.now();
      await app.inject({ url: '/api/bootstrap', headers });
      worstDelay = Math.max(worstDelay, performance.now() - start);
    }
    return worstDelay;
  })();
  const result = await scan;
  expect(result.statusCode).toBe(200);
  expect(result.json().threadIds).toEqual([]);
  // The scan covers 20k rows; without yields the worst light-route delay
  // approaches the whole scan duration (tens of ms). With batching, each
  // light request is served inside a handful of milliseconds.
  expect(worst).toBeLessThan(30);
  await app.close();
}, 60000);

it('matches hits in input thread order and still finds late-row matches', async () => {
  const { app, store } = await serverTestApp('harness-search-order-', { authenticate: false, removeRoot: true });
  seed(store, 'one', ['filler', 'needle at the end']);
  seed(store, 'two', ['needle at the start']);
  const headers = await open(app);
  const result = await app.inject({ url: '/api/threads/search?q=needle&threads=one,two', headers });
  expect(result.json().threadIds).toEqual(['one', 'two']);
  const reversed = await app.inject({ url: '/api/threads/search?q=needle&threads=two,one', headers });
  expect(reversed.json().threadIds).toEqual(['two', 'one']);
  await app.close();
});
