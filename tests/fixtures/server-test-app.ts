import { afterEach, vi } from 'vitest';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { Store } from '../../packages/storage/store.ts';
import { Service } from '../../packages/core/service.ts';
import type { RuntimeAdapter } from '../../packages/contracts/index.ts';
import { buildServer, type ServerOptions } from '../../apps/server/server.ts';

const close: (() => Promise<void>)[] = [];
afterEach(async () => { for (const action of close.splice(0)) await action(); });

type ServerTestAppBase = {
  root: string;
  store: Store;
  runtime: RuntimeAdapter;
  service: Service;
  app: Awaited<ReturnType<typeof buildServer>>;
};
type ServerTestAppOptions = {
  beforeClose?: () => void | Promise<void>;
  runtime?: RuntimeAdapter;
  serverOptions?: Omit<ServerOptions, 'port' | 'dev'> | ((context: { root: string; store: Store; runtime: RuntimeAdapter }) => Omit<ServerOptions, 'port' | 'dev'> | Promise<Omit<ServerOptions, 'port' | 'dev'>>);
  storePath?: (root: string) => string;
  recover?: boolean;
  removeRoot?: boolean | 'guarded';
  authenticate?: boolean;
  csrf?: boolean;
};
type AuthenticatedServerTestApp = ServerTestAppBase & {
  host: { host: string };
  headers: { host: string; cookie: string; 'x-harness-csrf'?: string };
};
type UnauthenticatedServerTestApp = ServerTestAppBase & {
  host: { host: string };
  headers?: undefined;
};

export async function serverTestApp(prefix: string, options?: ServerTestAppOptions & { authenticate?: never }): Promise<AuthenticatedServerTestApp>;
export async function serverTestApp(prefix: string, options: ServerTestAppOptions & { authenticate: false }): Promise<UnauthenticatedServerTestApp>;
export async function serverTestApp(prefix: string, options: ServerTestAppOptions = {}) {
  const guarded = options.removeRoot === 'guarded', base = guarded ? await realpath(tmpdir()) : tmpdir();
  const root = await mkdtemp(join(base, prefix)), store = new Store(options.storePath?.(root) ?? root);
  const runtime = options.runtime ?? { configure: () => {}, models: async () => [], invalidateModels: vi.fn(async () => {}), start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, dispose: async () => {}, history: async () => [] };
  const serverOptions = typeof options.serverOptions === 'function' ? await options.serverOptions({ root, store, runtime }) : options.serverOptions;
  const service = new Service(store, runtime);
  if (options.recover) await service.recover();
  const port = 4317, app = await buildServer(service, { port, dev: false, ...serverOptions });
  const context = { root, store, runtime, service, app };
  close.push(async () => {
    await options.beforeClose?.();
    await app.close();
    await service.dispose();
    store.close();
    if (guarded && (await realpath(root) !== resolve(root) || !root.startsWith(base + sep) || (await lstat(root)).isSymbolicLink())) throw Error('Unsafe fixture cleanup');
    if (options.removeRoot) await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const host = { host: '127.0.0.1:' + port };
  if (options.authenticate === false) return { ...context, host };
  const response = await app.inject({ url: '/api/bootstrap', headers: host }), bootstrap = response.json();
  const headers = { ...host, cookie: String(response.headers['set-cookie']).split(';')[0], ...(options.csrf === false ? {} : { 'x-harness-csrf': bootstrap.csrfToken }) };
  return { ...context, host, headers };
}
