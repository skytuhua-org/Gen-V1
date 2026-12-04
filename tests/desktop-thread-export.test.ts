import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {createHash} from 'node:crypto';
import type {DesktopSurface, DesktopThreadExportResult} from '../packages/desktop-contract/index.ts';
import {createNativeExportFixture, documentUrl, nativeExportContractTests, NativeContents, NativeDownload} from './fixtures/native-export-download.ts';

type Outcome = {result?: DesktopThreadExportResult; error?: Error};
const payload = (overrides: Record<string, unknown> = {}) => ({threadId: 'thread-a', filename: 'export-demo-2026-11-21.md', content: '<!-- gen-v1-thread-export v1 -->\n# Export demo\n', ...overrides});
const implementation = async () => {
  const module = await import('../apps/desktop/thread-export.ts').catch(() => null);
  expect(module?.createThreadExportDownloads, 'Native export must use a bounded explicit one-use download policy.').toBeTypeOf('function');
  return module!;
};
async function fixture(surface: DesktopSurface = {kind: 'main'}) {
  const module = await implementation(), policy = module.createThreadExportDownloads();
  return createNativeExportFixture(policy, surface, (owner, input) => policy.export(owner as never, input), () => payload());
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {vi.useRealTimers(); vi.unstubAllGlobals();});

nativeExportContractTests(fixture);

it('keeps an ordinary download denied without an explicit thread export request', async () => {
  const f = await fixture(), {event} = f.download(); expect(event.preventDefault).toHaveBeenCalledOnce();
});

it('does not let the memory export guard veto an admitted thread export', async () => {
  const threadModule = await implementation();
  const memoryModule = await import('../apps/desktop/memory-export.ts');
  const threadPolicy = threadModule.createThreadExportDownloads(), memoryPolicy = memoryModule.createMemoryExportDownloads();
  const contents = new NativeContents();
  memoryPolicy.guard(contents.session as never);
  threadPolicy.guard(contents.session as never);
  const owner = {contents, documentUrl, surface: {kind: 'main'}, isCurrent: () => true};
  const pending: Promise<Outcome> = threadPolicy.export(owner as never, payload()).then(result => ({result}), error => ({error: error as Error}));
  await Promise.resolve();
  const requested = contents.requests[0], item = Object.assign(new NativeDownload(requested.url, requested.filename), {}), event = {preventDefault: vi.fn()};
  contents.session.emit('will-download', event, item, contents, contents.mainFrame);
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(item.dialog).toMatchObject({title: 'Export thread'});
  item.emit('done', {}, 'cancelled');
  expect((await pending).result?.status).toBe('cancelled');
});

it('admits the exact Markdown payload once and acknowledges only a completed native save', async () => {
  const f = await fixture(), pending = f.request(); let settled = false; void pending.then(() => {settled = true;});
  await Promise.resolve();
  const request = f.contents.requests[0], text = Buffer.from(request.url.split(',', 2)[1], 'base64').toString('utf8');
  expect(text).toBe(payload().content); expect(request.filename).toBe('export-demo-2026-11-21.md');
  expect(request.url).toMatch(/^data:text\/markdown;charset=utf-8;harness-thread-export=[a-f0-9]+;base64,/);
  expect(f.contents.scripts[0].worldId).not.toBe(0); expect(f.contents.scripts[0].worldId).not.toBe(999);
  const {item, event} = f.download(); expect(event.preventDefault).not.toHaveBeenCalled();
  expect(item.dialog).toMatchObject({title: 'Export thread', defaultPath: 'export-demo-2026-11-21.md', filters: [{name: 'Markdown', extensions: ['md']}]});
  await Promise.resolve(); expect(settled).toBe(false);
  const replay = f.download(); expect(replay.event.preventDefault).toHaveBeenCalledOnce();
  item.emit('done', {}, 'completed');
  expect(await pending).toEqual({result: {status: 'saved', admitted: true, filename: request.filename, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex')}});
  expect(f.contents.listenerCount('destroyed')).toBe(0); expect(vi.getTimerCount()).toBe(0);
});

it.each(['origin', 'url', 'filename', 'chain', 'frame', 'contents'] as const)('does not consume the permit for a foreign %s', async field => {
  const f = await fixture(), pending = f.request(); await Promise.resolve();
  const changes: Partial<NativeDownload> = field === 'origin' ? {origin: ''} : field === 'url' ? {url: 'https://example.com/file.md'} : field === 'filename' ? {filename: 'other.md'} : field === 'chain' ? {chain: ['https://example.com/redirect']} : {};
  const denied = f.download(changes, field === 'contents' ? new NativeContents() : f.contents, field === 'frame' ? {url: documentUrl} : f.contents.mainFrame);
  expect(denied.event.preventDefault).toHaveBeenCalledOnce();
  const admitted = f.download(); expect(admitted.event.preventDefault).not.toHaveBeenCalled(); admitted.item.emit('done', {}, 'cancelled');
  expect((await pending).result?.status).toBe('cancelled');
});

it.each(['origin', 'url', 'filename', 'chain', 'frame'] as const)('retains only a fixed %s refusal reason until admission expiry', async field => {
  const f = await fixture(), pending = f.request(); await Promise.resolve();
  const privateValue = 'private-value-that-must-not-appear';
  const changes: Partial<NativeDownload> = field === 'origin' ? {origin: privateValue} : field === 'url' ? {url: privateValue} : field === 'filename' ? {filename: privateValue} : field === 'chain' ? {chain: [privateValue]} : {};
  expect(f.download(changes, f.contents, field === 'frame' ? {url: privateValue} : f.contents.mainFrame).event.preventDefault).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(10_000);
  expect((await pending).error?.message).toBe('Thread export: the native download was not admitted before expiry (refusal=' + field.toUpperCase() + '_MISMATCH).');
  expect(vi.getTimerCount()).toBe(0);
});

it('cleans the admitted export when the native received-byte getter throws', async () => {
  const f = await fixture(), pending = f.request(); await Promise.resolve(); const {item} = f.download();
  item.getReceivedBytes = () => {throw Error('private-native-getter-detail');};
  expect(() => item.emit('done', {}, 'completed')).not.toThrow();
  expect((await pending).error?.message).toBe('Thread export: native save completion could not be verified.');
  expect(item.cancelled).toBe(true); expect(vi.getTimerCount()).toBe(0); expect(item.listenerCount('done')).toBe(0);
  expect(f.download().event.preventDefault).toHaveBeenCalledOnce();
});

it('bounds active exports across windows and releases capacity after terminal cancellation', async () => {
  const policy = (await implementation()).createThreadExportDownloads();
  const entries = Array.from({length: 5}, (_, index) => {
    const contents = new NativeContents(); contents.id += index; policy.guard(contents.session as never);
    const owner = {contents, surface: {kind: 'main'}, documentUrl, isCurrent: () => true};
    const request = (): Promise<Outcome> => policy.export(owner as never, payload()).then(result => ({result}), error => ({error}));
    return {contents, request};
  });
  const pending = entries.slice(0, 4).map(entry => entry.request()); await Promise.resolve();
  expect((await entries[4].request()).error).toBeInstanceOf(Error); expect(entries[4].contents.requests).toHaveLength(0);
  entries[0].contents.emit('destroyed'); expect((await pending[0]).error).toBeInstanceOf(Error);
  const next = entries[4].request(); await Promise.resolve(); expect(entries[4].contents.requests).toHaveLength(1);
  for (const entry of entries.slice(1)) entry.contents.emit('destroyed');
  await Promise.all([...pending, next]); expect(vi.getTimerCount()).toBe(0);
});

it.each<Record<string, unknown>>([
  {threadId: 42}, {threadId: 'thread a'}, {threadId: '__proto__'},
  {filename: 'Export-Demo-2026-11-21.md'}, {filename: 'export-demo.md'}, {filename: '../escape-2026-11-21.md'}, {filename: 'no-date.md'},
  {content: 42}, {content: 'has a\0NUL'},
  {extra: 'field'},
])('rejects an invalid payload field before creating a grant: %j', async overrides => {
  const f = await fixture(); expect((await f.request(payload(overrides))).error).toBeInstanceOf(Error); expect(f.contents.requests).toHaveLength(0);
});

it.each([null, 'string', 42, ['array'], {threadId: 'thread-a', filename: 'export-demo-2026-11-21.md', content: 'x', extra: 'key'}])('rejects a malformed payload before creating a grant: %j', async input => {
  const f = await fixture(); expect((await f.request(input)).error?.message).toBe('Thread export: a valid export payload is required.');
  expect(f.contents.requests).toHaveLength(0);
});

it('bounds UTF-8 input before script execution', async () => {
  const f = await fixture();
  expect((await f.request(payload({content: 'x'.repeat(32 * 1024 * 1024 + 1)}))).error).toBeInstanceOf(Error);
  expect(f.contents.requests).toHaveLength(0);
});
