import { expect, it } from 'vitest';
import { CONTEXT_DESCRIBE_TOOL, CONTEXT_DISCOVER_TOOLS, hermesContextExposure } from '../packages/core/context-progressive-tools.ts';
import { CONTEXT_RESULT_READ } from '../packages/core/context-result-tool.ts';
import { createHostTools, loadDomainTools } from '../packages/runtime-pi/tool-definitions.ts';

const instructions = () => requireModule('../packages/core/instruction-manifest.ts', import.meta.glob('../packages/core/instruction-manifest.ts'));
const repoMap = () => requireModule('../packages/workspace/repo-map.ts', import.meta.glob('../packages/workspace/repo-map.ts'));
const tools = () => requireModule('../packages/core/context-tool-discovery.ts', import.meta.glob('../packages/core/context-tool-discovery.ts'));
async function requireModule(path: string, table: Record<string, () => Promise<unknown>>) {
  if (!table[path]) throw new Error('Missing M04 module: ' + path);
  return table[path]!();
}

it('reads an approved physical instruction file once and shows deterministic precedence', async () => {
  const { buildInstructionManifest } = await instructions() as typeof import('../packages/core/instruction-manifest.ts');
  const reads: string[] = [];
  const input = [
    { path: 'src/AGENTS.md', physicalId: 'nested', scope: 'src', precedence: 2 },
    { path: 'AGENTS.md', physicalId: 'root', scope: '', precedence: 1 },
    { path: 'src/CLAUDE.md', physicalId: 'nested', scope: 'src', precedence: 2 },
  ];
  const manifest = buildInstructionManifest(input, file => { reads.push(file.path); return 'Use fixtures.\n'; });
  expect(reads).toEqual(['AGENTS.md', 'src/AGENTS.md']);
  expect(manifest.entries.map(x => x.scope)).toEqual(['', 'src']);
  expect(manifest.entries.every(x => /^[a-f0-9]{64}$/.test(x.digest))).toBe(true);
  expect(manifest.duplicates).toEqual([{ path: 'src/CLAUDE.md', retainedPath: 'src/AGENTS.md' }]);
  expect(manifest.precedence).toBe('later overrides earlier within its recorded scope');
  expect(JSON.stringify(manifest)).not.toContain('Use fixtures.');
});

it('maps only granted source, reporting import edges and verified symbol lines', async () => {
  const { buildRepoMap } = await repoMap() as typeof import('../packages/workspace/repo-map.ts');
  const read: string[] = [];
  const map = buildRepoMap(['src/b.py', '.git/config', 'node_modules/ignore.ts', '.env.local', 'src/a.ts', '../outside.ts'],
    path => { read.push(path); return "import { next } from './next';\nexport function render() { return next(); }\n"; });
  expect(read).toEqual(['src/a.ts']);
  expect(map.files).toEqual([
    { path: 'src/a.ts', mode: 'PARSED', imports: ['./next'], exports: [{ name: 'render', line: 2 }] },
    { path: 'src/b.py', mode: 'FILE_LIST_ONLY', imports: [], exports: [] },
  ]);
});

it('ranks the repository map by requested path, referenced symbols, then normalized path and symbol', async () => {
  const { buildRepoMap, rankRepoMap } = await repoMap() as typeof import('../packages/workspace/repo-map.ts');
  const sources: Record<string, string> = {
    'src/zeta.ts': "export function zeta() {}\nexport function shared() {}\n",
    'src/alpha.ts': "export function alpha() {}\nexport function shared() {}\nexport function other() {}\n",
    'src/requested.ts': "export function requested() {}\n",
    'src/beta.ts': "export function shared() {}\n",
    'notes.py': 'print(1)\n',
  };
  const map = buildRepoMap(Object.keys(sources), path => sources[path]!);
  const ranked = rankRepoMap(map, { paths: ['src/requested.ts'], symbols: ['shared', 'alpha'] });
  expect(ranked.files.map(file => file.path)).toEqual(['src/requested.ts', 'src/alpha.ts', 'src/beta.ts', 'src/zeta.ts', 'notes.py']);
  expect(ranked.files[0]).toMatchObject({ requestedPath: true, referencedSymbols: 0 });
  expect(ranked.files[1]).toMatchObject({ requestedPath: false, referencedSymbols: 2 });
  expect(ranked.files[2]).toMatchObject({ referencedSymbols: 1 });
  expect(ranked.files[3]).toMatchObject({ referencedSymbols: 1 });
  const again = rankRepoMap(map, { paths: ['src/requested.ts'], symbols: ['shared', 'alpha'] });
  expect(again).toEqual(ranked);
  expect(map.files.map(file => file.path)).toEqual(['notes.py', 'src/alpha.ts', 'src/beta.ts', 'src/requested.ts', 'src/zeta.ts']);
  expect(rankRepoMap(map, {}).files.map(file => file.path)).toEqual(['notes.py', 'src/alpha.ts', 'src/beta.ts', 'src/requested.ts', 'src/zeta.ts']);
});

it.each([100, 500])('reveals schema on the next request without exposing denied tools, for %i tools', async count => {
  const { createContextToolDiscovery } = await tools() as typeof import('../packages/core/context-tool-discovery.ts');
  const entries = Array.from({ length: count }, (_, index) => ({
    name: 'fixture-' + index, description: 'Read synthetic context ' + index, schema: { type: 'object', description: 'a'.repeat(300) },
    exposure: index === 0 ? 'DIRECT' as const : index === 1 ? 'HIDDEN' as const : index === 2 ? 'SCRIPT_ONLY' as const : 'DEFERRED' as const,
  }));
  const catalog = createContextToolDiscovery(entries, name => name !== 'fixture-4');
  const first = catalog.freezeRequest([]);
  expect(first.tools.map(x => x.name)).toEqual(['fixture-0']);
  expect(first.schemaBytes).toBeLessThan(Buffer.byteLength(JSON.stringify(entries)));
  expect(catalog.discover('fixture-3').map(x => x.name)).toContain('fixture-3');
  expect(catalog.discover('fixture-1').map(x => x.name)).not.toContain('fixture-1');
  expect(catalog.describe('fixture-1')).toBeNull();
  expect(catalog.describe('fixture-2')).toBeNull();
  expect(catalog.describe('fixture-4')).toBeNull();
  const admitted = catalog.describe('fixture-3');
  expect(admitted?.schema).toEqual(entries[3]!.schema);
  expect(first.tools.map(x => x.name)).toEqual(['fixture-0']);
  const second = catalog.freezeRequest(['fixture-3', 'fixture-1', 'fixture-2', 'fixture-4']);
  expect(second.tools.map(x => x.name)).toEqual(['fixture-0', 'fixture-3']);
  expect(second.digest).not.toBe(first.digest);
});

it('permits a described tool only after a fresh request snapshot and rechecks admission at call time', async () => {
  const { createProgressiveToolSession } = await tools() as {
    createProgressiveToolSession: (rows: readonly { name: string; description: string; schema: object; exposure: 'DIRECT' | 'DEFERRED' | 'HIDDEN' | 'SCRIPT_ONLY' }[], admitted: (name: string) => boolean) => {
      capture(): { tools: readonly { name: string }[]; digest: string }; describe(name: string): unknown; canInvoke(name: string): boolean;
    };
  };
  let allowed = true;
  const session = createProgressiveToolSession([
    { name: 'direct', description: 'direct', schema: { type: 'object' }, exposure: 'DIRECT' },
    { name: 'deferred', description: 'deferred', schema: { type: 'object' }, exposure: 'DEFERRED' },
    { name: 'hidden', description: 'hidden', schema: { type: 'object' }, exposure: 'HIDDEN' },
    { name: 'script', description: 'script', schema: { type: 'object' }, exposure: 'SCRIPT_ONLY' },
  ], name => name !== 'deferred' || allowed);
  const before = session.capture();
  expect(before.tools.map(tool => tool.name)).toEqual(['direct']);
  expect(session.describe('deferred')).not.toBeNull();
  expect(session.canInvoke('deferred')).toBe(false);
  expect(session.describe('hidden')).toBeNull();
  expect(session.canInvoke('script')).toBe(false);
  expect(session.capture().digest).not.toBe(before.digest);
  expect(session.canInvoke('deferred')).toBe(true);
  allowed = false;
  expect(session.canInvoke('deferred')).toBe(false);
  expect(session.describe('deferred')).toBeNull();
  expect(session.capture().tools.map(tool => tool.name)).toEqual(['direct']);
});


it('does not spend deferred discovery slots on already-direct tools', async () => {
  const { createProgressiveToolSession } = await tools() as typeof import('../packages/core/context-tool-discovery.ts');
  const direct = Array.from({ length: 64 }, (_, index) => ({
    name: 'direct-' + index, description: 'Direct tool', schema: {}, exposure: 'DIRECT' as const,
  }));
  const session = createProgressiveToolSession([
    ...direct, { name: 'deferred', description: 'Deferred tool', schema: {}, exposure: 'DEFERRED' },
  ], () => true);
  session.capture();
  for (const entry of direct) expect(session.describe(entry.name)).not.toBeNull();
  expect(session.describe('deferred')).not.toBeNull();
  expect(session.canInvoke('deferred')).toBe(false);
  expect(session.capture().tools.map(tool => tool.name)).toContain('deferred');
  expect(session.canInvoke('deferred')).toBe(true);
});

it('refuses additional deferred descriptions at the hard bound without consuming repeats', async () => {
  const { createProgressiveToolSession } = await tools() as typeof import('../packages/core/context-tool-discovery.ts');
  const entries = Array.from({ length: 65 }, (_, index) => ({
    name: `fixture_${index}`, description: 'Fixture schema', schema: {}, exposure: 'DEFERRED' as const,
  }));
  const session = createProgressiveToolSession(entries, () => true);
  expect(session.discover('fixture_')).toHaveLength(30);
  expect(session.discover('missing')).toEqual([]);
  for (const entry of entries.slice(0, 64)) expect(session.describe(entry.name)).toMatchObject({ name: entry.name });
  expect(session.describe(entries[0]!.name)).toMatchObject({ name: entries[0]!.name });
  expect(session.describe(entries[64]!.name)).toBeNull();
  expect(session.capture().tools).toHaveLength(64);
});

it('keeps a valid next snapshot after refusing a description beyond its aggregate byte cap', async () => {
  const { createProgressiveToolSession } = await tools() as typeof import('../packages/core/context-tool-discovery.ts');
  const session = createProgressiveToolSession([
    { name: 'direct', description: '', schema: { fixture: 'a'.repeat(72 * 1024) }, exposure: 'DIRECT' },
    { name: 'too_large', description: '', schema: { fixture: 'b'.repeat(66 * 1024) }, exposure: 'DEFERRED' },
    { name: 'small', description: '', schema: { type: 'object' }, exposure: 'DEFERRED' },
  ], () => true);
  expect(session.capture().tools.map(tool => tool.name)).toEqual(['direct']);
  expect(session.describe('too_large')).toBeNull();
  expect(session.describe('small')).toMatchObject({ name: 'small' });
  expect(session.canInvoke('small')).toBe(false);
  expect(session.capture().tools.map(tool => tool.name)).toEqual(['direct', 'small']);
});

it('rejects malformed object schemas and duplicate catalog identities at registration', async () => {
  const { createContextToolDiscovery } = await tools() as typeof import('../packages/core/context-tool-discovery.ts');
  const row = { name: 'fixture', description: '', schema: {}, exposure: 'DIRECT' as const };
  expect(() => createContextToolDiscovery([{ ...row, schema: [] }], () => true)).toThrow(/object schema/i);
  expect(() => createContextToolDiscovery([row, row], () => true)).toThrow(/duplicate/i);
});

it('bounds discovery summaries while preserving the full description for admission and snapshots', async () => {
  const { createProgressiveToolSession } = await tools() as typeof import('../packages/core/context-tool-discovery.ts');
  const description = 'Use the existing host fixture. '.repeat(12) + 'Keep the original protected action limits.';
  const row = { name: 'fixture', description, schema: { type: 'object' }, exposure: 'DEFERRED' as const };
  const session = createProgressiveToolSession([row], () => true);
  expect(session.discover('fixture')).toEqual([{ name: row.name, description: description.slice(0, 240) }]);
  expect(session.describe(row.name)).toEqual({ name: row.name, description, schema: row.schema });
  expect(session.capture()).toMatchObject({
    tools: [{ name: row.name, description, schema: row.schema }],
    schemaBytes: Buffer.byteLength(JSON.stringify([{ name: row.name, description, schema: row.schema }])),
  });
});

it.each([100, 500])('compares canonical schema bytes and discovery overhead for a synthetic %i-tool catalog', async count => {
  const { createProgressiveToolSession } = await tools() as typeof import('../packages/core/context-tool-discovery.ts');
  const sourceOwned = new Set(['skills_list', 'skill_view', 'skill_manage']);
  const hostTools = createHostTools(await loadDomainTools(), async () => { throw new Error('Metadata only'); })
    .filter(tool => !sourceOwned.has(tool.name))
    .map(tool => tool.name === 'session_search' ? { ...tool, name: 'harness_session_search' } : tool);
  const fixtureTools = Array.from({ length: count - hostTools.length }, (_, index) => ({
    name: `fixture_${String(index).padStart(3, '0')}`, description: 'Read one synthetic résumé record.',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
  }));
  const catalog = [...hostTools, ...fixtureTools];
  const progressiveTools = [CONTEXT_RESULT_READ, CONTEXT_DISCOVER_TOOLS, CONTEXT_DESCRIBE_TOOL];
  const session = (mode: 'all' | 'five' | 'candidate') => {
    const source = mode === 'all' ? catalog : [...catalog, ...progressiveTools];
    return createProgressiveToolSession(source.toReversed().map(tool => {
      const exposure = hermesContextExposure(tool.name, true, mode === 'candidate');
      return { name: tool.name, description: tool.description, schema: tool.parameters,
        exposure: mode === 'all' && exposure === 'DEFERRED' ? 'DIRECT' : exposure };
    }), () => true);
  };
  const all = session('all').capture(), five = session('five').capture(), candidate = session('candidate');
  const first = candidate.capture();
  const pdf = 'pdf_prepare';
  const retained = ['context_result_read', 'operation_execute', 'task_finish', 'ui_discover', 'ui_inspect', 'ui_present', 'ui_request_input'];
  expect(all.tools).toHaveLength(count);
  expect(first.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(retained));
  expect(first.tools.map(tool => tool.name)).toEqual(first.tools.map(tool => tool.name).sort());
  expect(session('candidate').capture()).toEqual(first);
  expect(hermesContextExposure('ui_create_widget', false, true)).toBe('HIDDEN');
  expect(hermesContextExposure('ui_create_widget', true, true)).toBe('DEFERRED');
  expect(first.schemaBytes).toBeLessThan(five.schemaBytes);
  expect(five.schemaBytes).toBeLessThan(all.schemaBytes);
  expect(five.tools.some(tool => tool.name === pdf)).toBe(true);

  const discover = { name: CONTEXT_DISCOVER_TOOLS.name, args: { query: pdf } };
  const describe = { name: CONTEXT_DESCRIBE_TOOL.name, args: { name: pdf } };
  const examples = candidate.discover(discover.args.query), described = candidate.describe(describe.args.name);
  expect(examples).toEqual([expect.objectContaining({ name: pdf })]);
  expect(JSON.stringify(described?.schema)).toBe(JSON.stringify(hostTools.find(tool => tool.name === pdf)?.parameters));
  expect(candidate.canInvoke(pdf)).toBe(false);
  const next = candidate.capture();
  expect(next.tools.map(tool => tool.name)).toContain(pdf);
  expect(candidate.canInvoke(pdf)).toBe(true);
  expect(next.digest).not.toBe(first.digest);
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const summarize = ({ tools, schemaBytes, digest }: typeof first) => ({ count: tools.length, schemaBytes, digest });
  console.info('T15 synthetic schema measurement', JSON.stringify({ catalog: count, all: summarize(all), five: summarize(five),
    candidateInitial: summarize(first), candidateNext: summarize(next), discoveryCalls: 2,
    discoveryCallBytes: bytes(discover) + bytes(describe), discoveryResultBytes: bytes(examples) + bytes(described) }));
});


it('records explicit TypeScript import-type edges without treating runtime expressions as declarations', async () => {
  const { buildRepoMap } = await repoMap() as typeof import('../packages/workspace/repo-map.ts');
  const source = [
    "import type { Local } from './same';",
    "export type Shape = { next: import('./type-only').Shape; local: import('./same').Local };",
    "export type Factory = typeof import('./factory');",
    "const deferred = () => import('./runtime');",
  ].join('\n');
  const result = buildRepoMap(['src/input.ts'], () => source);
  expect(result.files[0]).toEqual({
    path: 'src/input.ts', mode: 'PARSED', imports: ['./factory', './same', './type-only'],
    exports: [{ name: 'Factory', line: 3 }, { name: 'Shape', line: 2 }],
  });
});

