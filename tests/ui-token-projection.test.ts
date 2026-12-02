import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect as browserExpect } from '@playwright/test';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import type { ArtifactRecord, DataBinding, DataRecord, RuntimeAdapter, RuntimeCallbacks, SurfaceSpec, UserStateRecord } from '../packages/contracts/index.ts';
import { Service } from '../packages/core/service.ts';
import { compressChartSurface, expandCompactChart } from '../packages/core/ui-token-projection.ts';
import { Store } from '../packages/storage/store.ts';
import { SURFACE_LIMITS, validateSurface } from '../packages/ui-catalog/index.ts';
import { serveTaskFixture, taskFixture } from './e2e/task-interface-fixture.ts';

const compact = {
  v: 1, type: 'chart', id: 'sales-chart', kind: 'line', binding: 'sales', x: 'period', y: 'amount', title: 'Café sales 📈',
} as const;
const canonical: SurfaceSpec = {
  root: compact.id,
  elements: { [compact.id]: { type: 'Chart', props: {
    rowsBinding: compact.binding, kind: compact.kind, xKey: compact.x, yKey: compact.y, title: compact.title,
  } } },
};
const chart = canonical.elements[compact.id]!;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

describe('compact trusted Chart transport candidate', () => {
  it('round-trips the same node ID, exact data alias, field keys and accessible title', () => {
    const expanded = expandCompactChart(compact);
    expect(expanded).toStrictEqual(canonical);
    expect(() => validateSurface(expanded)).not.toThrow();
    expect(compressChartSurface(canonical)).toStrictEqual(compact);
    const detached = expandCompactChart(compact)!;
    detached.elements[compact.id]!.props.title = 'changed';
    expect(expandCompactChart(compact)).toStrictEqual(canonical);
  });

  it.each(['line', 'bar', 'scatter'] as const)('retains the %s variant and distinguishes omitted from empty title', kind => {
    const { title: _title, ...untitled } = { ...compact, kind };
    const result = expandCompactChart(untitled)!;
    expect(result.elements[compact.id]!.props).not.toHaveProperty('title');
    expect(compressChartSurface(result)).toStrictEqual(untitled);
    const emptyTitle = { ...untitled, title: '' };
    expect(compressChartSurface(expandCompactChart(emptyTitle))).toStrictEqual(emptyTitle);
  });

  it('rejects unsupported versions, malformed nodes, action injection and direct or inline source input', () => {
    const withOwnPrototype = JSON.parse(JSON.stringify(compact).replace(/}$/, ',"__proto__":{"kind":"bar"}}'));
    for (const input of [null, [], { ...compact, v: 2 }, { ...compact, type: 'widget' }, { ...compact, kind: 'pie' },
      { ...compact, id: '__proto__' }, { ...compact, id: 'constructor' }, { ...compact, x: '' }, { ...compact, y: 'prototype' },
      { ...compact, binding: '/other' }, { ...compact, binding: { id: 'other', revision: 1 } },
      { ...compact, actionId: 'execute' }, { ...compact, stateKey: 'userDraft' }, { ...compact, title: null },
      { ...compact, title: undefined }, { ...compact, data: [{ amount: 1 }] }, { ...compact, children: [] },
      { ...compact, spec: canonical }, withOwnPrototype, Object.create(compact)]) {
      expect(expandCompactChart(input)).toBeNull();
    }
  });

  it('keeps unsupported canonical layouts, actions, inline data and explicit child entries on the existing path', () => {
    const altered = (node: Record<string, unknown>) => ({ ...canonical, elements: { [compact.id]: node } });
    for (const spec of [altered({ ...chart, children: [] }), altered({ ...chart, type: 'BarChart' }),
      altered({ ...chart, props: { ...chart.props, onOpenActionId: 'open' } }),
      altered({ ...chart, props: { ...chart.props, data: [] } }), altered({ ...chart, props: { ...chart.props, title: undefined } }),
      { ...canonical, elements: { ...canonical.elements, other: { type: 'Text', props: { text: 'Keep this' } } } },
      { ...canonical, root: 'missing' }, { ...canonical, presentation: 'wide' }]) expect(compressChartSurface(spec)).toBeNull();
  });

  it('enforces canonical and input UTF-8 limits without truncating literal content', () => {
    const empty = { ...compact, title: '' };
    const fixed = bytes({ ...canonical, elements: { [compact.id]: { ...chart, props: { ...chart.props, title: '' } } } });
    const title = '可'.repeat(Math.floor((SURFACE_LIMITS.bytes - fixed) / 3)) + 'a'.repeat((SURFACE_LIMITS.bytes - fixed) % 3);
    const allowed = { ...empty, title };
    const overExpanded = { ...empty, title: title + 'a' };
    const overBoth = { ...empty, title: '📈'.repeat(SURFACE_LIMITS.bytes / 2) };
    expect(bytes(expandCompactChart(allowed))).toBe(SURFACE_LIMITS.bytes);
    expect(compressChartSurface(expandCompactChart(allowed))).toStrictEqual(allowed);
    expect(bytes(overExpanded)).toBeLessThan(SURFACE_LIMITS.bytes);
    expect(expandCompactChart(overExpanded)).toBeNull();
    expect(expandCompactChart(overBoth)).toBeNull();
  });
});

const owner = { threadId: 'chart-task', runId: 'chart-run', epoch: 1 };
const state = { userDraft: 'keep exactly', visible: false, count: 0 };
const presentation = { width: 'wide', frame: 'card' };
const actions = { explain: { kind: 'agent', label: 'Explain source' } };
const bindings: Record<string, DataBinding> = { sales: { mode: 'snapshot', ref: { id: 'chart-series', revision: 1, pointer: '/rows' } } };
const sourceRows = [{ period: 'février', amount: 0 }, { period: 'mars', amount: -2 }, { period: null, amount: 8 }];
type UiReceipt = { artifactId: string; surfaceId: string; revision: number; presentationRevision: number; stateId: string };

async function withHost(run: (service: Service, store: Store, present: (args: Record<string, unknown>) => Promise<UiReceipt>) => Promise<void>) {
  const path = mkdtempSync(join(tmpdir(), 'gen-chart-projection-'));
  const store = new Store(path);
  let callbacks!: RuntimeCallbacks;
  const runtime: RuntimeAdapter = {
    configure: value => { callbacks = value; }, models: async () => [], start: async () => {}, followUp: async () => {},
    cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {},
  };
  const service = new Service(store, runtime);
  try {
    store.internal('fixture', owner.threadId, () => {
      store.put('thread', owner.threadId, owner.threadId, { ...owner, id: owner.threadId, status: 'working', modelId: 'fixture/model', mode: 'build' });
      const source: DataRecord = { id: 'chart-series', threadId: owner.threadId, revision: 1, provenance: 'Synthetic chart data',
        createdAt: '2026-01-01T00:00:00Z', value: { rows: sourceRows } };
      store.put('dataVersion', 'chart-series@1', owner.threadId, source);
      store.put('data', 'chart-series', owner.threadId, { ...source, revision: 2, value: { rows: [] } });
      store.put('dataVersion', 'other-series@1', 'another-task', { ...source, id: 'other-series', threadId: 'another-task' });
    });
    await run(service, store, args => callbacks.onTool({ name: 'ui_present', args }, owner) as Promise<UiReceipt>);
  } finally {
    await service.dispose();
    store.close();
    rmSync(path, { recursive: true, force: true, maxRetries: 5 });
  }
}

it('matches the actual existing full/patch host outcome and measures all payload arms', async () => {
  await withHost(async (_service, store, present) => {
    const shared = { title: 'Monthly sales', initialState: state, presentation, actions, bindings };
    const initialFull = { ...shared, spec: canonical };
    const initialCompact = { ...shared, compact };
    const updatedCompact = { ...compact, title: 'Reviewed monthly sales 📈' };
    const updatedFull = { ...canonical, elements: { [compact.id]: { ...chart, props: { ...chart.props, title: updatedCompact.title } } } };
    const patches = [{ op: 'replace', path: `/elements/${compact.id}/props/title`, value: updatedCompact.title }];
    const sizes = { create: { full: 0, compact: 0 }, update: { full: 0, compact: 0, patch: 0 }, result: { full: 0, compact: 0, patch: 0 } };
    const wireBytes = (args: Record<string, unknown>) => bytes({ name: 'ui_present', args });
    sizes.create = { full: wireBytes(initialFull), compact: wireBytes(initialCompact) };

    for (const mode of ['full', 'compact', 'patch'] as const) {
      const created = await present(mode === 'compact' ? { ...shared, spec: expandCompactChart(compact) } : initialFull);
      const identity = { artifactId: created.artifactId, baseRevision: created.revision };
      const args = mode === 'compact' ? { ...identity, compact: updatedCompact }
        : mode === 'patch' ? { ...identity, patches } : { ...identity, spec: updatedFull };
      sizes.update[mode] = wireBytes(args);
      const result = await present(mode === 'compact' ? { ...identity, spec: expandCompactChart(updatedCompact) } : args);
      sizes.result[mode] = bytes(result);
      expect(result).toStrictEqual({ ...created, revision: 2, presentationRevision: 2 });
      const artifact = store.get<ArtifactRecord>('artifact', created.artifactId)!;
      expect(artifact).toMatchObject({ spec: updatedFull, bindings, stateId: created.stateId, actions, presentation });
      expect(artifact.spec).toStrictEqual(updatedFull);
      expect(store.get<ArtifactRecord>('artifactVersion', `${created.artifactId}@1`)?.spec).toStrictEqual(canonical);
      expect(store.get<UserStateRecord>('userState', created.stateId)).toMatchObject({ revision: 0, values: state });
      expect(store.get<DataRecord>('dataVersion', 'chart-series@1')?.value).toStrictEqual({ rows: sourceRows });
    }
    expect(sizes.create.compact).toBeLessThan(sizes.create.full);
    expect(sizes.update.compact).toBeLessThan(sizes.update.full);
    expect(sizes.update.patch).toBeLessThan(sizes.update.compact);
    expect(sizes.result.full).toBe(sizes.result.compact);
    expect(sizes.result.patch).toBe(sizes.result.compact);
    if (process.env.GEN_T28_BYTE_REPORT === '1') console.info('T28_APP_FIXTURE_BYTES', JSON.stringify(sizes));
  });
});

it('still denies missing and cross-owner data and stale updates and actions at the actual host', async () => {
  await withHost(async (service, store, present) => {
    const spec = expandCompactChart(compact);
    await expect(present({ spec })).rejects.toMatchObject({ code: 'INVALID_DATA_REF' });
    for (const ref of [{ id: 'other-series', revision: 1 }, { id: 'chart-series', revision: 99 }]) {
      await expect(present({ spec, bindings: { sales: { mode: 'snapshot', ref } } })).rejects.toMatchObject({ code: 'INVALID_DATA_REF' });
    }
    const created = await present({ spec, bindings, initialState: state });
    await expect(present({ artifactId: created.artifactId, baseRevision: 0, spec })).rejects.toMatchObject({ code: 'STALE_REVISION' });
    await expect(service.command({ id: 'blocked-chart-action', type: 'action.submit', threadId: owner.threadId,
      payload: { artifactId: created.artifactId, revision: created.revision, actionId: 'undeclared' } })).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    expect(store.get<ArtifactRecord>('artifact', created.artifactId)?.revision).toBe(1);
    expect(store.get<UserStateRecord>('userState', created.stateId)?.values).toStrictEqual(state);
  });
});

it('renders the exact same accessible chart, keyboard disclosure and rows after remount', async () => {
  const client = `
    import { createRoot } from 'react-dom/client';
    import { Artifact } from './apps/web/src/Artifact';
    const root = createRoot(document.getElementById('root'));
    fetch('/api/snapshot').then(response => response.json()).then(snapshot => {
      root.render(<Artifact artifact={snapshot.artifacts[0]} snapshot={snapshot} theme="light" refresh={async () => {}} />);
    });
  `;
  const [{ outputFiles }, tokens, stylesheet] = await Promise.all([
    build({ stdin: { contents: client, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, write: false,
      format: 'iife', platform: 'browser', jsx: 'automatic', loader: { '.css': 'empty' } }),
    readFile('packages/ui-shell/tokens.css', 'utf8'), readFile('apps/web/src/styles.css', 'utf8'),
  ]);
  const script = outputFiles[0]!.text;
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(`<meta name="viewport" content="width=device-width"><style>${tokens}${stylesheet}</style><div id="root"></div><script>${script}</script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Chart fixture server did not open its ephemeral port');
  try {
    const browser = await chromium.launch({ headless: true, ...(process.platform === 'win32' ? { channel: 'msedge' } : {}) });
    try {
      for (const width of [390, 1100]) {
        const renders: unknown[] = [];
        for (const spec of [canonical, expandCompactChart(compact)!]) {
          const page = await browser.newPage({ viewport: { width, height: 840 }, reducedMotion: 'reduce' });
          if (width === 390) await page.emulateMedia({ forcedColors: 'active' });
          try {
            const snapshot = taskFixture(spec, { sales: { rows: sourceRows } }, state);
            snapshot.data[0]!.id = 'chart-series';
            snapshot.artifacts[0]!.bindings = bindings;
            await serveTaskFixture(page, snapshot);
            await page.goto(`http://127.0.0.1:${address.port}/`);
            const figure = page.locator('figure.chart');
            const image = figure.getByRole('img', { name: compact.title, exact: true });
            await browserExpect(image).toBeVisible();
            const markup = await figure.evaluate(node => node.outerHTML);
            const dimensions = await figure.boundingBox();
            const disclosure = figure.locator('summary');
            await disclosure.focus();
            await page.keyboard.press('Enter');
            await browserExpect(figure.locator('details')).toHaveAttribute('open', '');
            expect(JSON.parse(await figure.locator('pre').innerText())).toStrictEqual(sourceRows);
            await page.reload();
            await browserExpect(image).toBeVisible();
            expect(await figure.evaluate(node => node.outerHTML)).toBe(markup);
            renders.push({ markup, dimensions });
          } finally { await page.close(); }
        }
        expect(renders[0]).toStrictEqual(renders[1]);
      }
    } finally { await browser.close(); }
  } finally { server.close(); }
});
