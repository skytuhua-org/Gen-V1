import { chromium, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createProtectedHermesService } from '../../apps/server/effect-service.ts';
import { createHermesService } from '../../apps/server/hermes-service.ts';
import { launchHost, type RunningHost } from '../../apps/server/host.ts';
import { workspaceHost } from '../../apps/server/workspace-host.ts';
import type { RuntimeAdapter, RuntimeCallbacks, StartRun, Thread } from '../../packages/contracts/index.ts';
import type { Service } from '../../packages/core/service.ts';
import type { Store } from '../../packages/storage/store.ts';

// The complete app in a throwaway profile: production host and service
// composition, the original Python engine, SQLite and the built web files
// (`pnpm build` first). Only the connection to the model provider is scripted.

export interface ModelRequest { prompt: string; turn: number; modelId: string; accountId: string | null }
export type ModelReply = string | { text: string; error?: string; usage?: Record<string, number | null>; chunkMs?: number };
export type ScriptedModel = (request: ModelRequest) => ModelReply | Promise<ModelReply>;
export interface RealAppOptions {
  model: ScriptedModel;
  /** Project files. The project is a Git repository unless `git` is false. */
  files?: Record<string, string | Buffer>; git?: boolean;
  models?: { id: string; name: string }[];
  settings?: Record<string, unknown>;
  /** Runs before the first start, for example to place plug-ins in `<base>/plugins`. */
  prepare?: (base: string) => Promise<void>;
}

/** A tool call as the engine reads it from model text. */
export const toolCall = (name: string, args: unknown) => `<tool_call>${JSON.stringify({ id: 'call-' + randomUUID().slice(0, 8), type: 'function', function: { name, arguments: JSON.stringify(args) } })}</tool_call>`;
/** Most host tools are deferred: the engine only accepts them through its `tool_call` bridge. */
export const hostTool = (name: string, args: unknown) => toolCall('tool_call', { calls: [{ name, arguments: args }] });

export const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
export async function until<T>(read: () => T | Promise<T>, label: string, ms = 60_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    if (Date.now() > end) throw Error('Timed out: ' + label);
    await sleep(50);
  }
}
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
  const { port } = server.address() as { port: number };
  await new Promise(done => server.close(done));
  return port;
}

export async function startRealApp(options: RealAppOptions) {
  const base = await mkdtemp(join(tmpdir(), 'gen-real-app-')), project = join(base, 'project'), dataDir = join(base, 'data');
  await mkdir(project);
  for (const [name, content] of Object.entries(options.files ?? { 'server.ts': 'export const port = 3000;\n' })) {
    await mkdir(dirname(join(project, name)), { recursive: true });
    await writeFile(join(project, name), content);
  }
  if (options.git !== false) {
    const git = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { windowsHide: true });
    git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
    git('add', '.'); git('commit', '-qm', 'Initial');
  }
  await options.prepare?.(base);
  const models = (options.models ?? [{ id: 'openai/scripted', name: 'Scripted model' }]).map(model => ({ ...model, provider: model.id.split('/')[0]! }));
  const requests: ModelRequest[] = [];

  function native(): RuntimeAdapter {
    let callbacks!: RuntimeCallbacks, stopped = false;
    return {
      configure: value => { callbacks = value; }, models: async () => models,
      start: async (input: StartRun) => {
        const request = { prompt: input.prompt, turn: requests.length + 1, modelId: input.modelId, accountId: input.accountId ?? null };
        requests.push(request);
        const emit = (event: { type: string; [key: string]: unknown }) => { if (!stopped) callbacks.onEvent({ ...input, ...event }); };
        void (async () => {
          // A local model runs outside the engine and records its own session, as the real driver does.
          if (input.modelId.startsWith('local-openai/')) emit({ type: 'session', sessionPath: join(dataDir, 'official', input.threadId + '.json') });
          emit({ type: 'input.processing', inputIds: input.inputIds ?? [input.inputId] });
          const value = await options.model(request), reply = typeof value === 'string' ? { text: value } : value, messageId = randomUUID();
          const usage = { inputTokens: Math.ceil(input.prompt.length / 4), outputTokens: Math.ceil(reply.text.length / 4), contextTokens: Math.ceil(input.prompt.length / 4), contextWindow: 200_000, cost: null, ...reply.usage };
          for (let at = 0; at < reply.text.length && !stopped; at += 24) {
            emit({ type: 'assistant.delta', messageId, delta: reply.text.slice(at, at + 24) });
            if (reply.chunkMs) await sleep(reply.chunkMs);
          }
          if (reply.error) emit({ type: 'error', message: reply.error }); else emit({ type: 'assistant.message', messageId, content: reply.text });
          emit({ type: 'usage', usage }); emit({ type: 'settled' });
        })().catch(error => { emit({ type: 'error', message: String(error) }); emit({ type: 'settled' }); });
      },
      followUp: async () => {}, cancel: async () => { stopped = true; }, compact: async () => {}, history: async () => [], dispose: async () => { stopped = true; },
    };
  }

  const launchToken = randomUUID().replaceAll('-', '').repeat(2);
  let host!: RunningHost, store!: Store, service!: Service, origin = '', browser: Browser | undefined, headers: Record<string, string> | undefined;
  async function start() {
    const port = await freePort(), widgetPort = await freePort();
    origin = `http://127.0.0.1:${port}`; headers = undefined;
    host = await launchHost({ dataDir, port, widgetPort, dev: false, launchToken, pluginDir: join(base, 'plugins') }, {
      createRuntime: () => native(),
      createService: async (nextStore, runtime, serviceOptions) => {
        store = nextStore;
        return service = await createProtectedHermesService(nextStore, runtime, serviceOptions, { createService: (s, n, o) => createHermesService(s, n, o, { createNativeRuntime: native }) });
      },
    });
  }
  await start();

  /** A call through the real HTTP boundary, with the page's cookie and CSRF rules. */
  async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    if (!headers) {
      const boot = await fetch(origin + '/api/bootstrap', { headers: { 'x-harness-launch': launchToken } });
      headers = { cookie: boot.headers.get('set-cookie')!.split(';')[0]!, 'x-harness-csrf': (await boot.json() as { csrfToken: string }).csrfToken, origin };
    }
    const reply = await fetch(origin + path, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await reply.text();
    let parsed: unknown = text;
    try { parsed = JSON.parse(text); } catch { /* plain text */ }
    return { status: reply.status, body: parsed as T };
  }
  const send = async <T = unknown>(type: string, payload: Record<string, unknown> = {}, threadId?: string): Promise<T> => (await service.command({ id: randomUUID(), type, payload, ...(threadId ? { threadId } : {}) })).result as T;

  try {
    const connected = await workspaceHost(service).projects.connect({ id: randomUUID(), type: 'workspace.project.connect', payload: { name: 'project', path: project } });
    const projectId = (connected.result as { connectedProjectId: string }).connectedProjectId;
    await send('settings.update', { modelId: models[0]!.id, theme: 'dark', preferences: { learningEnabled: false }, ...options.settings });
    const thread = (threadId: string) => store.get<Thread>('thread', threadId)!;
    return {
      base, project, dataDir, projectId, requests, api, send,
      get store() { return store; }, get service() { return service; }, get origin() { return origin; },
      thread,
      newThread: (title: string, payload: Record<string, unknown> = {}) => send<Thread>('thread.create', { title, projectId, ...payload }),
      messages: (threadId: string) => store.snapshot().messages.filter(message => message.threadId === threadId).map(message => ({ role: message.role, content: message.content })),
      /** Sends a message and waits until the thread has no run left. */
      async ask(threadId: string, content: string, payload: Record<string, unknown> = {}) {
        const before = requests.length;
        await send('message.send', { content, modelId: models[0]!.id, ...payload }, threadId);
        await until(() => requests.length > before || thread(threadId).status === 'failed', 'the first model request');
        await until(() => !thread(threadId).runId, 'the run to finish', 90_000);
      },
      /** A page in the real web app, signed in the way the desktop window is. */
      async open(size = { width: 1920, height: 1080 }): Promise<Page> {
        browser ??= await chromium.launch();
        const page = await browser.newPage({ viewport: size });
        page.setDefaultTimeout(10_000);
        await page.context().setExtraHTTPHeaders({ 'x-harness-launch': launchToken });
        await page.goto(origin + '/');
        return page;
      },
      /** Closes the host and starts it again on the same profile. */
      async restart() { await host.close(); await start(); },
      async close() {
        await browser?.close();
        await host.close().finally(() => rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {}));
      },
    };
  } catch (error) {
    await host.close().catch(() => {});
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
    throw error;
  }
}
export type RealApp = Awaited<ReturnType<typeof startRealApp>>;
