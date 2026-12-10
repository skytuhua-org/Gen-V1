import {afterEach, beforeEach, expect, it, vi} from 'vitest';

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

const bootstrap = {csrfToken: 'token', widgetOrigin: 'http://localhost:4318'};
const route = (pathname: string, body: unknown) => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/bootstrap') return Response.json(bootstrap);
    const path = new URL(url, 'http://local').pathname;
    const hit = path === pathname || path.startsWith(pathname + '/') || path.includes(pathname);
    return Response.json(hit ? body : {});
  }));
};

it('accepts well-formed responses for the guarded endpoints', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/bootstrap') return Response.json(bootstrap);
    const path = new URL(url, 'http://local').pathname;
    if (path === '/api/snapshot') return Response.json({seq: 1, threads: [], messages: [], artifacts: [], userStates: [], data: [], requests: [], operations: [], resources: [], usage: {}, settings: {theme: 'dark'}, activeThreadId: null});
    if (path === '/api/shell-settings') return Response.json({theme: 'dark', preferences: {chatWidth: 'full'}});
    if (path === '/api/commands') return Response.json({commandId: 'c1', eventSeq: 2, result: {ok: true}});
    if (path.endsWith('/mount')) return Response.json({url: 'http://localhost:4318/widget/a/1?ticket=t#token=tok&mountId=m', token: 'tok', mountId: 'm', revision: 1});
    if (path.includes('/credentials/')) return Response.json({present: true, version: 3, expiresAt: null});
    if (path === '/api/composer-prediction') return Response.json({suggestion: 'hi', replyId: 'r', modelId: 'm'});
    if (path === '/api/models') return Response.json({models: [{id: 'm', provider: 'p', name: 'Model'}]});
    if (path.endsWith('/tree')) return Response.json({path: '', entries: [{name: 'a', path: 'a', kind: 'file', bytes: 1}], truncated: false});
    if (path.endsWith('/messages')) return Response.json({messages: [{id: 'x', threadId: 't', role: 'assistant', content: 'c', createdAt: 'now', runId: null}], truncated: 0});
    if (path === '/api/threads/search') return Response.json({threadIds: ['t']});
    return Response.json({});
  }));
  const api = await import('../apps/web/src/api.ts');
  await expect(api.getSnapshot()).resolves.toMatchObject({seq: 1});
  await expect(api.getShellSettings()).resolves.toMatchObject({theme: 'dark'});
  await expect(api.command('noop')).resolves.toMatchObject({commandId: 'c1'});
  await expect(api.getWidgetMount('a')).resolves.toMatchObject({mountId: 'm'});
  await expect(api.getCredentialSlot({artifactId: 'a', threadId: 't', revision: 1}, 'key')).resolves.toMatchObject({present: true});
  await expect(api.getComposerPrediction({threadId: 't', replyId: 'r', modelId: 'm'}, new AbortController().signal)).resolves.toMatchObject({replyId: 'r'});
  await expect(api.getModels()).resolves.toMatchObject({models: [{id: 'm'}]});
  await expect(api.getResourceTree('r')).resolves.toMatchObject({truncated: false});
  await expect(api.getThreadMessages('t')).resolves.toMatchObject({truncated: 0});
  await expect(api.searchThreadMessages('q', ['t'])).resolves.toEqual({threadIds: ['t']});
});

const snapshotBody = {seq: 1, threads: [], messages: [], artifacts: [], userStates: [], data: [], requests: [], operations: [], resources: [], usage: {}, settings: {}, activeThreadId: null};
const validUsage = {contextTokens: 1, contextWindow: 10, inputTokens: 1, outputTokens: 1, cost: null, activity: 'idle', sessionPercent: null, weeklyPercent: null};
const validModelObservation = {
  version: 1, requestId: 'request-1',
  owner: {threadId: 't', runId: 'r', epoch: 1, sequence: 1, inputIds: [], phase: 'foreground'},
  binding: {providerId: 'p', modelId: 'p/m', accountId: null},
  timings: {queued: 0, acquired: 0, runtimeReady: 0, requestSent: 0, firstProviderDelta: null, firstPublicDelta: null, settled: 1, teardownConfirmed: 1},
  usage: {inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, cost: null},
  usageConvention: 'unreported', measurementSource: 'test', outcome: 'completed',
};

it('accepts valid snapshot-critical nested state and preserves message extension fields', async () => {
  route('/api/snapshot', {
    ...snapshotBody,
    messages: [{id: 'm', threadId: 't', role: 'assistant', content: 'hello', createdAt: 'now', runId: null, sourceRefs: [{kind: 'synthetic'}]}],
    usage: {t: validUsage}, modelRequests: {t: [validModelObservation]},
  });
  const api = await import('../apps/web/src/api.ts');
  await expect(api.getSnapshot()).resolves.toMatchObject({
    messages: [{id: 'm', sourceRefs: [{kind: 'synthetic'}]}],
    usage: {t: {activity: 'idle'}}, modelRequests: {t: [{requestId: 'request-1'}]},
  });
});

it('accepts supported partial pre-ledger usage rows while preserving their shape', async () => {
  route('/api/snapshot', {...snapshotBody, usage: {t: {inputTokens: 3}}});
  const api = await import('../apps/web/src/api.ts');
  await expect(api.getSnapshot()).resolves.toMatchObject({usage: {t: {inputTokens: 3}}});
});

it('preserves composer enhancement usage in the first-party API helper', async () => {
  const body = {draft: 'improved', usedProjectContext: true, usage: {inputTokens: 20, outputTokens: 8, cacheReadTokens: 12, cacheWriteTokens: 2, cost: 0.001}};
  route('/api/composer-enhance', body);
  const api = await import('../apps/web/src/api.ts');
  await expect(api.postComposerEnhance({draft: 'original', target: {kind: 'new', modelId: 'openai/model'}}, new AbortController().signal)).resolves.toEqual(body);
});

it('preserves composer prediction usage in the first-party API helper', async () => {
  const body = {suggestion: 'next', replyId: 'r', modelId: 'm', usage: {inputTokens: 18, outputTokens: 5, cacheReadTokens: 11, cacheWriteTokens: 2, cost: 0.001}};
  route('/api/composer-prediction', body);
  const api = await import('../apps/web/src/api.ts');
  await expect(api.getComposerPrediction({threadId: 't', replyId: 'r', modelId: 'm'}, new AbortController().signal)).resolves.toEqual(body);
});

it.each([
  ['snapshot missing collections', '/api/snapshot', {seq: 1}, (api: typeof import('../apps/web/src/api.ts')) => api.getSnapshot()],
  ['snapshot non-numeric seq', '/api/snapshot', {...snapshotBody, seq: 'x'}, (api: typeof import('../apps/web/src/api.ts')) => api.getSnapshot()],
  ['snapshot fractional seq', '/api/snapshot', {...snapshotBody, seq: 1.5}, (api: typeof import('../apps/web/src/api.ts')) => api.getSnapshot()],
  ['snapshot message object content', '/api/snapshot', {...snapshotBody, messages: [{id: 'm', threadId: 't', role: 'assistant', content: {bad: true}, createdAt: 'now', runId: null}]}, (api: typeof import('../apps/web/src/api.ts')) => api.getSnapshot()],
  ['snapshot usage malformed scalar', '/api/snapshot', {...snapshotBody, usage: {t: {...validUsage, contextTokens: '1'}}}, (api: typeof import('../apps/web/src/api.ts')) => api.getSnapshot()],
  ['snapshot usage unsupported activity', '/api/snapshot', {...snapshotBody, usage: {t: {...validUsage, activity: 'waiting'}}}, (api: typeof import('../apps/web/src/api.ts')) => api.getSnapshot()],
  ['snapshot model observation incompatible revision', '/api/snapshot', {...snapshotBody, modelRequests: {t: [{...validModelObservation, version: 2}]}}, (api: typeof import('../apps/web/src/api.ts')) => api.getSnapshot()],
  ['shell settings bad theme', '/api/shell-settings', {theme: 'sepia'}, (api: typeof import('../apps/web/src/api.ts')) => api.getShellSettings()],
  ['command receipt missing id', '/api/commands', {eventSeq: 1}, (api: typeof import('../apps/web/src/api.ts')) => api.command('noop')],
  ['command receipt fractional seq', '/api/commands', {commandId: 'c', eventSeq: 1.5, result: null}, (api: typeof import('../apps/web/src/api.ts')) => api.command('noop')],
  ['widget mount non-http url', '/mount', {url: 'javascript:alert(1)', token: 't', mountId: 'm', revision: 1}, (api: typeof import('../apps/web/src/api.ts')) => api.getWidgetMount('a')],
  ['widget mount foreign origin', '/mount', {url: 'https://evil.example/widget/a/1#token=t&mountId=m', token: 't', mountId: 'm', revision: 1}, (api: typeof import('../apps/web/src/api.ts')) => api.getWidgetMount('a')],
  ['widget mount missing token', '/mount', {url: 'http://localhost:4318/widget/a/1', mountId: 'm', revision: 1}, (api: typeof import('../apps/web/src/api.ts')) => api.getWidgetMount('a')],
  ['credential metadata bad version', '/credentials/key', {present: true, version: -1, expiresAt: null}, (api: typeof import('../apps/web/src/api.ts')) => api.getCredentialSlot({artifactId: 'a', threadId: 't', revision: 1}, 'key')],
  ['prediction missing model', '/api/composer-prediction', {suggestion: null, replyId: 'r'}, (api: typeof import('../apps/web/src/api.ts')) => api.getComposerPrediction({threadId: 't', replyId: 'r', modelId: 'm'}, new AbortController().signal)],
  ['enhancement malformed usage', '/api/composer-enhance', {draft: 'x', usedProjectContext: true, usage: {inputTokens: '20'}}, (api: typeof import('../apps/web/src/api.ts')) => api.postComposerEnhance({draft: 'x', target: {kind: 'new', modelId: 'm'}}, new AbortController().signal)],
  ['prediction malformed usage', '/api/composer-prediction', {suggestion: null, replyId: 'r', modelId: 'm', usage: {cacheReadTokens: '11'}}, (api: typeof import('../apps/web/src/api.ts')) => api.getComposerPrediction({threadId: 't', replyId: 'r', modelId: 'm'}, new AbortController().signal)],
  ['models entry missing name', '/api/models', {models: [{id: 'm', provider: 'p'}]}, (api: typeof import('../apps/web/src/api.ts')) => api.getModels()],
  ['resource entry bad kind', '/tree', {path: '', entries: [{name: 'a', path: 'a', kind: 'symlink', bytes: 1}], truncated: false}, (api: typeof import('../apps/web/src/api.ts')) => api.getResourceTree('r')],
  ['message bad role', '/messages', {messages: [{id: 'x', threadId: 't', role: 'system', content: 'c', createdAt: 'n', runId: null}], truncated: 0}, (api: typeof import('../apps/web/src/api.ts')) => api.getThreadMessages('t')],
  ['search non-array', '/api/threads/search', {threadIds: 't'}, (api: typeof import('../apps/web/src/api.ts')) => api.searchThreadMessages('q', ['t'])],
] as const)('rejects malformed %s', async (_name, endpoint, body, call) => {
  route(endpoint, body);
  const api = await import('../apps/web/src/api.ts');
  await expect(call(api)).rejects.toMatchObject({code: 'INVALID_RESPONSE'});
});

it('rejects a bootstrap response without a CSRF token', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input) === '/api/bootstrap' ? Response.json({widgetOrigin: 'http://localhost:4318'}) : Response.json({})));
  const api = await import('../apps/web/src/api.ts');
  await expect(api.getSnapshot()).rejects.toMatchObject({code: 'INVALID_RESPONSE'});
});
