import { StateProvider } from '@json-render/react';
import { createElement } from 'react';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { ArtifactPresentation } from '../apps/web/src/ArtifactPresentation';
import { axisTicks, chartNumber, chartValue } from '../apps/web/src/chart-scale';
import { DocumentEvidenceProvider } from '../apps/web/src/document-evidence';
import { ArtifactTitle } from '../apps/web/src/task-context';
import type { ElementSpec, SurfaceSpec } from '../packages/contracts';
import { CAPABILITIES, validateSurface } from '../packages/ui-catalog';
import { SOFTWARE_FIXTURE_DATA } from '../scripts/software-development-fixtures';

const el = (type: string, props: Record<string, unknown>, children?: string[]): ElementSpec => ({ type, props, ...(children ? { children } : {}) });
const evidence = { threadId: 't', operations: [], resources: ['before', 'after'].map(id => ({ id, threadId: 't', kind: 'attachment' as const, path: id, label: id, writable: false, createdAt: '' })) };
async function render(spec: SurfaceSpec, inputs: Record<string, unknown> = {}, values: Record<string, unknown> = {}, title = 'Artifact') {
  const errors: unknown[] = [];
  const { prelude } = await prerender(createElement(ArtifactTitle, { value: title }, createElement(StateProvider, { initialState: { inputs, values }, children: createElement(DocumentEvidenceProvider, { value: evidence }, createElement(ArtifactPresentation, { spec })) })), { onError: error => { errors.push(error); } });
  const html = await new Response(prelude).text();
  expect(errors).toEqual([]);
  return html;
}
const withoutStyles = (html: string) => html.split('<style').map((part, index) => index ? part.slice(part.indexOf('</style>') + '</style>'.length) : part).join('');
const text = (html: string) => withoutStyles(html).replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/\s+/g, ' ');

// Every kept view: its props, sample data, the same view with nothing in it, and text the full view must show.
const panels = { a: el('Text', { text: 'First panel' }), b: el('Text', { text: 'Second panel' }) };
type View = { props: Record<string, unknown>; children?: boolean; full?: unknown; empty?: unknown; shows: string };
const views: Record<string, View> = {
  Stack: { props: { gap: 'sm' }, children: true, shows: 'Second panel' },
  Grid: { props: { columns: 2 }, children: true, shows: 'Second panel' },
  Split: { props: { ratio: .4 }, children: true, shows: 'Second panel' },
  Tabs: { props: { labels: ['Cause', 'Fix'], stateKey: 's' }, children: true, shows: 'Cause' },
  Panel: { props: { title: 'Findings' }, children: true, shows: 'Findings' },
  Disclosure: { props: { title: 'Why did it fail?', stateKey: 's', dataBinding: 'd' }, children: true, full: { status: 'ready', answer: 'The header was ignored.' }, empty: { status: 'idle' }, shows: 'Why did it fail?' },
  Form: { props: { title: 'Release', actionId: 'ask', submitLabel: 'Save' }, children: true, shows: 'Save' },
  Steps: { props: { stateKey: 's', steps: [{ key: 'one', label: 'Scope' }, { key: 'two', label: 'Risk' }] }, children: true, shows: 'Scope' },
  Text: { props: { text: 'Plain text' }, shows: 'Plain text' },
  Markdown: { props: { dataBinding: 'd' }, full: '## Result\n\n- 42 tests pass', empty: '', shows: '42 tests pass' },
  Metric: { props: { label: 'Failed retries', dataBinding: 'd' }, full: 42, empty: null, shows: '42' },
  Progress: { props: { label: 'Files migrated', max: 5, dataBinding: 'd' }, full: 3, empty: null, shows: '3 / 5' },
  Timeline: { props: { rowsBinding: 'd' }, full: [{ title: 'Ran the tests', status: 'completed', detail: 'All passed' }], empty: [], shows: 'All passed' },
  Table: { props: { rowsBinding: 'd', columns: [{ key: 'name', label: 'Name' }] }, full: [{ id: '1', name: 'Ceramics room' }], empty: [], shows: 'Ceramics room' },
  Chart: { props: { rowsBinding: 'd', kind: 'bar', xKey: 'label', yKey: 'count', title: 'Failures' }, full: [{ label: 'Mon', count: 12 }, { label: 'Tue', count: -4 }], empty: [], shows: 'Mon' },
  Tree: { props: { rowsBinding: 'd' }, full: [{ label: 'src', children: [{ label: 'retry.ts' }] }], empty: [], shows: 'retry.ts' },
  Code: { props: { dataBinding: 'd' }, full: 'await sleep(wait);', empty: '', shows: 'await sleep(wait);' },
  Diff: { props: { dataBinding: 'd' }, full: '-await sleep(200);\n+await sleep(wait);', empty: '', shows: 'await sleep(wait);' },
  Document: { props: { dataBinding: 'd', title: 'Release note' }, full: 'Retries respect the header.', empty: '', shows: 'Retries respect the header.' },
  Image: { props: { src: 'https://example.com/a.png', alt: 'Granted image' }, shows: '' },
  ImageCompare: { props: { beforeResourceId: 'before', afterResourceId: 'after', stateKey: 's' }, shows: 'Side by side' },
  Comparison: { props: { dataBinding: 'd', stateKey: 's' }, full: { criteria: [{ id: 'cost', label: 'Cost' }], options: [{ id: 'a', label: 'Starter', values: { cost: 0 } }, { id: 'b', label: 'Studio', values: { cost: 18 } }] }, empty: { criteria: [], options: [] }, shows: 'Studio' },
  Status: { props: { dataBinding: 'd' }, full: { status: 'success', label: 'Pull request opened' }, empty: null, shows: 'Pull request opened' },
  Input: { props: { stateKey: 's', label: 'Version' }, shows: 'Version' },
  Select: { props: { stateKey: 's', label: 'Channel', options: [{ label: 'Stable', value: 'stable' }] }, shows: 'Channel' },
  Toggle: { props: { stateKey: 's', label: 'Notify the team' }, shows: 'Notify the team' },
  Button: { props: { label: 'Continue', actionId: 'ask' }, shows: 'Continue' },
  ChoiceList: { props: { stateKey: 's', label: 'Long wait?', options: [{ value: 'a', label: 'Fail now' }, { value: 'b', label: 'Continue later' }] }, shows: 'Fail now' },
  Diagnostics: { props: { dataBinding: 'd', stateKey: 's' }, full: SOFTWARE_FIXTURE_DATA.Diagnostics, empty: { items: [] }, shows: 'includes item quantity' },
  Pipeline: { props: { dataBinding: 'd', stateKey: 's' }, full: SOFTWARE_FIXTURE_DATA.Pipeline, empty: { stages: [] }, shows: 'Typecheck' },
  ArchitectureCanvas: { props: { dataBinding: 'd', stateKey: 's' }, full: { revision: '1', layers: [{ id: 'l', label: 'Server' }], nodes: [{ id: 'n', layerId: 'l', label: 'Parser', kind: 'service' }], edges: [] }, empty: { revision: '1', layers: [], nodes: [], edges: [] }, shows: 'Parser' },
  TraceWaterfall: { props: { dataBinding: 'd', stateKey: 's' }, full: { revision: '1', spans: [{ id: 'r', name: 'Import request', status: 'ok', startMs: 0, durationMs: 240 }] }, empty: { revision: '1', spans: [] }, shows: 'Import request' },
};
const surface = (type: string, view: View): SurfaceSpec => ({ root: 'r', elements: { r: el(type, view.props, view.children ? ['a', 'b'] : undefined), ...(view.children ? panels : {}) } });

describe('generated views', () => {
  it('covers exactly the 32 catalog components', () => {
    expect(Object.keys(views).sort()).toEqual(CAPABILITIES.map(item => item.name).sort());
    expect(CAPABILITIES).toHaveLength(32);
  });
  it.each(Object.entries(views))('%s renders sample data and an empty data set', async (type, view) => {
    const spec = surface(type, view);
    expect(() => validateSurface(spec)).not.toThrow();
    const html = await render(spec, view.full === undefined ? {} : { d: view.full });
    expect(html).not.toContain('This view is no longer available.');
    expect(text(html)).toContain(view.shows);
    await render(spec, 'empty' in view ? { d: view.empty } : {});
    await render(spec);
  });
  it.each(['Chart', 'Code', 'Document', 'Table', 'Panel'])('%s leaves the title to the artifact header', async type => {
    const view = views[type]!, spec = surface(type, { ...view, props: { ...view.props, [type === 'Table' ? 'caption' : 'title']: 'Report' } });
    const visible = text((await render(spec, { d: view.full }, {}, 'Report')).replace(/<title>.*?<\/title>/g, ''));
    expect(visible).not.toContain('Report');
  });
  it('shows an expand arrow on folders only', async () => {
    const html = await render(surface('Tree', views.Tree!), { d: views.Tree!.full });
    expect(html.match(/<summary/g)).toHaveLength(1);
  });
  it('offers sort, filter and row selection only with a stateKey, and no grid chrome', async () => {
    const view = views.Table!, plain = await render(surface('Table', view), { d: view.full });
    expect(plain).not.toMatch(/<button|<input/);
    const interactive = await render(surface('Table', { ...view, props: { ...view.props, stateKey: 's' } }), { d: view.full });
    for (const label of ['Sort Name', 'Select row 1']) expect(interactive).toContain(`aria-label="${label}"`);
    expect(interactive).not.toContain('Filter rows');
    const long = Array.from({ length: 9 }, () => (view.full as unknown[])[0]);
    expect(await render(surface('Table', { ...view, props: { ...view.props, stateKey: 's' } }), { d: long })).toContain('aria-label="Filter rows"');
    expect(interactive).not.toMatch(/Resize|Move Name column/);
  });
});

describe('charts and diffs', () => {
  it.each<[number[], number[]]>([
    [[1200, 4500], [0, 2000, 4000, 6000]],
    [[-67.5, 81], [-100, -50, 0, 50, 100]],
    [[0], [0, 0.5, 1]],
    [[0.1, 0.3], [0, 0.1, 0.2, 0.3]],
    [[-Number.MAX_VALUE, Number.MAX_VALUE], [-Number.MAX_VALUE, 0, Number.MAX_VALUE]],
  ])('gives %j a round axis with zero', (values, ticks) => {
    expect(axisTicks(values)).toEqual(ticks);
  });
  it('keeps every axis at three to five values that cover the data', () => {
    for (let i = 1; i < 4000; i++) {
      const values = [Math.sin(i) * 10 ** (i % 13 - 6), Math.cos(i * 7) * 10 ** (i % 7 - 3)], ticks = axisTicks(values);
      expect(ticks.length).toBeGreaterThanOrEqual(3); expect(ticks.length).toBeLessThanOrEqual(5); expect(ticks).toContain(0);
      expect(ticks[0]).toBeLessThanOrEqual(Math.min(...values)); expect(ticks.at(-1)).toBeGreaterThanOrEqual(Math.max(...values));
    }
  });
  it('tells a missing value from zero and writes numbers for people', () => {
    expect([12, '15', 0, null, undefined, '', 'twelve', Infinity].map(chartValue)).toEqual([12, 15, 0, null, null, null, null, null]);
    expect(chartNumber(3703703.6730000004)).toBe('3,703,703.67');
  });
  it('breaks the line at a missing value', async () => {
    const view = views.Chart!, rows = [1, 2, null, 4, 5].map((count, index) => ({ label: `d${index}`, count }));
    const html = await render(surface('Chart', { ...view, props: { ...view.props, kind: 'line' } }), { d: rows });
    expect(html.match(/<polyline/g)).toHaveLength(2);
    expect(html.match(/<circle/g)).toHaveLength(4);
  });
  it('marks only the lines that differ between before and after', async () => {
    const html = await render(surface('Diff', { props: { before: 'a\nb\nc\n', after: 'a\nB\nc\n' }, shows: '' }));
    expect(html).toContain('<span class="">  a</span><span class="removed">- b</span><span class="added">+ B</span><span class="">  c</span></pre>');
  });
});

describe('saved conversations with removed views', () => {
  it.each(['MapView', 'SignaturePad', 'DocumentPreview', 'SchedulePicker', 'WorkflowBoard', 'ImageAnnotator', 'LogExplorer', 'ReviewQueue', 'EditableTable', 'ParameterControls', 'ApiExplorer', 'ChangeSet', 'Stats', 'EvidenceList', 'RelationshipGraph', 'CredentialEntry', 'DependencyCheck', 'Card'])('%s opens with a closed data disclosure', async type => {
    const html = await render({ root: 'r', elements: { r: el(type, { title: 'Old view', dataBinding: 'd', stateKey: 's' }) } }, { d: { place: 'Boathouse' } });
    expect(text(html)).toContain('Old view This view is no longer available. Show data { "place": "Boathouse" }');
    expect(html).toContain('<details class="unsupported-view-data"><summary>');
    expect(() => validateSurface({ root: 'r', elements: { r: el(type, {}) } })).toThrow();
  });
  it('renders kept siblings and the supported children of a removed layout', async () => {
    const html = await render({ root: 'r', elements: {
      r: el('Stack', {}, ['kept', 'graph', 'board']), kept: el('Text', { text: 'Kept sibling' }),
      graph: el('RelationshipGraph', { dataBinding: 'g' }, ['note']), note: el('Text', { text: 'Kept child' }), board: el('WorkflowBoard', {}),
    } }, { g: { nodes: [] } });
    expect(text(html)).toContain('Kept sibling');
    expect(text(html)).toContain('Kept child');
    expect(html.match(/This view is no longer available\./g)).toHaveLength(2);
    expect(html.match(/Show data/g)).toHaveLength(1);
  });
  it('rejects new documents that ask for the removed window', () => {
    expect(() => validateSurface({ root: 'r', elements: { r: el('Document', { text: 'Draft', presentation: 'window', editableStateKey: 'draft' }) } })).toThrow();
  });
  it('shows the saved edit of a document from the removed window', async () => {
    const html = await render({ root: 'r', elements: { r: el('Document', { presentation: 'window', text: 'Original', editableStateKey: 'draft' }) } }, {}, { draft: { text: 'My edited copy', baseHash: 'x' } });
    expect(text(html)).toContain('My edited copy');
  });
});
