import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {createHash} from 'node:crypto';
import type {DesktopSurface, DesktopPatchSaveResult} from '../packages/desktop-contract/index.ts';
import {createNativeExportFixture, documentUrl, nativeExportContractTests, nativeExportCapacityTests, NativeContents, NativeDownload} from './fixtures/native-export-download.ts';

type Outcome = {result?: DesktopPatchSaveResult; error?: Error};
const patchText = 'diff --git a/one.txt b/one.txt\nindex 0000000..1111111 100644\n--- a/one.txt\n+++ b/one.txt\n@@ -1 +1 @@\n-old\n+new\n';
const payload = (overrides: Record<string, unknown> = {}) => {
  const merged: Record<string, unknown> = {filename: 'workspace-main-unstaged.patch', contentBase64: Buffer.from(patchText, 'utf8').toString('base64'), threadId: 'thread-a', ...overrides};
  if (!('sha256' in overrides) && typeof merged.contentBase64 === 'string') merged.sha256 = createHash('sha256').update(Buffer.from(merged.contentBase64, 'base64')).digest('hex');
  return merged;
};
const implementation = async () => {
  const module = await import('../apps/desktop/patch-save.ts').catch(() => null);
  expect(module?.createPatchSaveDownloads, 'Patch save must use a bounded explicit one-use download policy.').toBeTypeOf('function');
  return module!;
};
async function fixture(surface: DesktopSurface = {kind: 'main'}) {
  const module = await implementation(), policy = module.createPatchSaveDownloads();
  return createNativeExportFixture(policy, surface, (owner, input) => policy.save(owner as never, input), () => payload());
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {vi.useRealTimers(); vi.unstubAllGlobals();});

nativeExportContractTests(fixture, 'Patch save', {
  filename: 'workspace-main-unstaged.patch',
  dialog: {title: 'Save patch', defaultPath: 'workspace-main-unstaged.patch'},
  verifyText: text => expect(text).toBe(patchText),
  url: /^data:text\/x-diff;charset=utf-8;harness-patch-save=[a-f0-9]+;base64,/,
});

it('keeps an ordinary download denied without an explicit patch save request', async () => {
  const f = await fixture(), {event} = f.download(); expect(event.preventDefault).toHaveBeenCalledOnce();
});

it('does not let the memory export guard veto an admitted patch save', async () => {
  const patchModule = await implementation();
  const memoryModule = await import('../apps/desktop/memory-export.ts');
  const patchPolicy = patchModule.createPatchSaveDownloads(), memoryPolicy = memoryModule.createMemoryExportDownloads();
  const contents = new NativeContents();
  memoryPolicy.guard(contents.session as never);
  patchPolicy.guard(contents.session as never);
  const owner = {contents, documentUrl, surface: {kind: 'main'}, isCurrent: () => true};
  const pending: Promise<Outcome> = patchPolicy.save(owner as never, payload()).then(result => ({result}), error => ({error: error as Error}));
  await Promise.resolve();
  const requested = contents.requests[0], item = Object.assign(new NativeDownload(requested.url, requested.filename), {}), event = {preventDefault: vi.fn()};
  contents.session.emit('will-download', event, item, contents, contents.mainFrame);
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(item.dialog).toMatchObject({title: 'Save patch'});
  item.emit('done', {}, 'cancelled');
  expect((await pending).result?.status).toBe('cancelled');
});

it('does not let the thread export guard veto an admitted patch save', async () => {
  const patchModule = await implementation();
  const threadModule = await import('../apps/desktop/thread-export.ts');
  const patchPolicy = patchModule.createPatchSaveDownloads(), threadPolicy = threadModule.createThreadExportDownloads();
  const contents = new NativeContents();
  threadPolicy.guard(contents.session as never);
  patchPolicy.guard(contents.session as never);
  const owner = {contents, documentUrl, surface: {kind: 'main'}, isCurrent: () => true};
  const pending: Promise<Outcome> = patchPolicy.save(owner as never, payload()).then(result => ({result}), error => ({error: error as Error}));
  await Promise.resolve();
  const requested = contents.requests[0], item = Object.assign(new NativeDownload(requested.url, requested.filename), {}), event = {preventDefault: vi.fn()};
  contents.session.emit('will-download', event, item, contents, contents.mainFrame);
  expect(event.preventDefault).not.toHaveBeenCalled();
  item.emit('done', {}, 'cancelled');
  expect((await pending).result?.status).toBe('cancelled');
});

nativeExportCapacityTests(async () => (await implementation()).createPatchSaveDownloads(), () => payload(), (policy, owner, input) => policy.save(owner as never, input));

it.each<Record<string, unknown>>([
  {filename: 'UPPERCASE.PATCH'}, {filename: '../escape.patch'}, {filename: 'no-extension'}, {filename: 'spaces in name.patch'},
  {contentBase64: 42}, {sha256: 'not-a-digest'}, {sha256: '0'.repeat(64)},
])('rejects an invalid payload field before creating a grant: %j', async overrides => {
  const f = await fixture(); expect((await f.request(payload(overrides))).error).toBeInstanceOf(Error); expect(f.contents.requests).toHaveLength(0);
});

it('rejects an oversize payload before creating a grant', async () => {
  const f = await fixture(), big = Buffer.alloc(4 * 1024 * 1024 + 1, 0x41);
  expect((await f.request(payload({contentBase64: big.toString('base64')}))).error).toBeInstanceOf(Error);
  expect(f.contents.requests).toHaveLength(0);
});
