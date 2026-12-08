import { test as base, expect } from '@playwright/test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../apps/server/server.ts';
import { launchHost, type RunningHost } from '../apps/server/host.ts';
import type { RuntimeAdapter, RuntimeCallbacks, StartRun } from '../packages/contracts/index.ts';
import { Service } from '../packages/core/service.ts';
import type { Store } from '../packages/storage/store.ts';

const CATALOG_LAUNCH_TOKEN = 'b'.repeat(64);
export const CATALOG_HOST_URL = 'http://127.0.0.1:5561';
export const CATALOG_HOST_PAGE_URL = CATALOG_HOST_URL + '/#launch=' + CATALOG_LAUNCH_TOKEN;
export const CATALOG_FIXTURE_LABEL = 'Catalog host contract fixture (no model inference)';

// Only the runtime is scripted. App, HTTP/CSRF, session budgeting, events and
// SQLite are production code. The composer never sends in these tests, so the
// adapter only needs to advertise one fixture model.
class CatalogRuntime implements RuntimeAdapter {
  configure(_callbacks: RuntimeCallbacks) {}
  async models() { return [{ id: 'fixture/catalog', provider: 'fixture', name: CATALOG_FIXTURE_LABEL }]; }
  async history() { return []; }
  async start(_input: StartRun) {}
  async followUp(_input: StartRun) {}
  async cancel() {}
  async compact() { throw new Error('Compaction is outside this scripted host fixture.'); }
  async dispose() {}
}

export class CatalogHostFixture {
  store!: Store;
  service!: Service;
  private host?: RunningHost;
  private closing?: Promise<void>;
  readonly modelRequests: { status: number; refresh: boolean }[] = [];
  constructor(readonly folder: string) {}
  async start() {
    this.closing = undefined;
    this.host = await launchHost({ dataDir: join(this.folder, 'profile'), port: 5561, widgetPort: 5562, dev: false,
      launchToken: CATALOG_LAUNCH_TOKEN, pluginDir: join(this.folder, 'plugins'), capabilityFlags: {} }, {
      createRuntime: () => new CatalogRuntime(),
      createService: (store, runtime) => {
        this.store = store;
        return this.service = new Service(store, runtime);
      },
      buildServer: async (service, options) => {
        const app = await buildServer(service, options);
        app.addHook('onResponse', async (request, reply) => {
          if (request.method === 'GET' && request.url.split('?')[0] === '/api/models')
            this.modelRequests.push({ status: reply.statusCode, refresh: request.url.includes('refresh=1') });
        });
        return app;
      },
    });
  }
  close(): Promise<void> {
    return this.closing ??= this.host?.close() ?? Promise.resolve();
  }
}

export const test = base.extend<{ catalogHost: CatalogHostFixture }>({
  catalogHost: async ({}, use, info) => {
    const folder = await mkdtemp(join(tmpdir(), 'gen-catalog-host-')), host = new CatalogHostFixture(folder);
    await mkdir(info.outputDir, { recursive: true });
    try {
      await host.start(); await use(host);
    } finally {
      try {
        await writeFile(info.outputPath('catalog-host-observations.json'), JSON.stringify({
          fixture: CATALOG_FIXTURE_LABEL,
          scope: 'Production host composition, HTTP/CSRF, per-session model read budget, App, Service and Store with a scripted foreground runtime; no native provider, installed desktop or model inference proof.',
          ports: [5561, 5562], modelRequests: host.modelRequests,
        }, null, 2));
      } finally {
        await host.close(); await rm(folder, { recursive: true, force: true });
      }
    }
  },
});
export { expect };
