import { afterEach, vi } from 'vitest';
import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { Store } from '../../packages/storage/store.ts';
import { Service, type ServiceOptions } from '../../packages/core/service.ts';
import type { RuntimeAdapter } from '../../packages/contracts/index.ts';
import { buildServer, type ServerOptions } from '../../apps/server/server.ts';

const close: (() => Promise<void>)[] = [];
afterEach(async () => { for (const action of close.splice(0)) await action(); });

export function testRuntimeAdapter(overrides: Partial<RuntimeAdapter> = {}): RuntimeAdapter {
  return { configure: () => {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {}, ...overrides };
}

const emptyRuntime = (): RuntimeAdapter => testRuntimeAdapter({ invalidateModels: vi.fn(async () => {}) });

type ServerTestAppBase = {
  root: string;
  store: Store;
  runtime: RuntimeAdapter;
  service: Service;
  app: Awaited<ReturnType<typeof buildServer>>;
};
type ServerTestServerOptions = Omit<ServerOptions, 'port' | 'dev'> & { dev?: ServerOptions['dev'] };
type ServerTestServiceContext = { root: string; store: Store; runtime: RuntimeAdapter; service: Service };
type ServerTestAppOptions = {
  beforeClose?: () => void | Promise<void>;
  beforeBuild?: (context: ServerTestServiceContext) => void | Promise<void>;
  afterServiceDispose?: () => void | Promise<void>;
  ignoreServiceDisposeError?: boolean;
  runtime?: RuntimeAdapter;
  service?: (context: { root: string; store: Store; runtime: RuntimeAdapter }) => Service | Promise<Service>;
  serviceOptions?: ServiceOptions | ((context: { root: string; store: Store; runtime: RuntimeAdapter }) => ServiceOptions | Promise<ServiceOptions>);
  disposeService?: boolean;
  serverOptions?: ServerTestServerOptions | ((context: { root: string; store: Store; runtime: RuntimeAdapter }) => ServerTestServerOptions | Promise<ServerTestServerOptions>);
  storePath?: (root: string) => string;
  existingStore?: { root: string; store: Store };
  recover?: boolean;
  removeRoot?: boolean | 'guarded';
  authenticate?: boolean;
  csrf?: boolean;
  port?: number;
};
type AuthenticatedServerTestApp = ServerTestAppBase & {
  host: { host: string };
  headers: { host: string; cookie: string; 'x-harness-csrf'?: string };
  csrfToken: string;
};
type UnauthenticatedServerTestApp = ServerTestAppBase & {
  host: { host: string };
  headers?: undefined;
};

export async function serverTestApp(prefix: string, options?: ServerTestAppOptions & { authenticate?: never }): Promise<AuthenticatedServerTestApp>;
export async function serverTestApp(prefix: string, options: ServerTestAppOptions & { authenticate: false }): Promise<UnauthenticatedServerTestApp>;
export async function serverTestApp(prefix: string, options: ServerTestAppOptions = {}) {
  const guarded = options.removeRoot === 'guarded', base = guarded ? await realpath(tmpdir()) : tmpdir();
  const root = options.existingStore?.root ?? await mkdtemp(join(base, prefix));
  const store = options.existingStore?.store ?? new Store(options.storePath?.(root) ?? root);
  const runtime = options.runtime ?? emptyRuntime();
  const serverOptions = typeof options.serverOptions === 'function' ? await options.serverOptions({ root, store, runtime }) : options.serverOptions;
  const serviceOptions = typeof options.serviceOptions === 'function' ? await options.serviceOptions({ root, store, runtime }) : options.serviceOptions;
  const service = options.service ? await options.service({ root, store, runtime }) : new Service(store, runtime, serviceOptions);
  if (options.recover) await service.recover();
  await options.beforeBuild?.({ root, store, runtime, service });
  const port = options.port ?? 4317, app = await buildServer(service, { port, dev: false, ...serverOptions });
  const context = { root, store, runtime, service, app };
  close.push(async () => {
    try {
      await options.beforeClose?.();
      await app.close();
      if (options.disposeService !== false) {
        if (options.ignoreServiceDisposeError) await service.dispose().catch(() => {}); else await service.dispose();
      }
      await options.afterServiceDispose?.();
    } finally {
      store.close();
      if (guarded && (await realpath(root) !== resolve(root) || !root.startsWith(base + sep) || (await lstat(root)).isSymbolicLink())) throw Error('Unsafe fixture cleanup');
      if (options.removeRoot) await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });
  const host = { host: '127.0.0.1:' + port };
  if (options.authenticate === false) return { ...context, host };
  const response = await app.inject({ url: '/api/bootstrap', headers: host }), bootstrap = response.json();
  const csrfToken = String(bootstrap.csrfToken);
  const headers = { ...host, cookie: String(response.headers['set-cookie']).split(';')[0], ...(options.csrf === false ? {} : { 'x-harness-csrf': csrfToken }) };
  return { ...context, host, headers, csrfToken };
}

type ServiceTestFixtureOptions = {
  storePath?: (root: string) => string;
  runtime?: RuntimeAdapter | ((context: { root: string; store: Store }) => RuntimeAdapter);
  serviceOptions?: ServiceOptions;
  removeRoot?: boolean;
  disposeService?: boolean;
  cleanup?: (() => void | Promise<void>)[];
  removeRootRetries?: number;
  removeRootRetryDelay?: number;
  ignoreServiceDisposeError?: boolean;
  afterServiceDispose?: () => void | Promise<void>;
  ignoreStoreCloseError?: boolean;
  realpath?: boolean;
  guardRoot?: boolean;
  keepRootOnClose?: boolean;
};

export function serviceTestFixture(prefix: string, options: ServiceTestFixtureOptions = {}) {
  const base = options.realpath || options.guardRoot ? realpathSync(tmpdir()) : tmpdir();
  const root = mkdtempSync(join(base, prefix)), store = new Store(options.storePath?.(root) ?? root);
  const runtime = (typeof options.runtime === 'function' ? options.runtime({ root, store }) : options.runtime) ?? emptyRuntime(), service = new Service(store, runtime, options.serviceOptions);
  let closed = false;
  const closeResources = async () => {
    if (closed) return;
    closed = true;
    try {
      if (options.disposeService !== false) {
        if (options.ignoreServiceDisposeError) await service.dispose().catch(() => {}); else await service.dispose();
      }
      await options.afterServiceDispose?.();
    } finally {
      if (options.ignoreStoreCloseError) { try { store.close(); } catch { /* already closed */ } } else store.close();
    }
  };
  const closeFixture = async () => {
    await closeResources();
    if (options.guardRoot && (realpathSync(root) !== resolve(root) || !root.startsWith(base + sep) || lstatSync(root).isSymbolicLink())) throw Error('Unsafe fixture cleanup');
    const removal = { recursive: true, force: true, ...(options.removeRootRetries === undefined ? {} : { maxRetries: options.removeRootRetries }), ...(options.removeRootRetryDelay === undefined ? {} : { retryDelay: options.removeRootRetryDelay }) } as const;
    if (options.removeRoot) rmSync(root, removal);
  };
  (options.cleanup ?? close).push(closeFixture);
  return { root, store, runtime, service, close: options.keepRootOnClose ? closeResources : closeFixture };
}
