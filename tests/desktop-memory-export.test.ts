import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {DesktopMemoryExportResult, DesktopSurface} from '../packages/desktop-contract/index.ts';
import type {MemoryExport} from '../packages/contracts/project-memory.ts';
import {createNativeExportFixture, documentUrl, nativeExportContractTests, NativeContents, NativeDownload} from './fixtures/native-export-download.ts';

type Outcome = {result?: DesktopMemoryExportResult; error?: Error};
const value = (): MemoryExport => ({scope: {projectId: 'project:alpha', projectIdentity: 'a'.repeat(64), threadId: 'thread-a', accountId: null, bindingDigest: 'b'.repeat(64)}, redacted: true,
  items: [{id: 'memory-a', revision: 3, kind: 'CONSTRAINT', state: 'ACCEPTED', text: 'Use UTC. Literal <script> remains text.', sourceDigests: ['c'.repeat(64)]}], tombstones: []});
const implementation = async () => {
  const module = await import('../apps/desktop/memory-export.ts').catch(() => null);
  expect(module?.createMemoryExportDownloads, 'Native export must use a bounded explicit one-use download policy.').toBeTypeOf('function');
  return module!;
};
async function fixture(surface: DesktopSurface = {kind: 'main'}) {
  const module = await implementation(), policy = module.createMemoryExportDownloads();
  return createNativeExportFixture(policy, surface, (owner, input) => policy.export(owner as never, input), () => JSON.stringify(value()));
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {vi.useRealTimers(); vi.unstubAllGlobals();});

nativeExportContractTests(fixture);

it('keeps an ordinary download denied without an explicit memory export request', async () => {
  const f = await fixture(), {event} = f.download(); expect(event.preventDefault).toHaveBeenCalledOnce();
});

it('admits canonical main-owned JSON once and acknowledges only a completed native save', async () => {
  const f = await fixture(), pending = f.request(); let settled = false; void pending.then(() => {settled = true;});
  await Promise.resolve();
  const request = f.contents.requests[0], text = Buffer.from(request.url.split(',', 2)[1], 'base64').toString('utf8');
  expect(JSON.parse(text)).toEqual(value()); expect(request.filename).toBe('project-memory-project_alpha.json');
  expect(f.contents.scripts[0].worldId).not.toBe(0); expect(f.contents.scripts[0].worldId).not.toBe(999);
  const {item, event} = f.download(); expect(event.preventDefault).not.toHaveBeenCalled();
  expect(item.dialog).toMatchObject({title: 'Export project memory', defaultPath: 'project-memory-project_alpha.json', filters: [{name: 'JSON', extensions: ['json']}]});
  await Promise.resolve(); expect(settled).toBe(false);
  const replay = f.download(); expect(replay.event.preventDefault).toHaveBeenCalledOnce();
  item.emit('done', {}, 'completed');
  expect(await pending).toEqual({result: {status: 'saved', admitted: true, filename: request.filename, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex')}});
  expect(f.contents.listenerCount('destroyed')).toBe(0); expect(vi.getTimerCount()).toBe(0);
});

it.each(['origin', 'url', 'filename', 'chain', 'frame', 'contents'] as const)('does not consume the permit for a foreign %s', async field => {
  const f = await fixture(), pending = f.request(); await Promise.resolve();
  const changes: Partial<NativeDownload> = field === 'origin' ? {origin: ''} : field === 'url' ? {url: 'https://example.com/file.json'} : field === 'filename' ? {filename: 'other.json'} : field === 'chain' ? {chain: ['https://example.com/redirect']} : {};
  const denied = f.download(changes, field === 'contents' ? new NativeContents() : f.contents, field === 'frame' ? {url: documentUrl} : f.contents.mainFrame);
  expect(denied.event.preventDefault).toHaveBeenCalledOnce();
  const admitted = f.download(); expect(admitted.event.preventDefault).not.toHaveBeenCalled(); admitted.item.emit('done', {}, 'cancelled');
  expect((await pending).result?.status).toBe('cancelled');
});

it('revokes navigation from the current Electron main-frame event details', async () => {
  const f = await fixture(), pending = f.request(); await Promise.resolve();
  f.contents.emit('did-start-navigation', {isMainFrame: true});
  expect(vi.getTimerCount()).toBe(0); expect((await pending).error).toBeInstanceOf(Error);
  expect(f.download().event.preventDefault).toHaveBeenCalledOnce();
});

it('uses current frame details before deprecated navigation arguments', async () => {
  const f = await fixture(), pending = f.request(); await Promise.resolve();
  f.contents.emit('did-start-navigation', {isMainFrame: false}, 'https://example.com', false, true);
  const {item, event} = f.download(); expect(event.preventDefault).not.toHaveBeenCalled();
  item.emit('done', {}, 'cancelled'); expect((await pending).result?.status).toBe('cancelled');
});

it.each(['origin', 'url', 'filename', 'chain', 'frame'] as const)('retains only a fixed %s refusal reason until admission expiry', async field => {
  const f = await fixture(), pending = f.request(); await Promise.resolve();
  const privateValue = 'private-value-that-must-not-appear';
  const changes: Partial<NativeDownload> = field === 'origin' ? {origin: privateValue} : field === 'url' ? {url: privateValue} : field === 'filename' ? {filename: privateValue} : field === 'chain' ? {chain: [privateValue]} : {};
  expect(f.download(changes, f.contents, field === 'frame' ? {url: privateValue} : f.contents.mainFrame).event.preventDefault).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(10_000);
  expect((await pending).error?.message).toBe('Project memory export: the native download was not admitted before expiry (refusal=' + field.toUpperCase() + '_MISMATCH).');
  expect(vi.getTimerCount()).toBe(0);
});

it('recovers a fully received interrupted save only at the exact user-selected target', async () => {
  const f = await fixture(), pending = f.request(); await Promise.resolve();
  const {item} = f.download(), directory = await mkdtemp(join(tmpdir(), 'memory-export-recovery-'));
  try {
    const request = f.contents.requests[0], expected = Buffer.from(request.url.split(',', 2)[1], 'base64').toString('utf8');
    item.savePath = join(directory, 'chosen.json');
    item.emit('updated', {}, 'progressing');
    item.received = 0;
    item.emit('done', {}, 'interrupted');
    expect(await pending).toEqual({result: {status: 'saved', admitted: true, filename: request.filename, bytes: Buffer.byteLength(expected), sha256: createHash('sha256').update(expected).digest('hex')}});
    expect((await readFile(item.savePath)).toString('utf8')).toBe(expected);
  } finally {await rm(directory, {recursive: true, force: true});}
});

it('does not rewrite an interrupted save before the complete export was received', async () => {
  const f = await fixture(), pending = f.request(); await Promise.resolve();
  const {item} = f.download(); item.received = 0; item.emit('updated', {}, 'progressing');
  item.emit('done', {}, 'interrupted'); expect((await pending).error).toBeInstanceOf(Error);
});

it('cleans the admitted export when the native received-byte getter throws', async () => {
  const f = await fixture(), pending = f.request(); await Promise.resolve(); const {item} = f.download();
  item.getReceivedBytes = () => {throw Error('private-native-getter-detail');};
  expect(() => item.emit('done', {}, 'completed')).not.toThrow();
  expect((await pending).error?.message).toBe('Project memory export: native save completion could not be verified.');
  expect(item.cancelled).toBe(true); expect(vi.getTimerCount()).toBe(0); expect(item.listenerCount('done')).toBe(0);
  expect(f.download().event.preventDefault).toHaveBeenCalledOnce();
});

it('bounds active exports across windows and releases capacity after terminal cancellation', async () => {
  const policy = (await implementation()).createMemoryExportDownloads();
  const entries = Array.from({length: 5}, (_, index) => {
    const contents = new NativeContents(); contents.id += index; policy.guard(contents.session as never);
    const owner = {contents, surface: {kind: 'main'}, documentUrl, isCurrent: () => true};
    const request = (): Promise<Outcome> => policy.export(owner as never, JSON.stringify(value())).then(result => ({result}), error => ({error}));
    return {contents, request};
  });
  const pending = entries.slice(0, 4).map(entry => entry.request()); await Promise.resolve();
  expect((await entries[4].request()).error).toBeInstanceOf(Error); expect(entries[4].contents.requests).toHaveLength(0);
  entries[0].contents.emit('destroyed'); expect((await pending[0]).error).toBeInstanceOf(Error);
  const next = entries[4].request(); await Promise.resolve(); expect(entries[4].contents.requests).toHaveLength(1);
  for (const entry of entries.slice(1)) entry.contents.emit('destroyed');
  await Promise.all([...pending, next]); expect(vi.getTimerCount()).toBe(0);
});

it.each(['not JSON', JSON.stringify({...value(), redacted: false}), JSON.stringify({...value(), filename: '../escape.json'}), JSON.stringify({...value(), items: [{...value().items[0], sourceBody: 'unredacted'}]}), JSON.stringify({...value(), items: [{...value().items[0], text: 'client_secret=must-not-export'}]})])('rejects invalid or unredacted input before creating a grant', async serialized => {
  const f = await fixture(); expect((await f.request(serialized)).error).toBeInstanceOf(Error); expect(f.contents.requests).toHaveLength(0);
});

it.each(['private-export-marker-not-json', JSON.stringify({...value(), 'private-export-marker': 'untrusted-value'})])('returns a fixed validation error without echoing input-derived fragments', async serialized => {
  const f = await fixture();
  expect((await f.request(serialized)).error?.message).toBe('Project memory export: a valid redacted export is required.');
  expect(f.contents.requests).toHaveLength(0); expect(vi.getTimerCount()).toBe(0);
});

it('bounds UTF-8 input before JSON parsing or script execution', async () => {
  const f = await fixture(); expect((await f.request('é'.repeat(4 * 1024 * 1024 + 1))).error).toBeInstanceOf(Error); expect(f.contents.requests).toHaveLength(0);
});

it('supports the full schema with escaped control text without a one-megabyte truncation', async () => {
  const f = await fixture(), output = value();
  output.items = Array.from({length: 500}, (_, n) => ({...output.items[0], id: String(n).padEnd(200, 'i'), text: '\u0001'.repeat(2048), sourceDigests: Array(8).fill('c'.repeat(64))}));
  output.tombstones = Array.from({length: 500}, (_, n) => ({itemId: String(n).padEnd(200, 'd'), deletionRevision: 3, deletedAt: '2026-11-15T00:00:00.000Z', purgeStatus: 'PENDING'}));
  const serialized = JSON.stringify(output); expect(Buffer.byteLength(serialized)).toBeGreaterThan(6 * 1024 * 1024);
  const pending = f.request(serialized); await Promise.resolve(); const {item, event} = f.download();
  expect(event.preventDefault).not.toHaveBeenCalled(); item.emit('done', {}, 'cancelled'); expect((await pending).result?.status).toBe('cancelled');
});
