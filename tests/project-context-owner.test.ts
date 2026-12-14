import { afterEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  cursor: 0,
  slots: [] as unknown[],
  effect: undefined as undefined | (() => void),
}));
vi.mock('react', () => ({
  useState(initial: unknown) {
    const slot = fixture.cursor++;
    if (!(slot in fixture.slots)) fixture.slots[slot] = initial;
    return [fixture.slots[slot], (value: unknown) => { fixture.slots[slot] = typeof value === 'function' ? value(fixture.slots[slot]) : value; }];
  },
  useRef(initial: unknown) { const slot = fixture.cursor++; return fixture.slots[slot] ??= { current: initial }; },
  useCallback(fn: unknown) { return fn; },
  useLayoutEffect(effect: () => void) { effect(); },
  useEffect(effect: () => void) { fixture.effect = effect; },
}));
vi.mock('../apps/web/src/api.ts', () => {
  class ApiError extends Error {
    constructor(public code: string, message: string) { super(message); }
  }
  return {
    ApiError,
    authenticated: (send: () => Promise<Response>) => send(),
    read: async (response: Response) => {
      if (response.ok) return response.json();
      const body = await response.json() as { error?: { code?: string; message?: string } };
      throw new ApiError(body.error?.code ?? 'HTTP_ERROR', body.error?.message ?? `Request failed (${response.status})`);
    },
    // Canonical helper implementations mirroring api.ts so converted modules
    // exercise the identical pipeline under test.
    getJson: (url: string, signal?: AbortSignal) => fetch(url, { credentials: 'same-origin', cache: 'no-store', ...(signal ? { signal } : {}) }).then(async response => {
      if (response.ok) return response.json();
      const body = await response.json() as { error?: { code?: string; message?: string } };
      throw new ApiError(body.error?.code ?? 'HTTP_ERROR', body.error?.message ?? `Request failed (${response.status})`);
    }),
    postJson: (url: string, body: unknown = {}, signal?: AbortSignal) => fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'x-harness-csrf': 'csrf' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) }).then(async response => {
      if (response.ok) return response.json();
      const errBody = await response.json() as { error?: { code?: string; message?: string } };
      throw new ApiError(errBody.error?.code ?? 'HTTP_ERROR', errBody.error?.message ?? `Request failed (${response.status})`);
    }),
    mutateJson: (method: string, url: string, body: unknown = {}, signal?: AbortSignal) => fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'x-harness-csrf': 'csrf' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) }).then(async response => {
      if (response.ok) return response.json();
      const errBody = await response.json() as { error?: { code?: string; message?: string } };
      throw new ApiError(errBody.error?.code ?? 'HTTP_ERROR', errBody.error?.message ?? `Request failed (${response.status})`);
    }),
  };
});

import { loadScriptSuggestions, useProjectContext } from '../apps/web/src/project-api';

function render(project?: string, thread?: string) {
  fixture.cursor = 0;
  return useProjectContext(project, thread);
}
afterEach(() => { vi.unstubAllGlobals(); fixture.slots.length = 0; fixture.effect = undefined; });

it('does not show one thread’s project context after selecting a different thread', async () => {
  const context = { project: { id: 'project', name: 'Previous context', authority: { kind: 'local' }, createdAt: '2026-01-01T00:00:00.000Z' }, machineName: 'runner', editor: { available: false, label: '' }, branch: null, head: null, changes: { added: null, removed: null, files: null }, lineage: [], scripts: [], capabilities: { git: false, terminal: false, pullRequests: false } };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(context)));
  render('project', 'first'); fixture.effect!();
  await vi.waitFor(() => expect(render('project', 'first').context).toEqual(context));
  expect(render('project', 'second')).toMatchObject({ context: null, loading: true, error: '' });
});

it('does not show a previous project error when no project is selected', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw Error('Previous context unavailable'); }));
  render('project', 'first'); fixture.effect!();
  await vi.waitFor(() => expect(render('project', 'first').error).toBe('Previous context unavailable'));
  expect(render(undefined, 'second')).toMatchObject({ context: null, loading: false, error: '' });
});

it('rejects a semantically malformed context response instead of rendering it', async () => {
  const malformed = { project: { id: 42, name: null }, machineName: 'runner', editor: { available: false, label: '' }, branch: 'main', head: null, changes: { added: 'many', removed: null, files: null }, lineage: [{ id: 'one', title: 'T', status: 'open' }], scripts: [], capabilities: { git: 'yes', terminal: false, pullRequests: false } };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(malformed)));
  render('project', 'first'); fixture.effect!();
  await vi.waitFor(() => {
    const current = render('project', 'first');
    expect(current.loading).toBe(false);
    expect(current.error).not.toBe('');
  });
  expect(render('project', 'first').context).toBeNull();
});

it('keeps a well-formed context with typed counts and boolean capabilities', async () => {
  const context = { project: { id: 'project', name: 'Demo', authority: { kind: 'local' }, createdAt: '2026-01-01T00:00:00.000Z' }, machineName: 'runner', editor: { available: true, label: 'Code' }, branch: 'main', head: 'a'.repeat(40), changes: { added: 3, removed: 1, files: 4 }, lineage: [{ id: 'one', title: 'T', status: 'open' }], scripts: [{ id: 's', name: 'build', command: 'b' }], capabilities: { git: true, terminal: true, pullRequests: false } };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(context)));
  render('project', 'first'); fixture.effect!();
  await vi.waitFor(() => expect(render('project', 'first').context).toEqual(context));
  expect(render('project', 'first').error).toBe('');
});

it('retries a revision-changed context read once and uses the fresh response', async () => {
  const context = { project: { id: 'project', name: 'Demo', authority: { kind: 'local' }, createdAt: '2026-01-01T00:00:00.000Z' }, threadId: 'first', machineName: 'runner', editor: { available: true, label: 'Code' }, branch: 'main', head: 'a'.repeat(40), changes: { added: 0, removed: 0, files: 0 }, lineage: [], scripts: [], capabilities: { git: true, terminal: true, pullRequests: false } };
  const failure = () => Response.json({ error: { code: 'REVISION_CHANGED', message: 'Conversation metadata changed. Retry the current thread.' } }, { status: 400 });
  const request = vi.fn().mockResolvedValueOnce(failure()).mockResolvedValueOnce(Response.json(context));
  vi.stubGlobal('fetch', request);
  render('project', 'first'); fixture.effect!();
  await vi.waitFor(() => expect(render('project', 'first').context).toEqual(context));
  expect(render('project', 'first').error).toBe('');
  expect(request).toHaveBeenCalledTimes(2);
});

it('does not keep retrying a persistent revision conflict', async () => {
  const failure = () => Response.json({ error: { code: 'REVISION_CHANGED', message: 'Conversation metadata changed. Retry the current thread.' } }, { status: 400 });
  const request = vi.fn(async () => failure());
  vi.stubGlobal('fetch', request);
  render('project', 'first'); fixture.effect!();
  await vi.waitFor(() => expect(render('project', 'first').error).toBe('Conversation metadata changed. Retry the current thread.'));
  expect(render('project', 'first').context).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

it('rejects malformed script suggestion responses instead of trusting them', async () => {
  const malformed = { status: 'ok', runner: 'npm', runnerSource: 'default', multipleLockfiles: false, suggestions: [{ name: 'build', body: 'run build', command: 42 }], skipped: 0 };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(malformed)));
  await expect(loadScriptSuggestions('project')).rejects.toThrow('The project script suggestions response was malformed.');
});

it('keeps a well-formed script suggestion response', async () => {
  const value = { status: 'ok', runner: 'pnpm', runnerSource: 'lockfile', multipleLockfiles: false, suggestions: [{ name: 'build', body: 'run build', command: 'pnpm build' }], skipped: 1 };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(value)));
  await expect(loadScriptSuggestions('project')).resolves.toEqual(value);
});
