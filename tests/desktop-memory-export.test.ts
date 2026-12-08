import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {DesktopSurface} from '../packages/desktop-contract/index.ts';
import type {MemoryExport} from '../packages/contracts/project-memory.ts';
import {createNativeExportFixture, nativeExportContractTests, nativeExportCapacityTests} from './fixtures/native-export-download.ts';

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

nativeExportContractTests(fixture, 'Project memory export', {
  filename: 'project-memory-project_alpha.json',
  dialog: {title: 'Export project memory', defaultPath: 'project-memory-project_alpha.json', filters: [{name: 'JSON', extensions: ['json']}]},
  verifyText: text => expect(JSON.parse(text)).toEqual(value()),
});

it('keeps an ordinary download denied without an explicit memory export request', async () => {
  const f = await fixture(), {event} = f.download(); expect(event.preventDefault).toHaveBeenCalledOnce();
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

nativeExportCapacityTests(async () => (await implementation()).createMemoryExportDownloads(), () => JSON.stringify(value()), (policy, owner, input) => policy.export(owner as never, input));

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
