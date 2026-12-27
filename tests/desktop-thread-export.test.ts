import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {DesktopSurface, DesktopThreadExportResult} from '../packages/desktop-contract/index.ts';
import {createNativeExportFixture, documentUrl, nativeExportContractTests, nativeExportCapacityTests, NativeContents, NativeDownload} from './fixtures/native-export-download.ts';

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

nativeExportContractTests(fixture, 'Thread export', {
  filename: 'export-demo-2026-11-21.md',
  dialog: {title: 'Export thread', defaultPath: 'export-demo-2026-11-21.md', filters: [{name: 'Markdown', extensions: ['md']}]},
  verifyText: text => expect(text).toBe(payload().content),
  url: /^data:text\/markdown;charset=utf-8;harness-thread-export=[a-f0-9]+;base64,/,
});

it('keeps an ordinary download denied without an explicit thread export request', async () => {
  const f = await fixture(), {event} = f.download(); expect(event.preventDefault).toHaveBeenCalledOnce();
});

it('does not let the settings export guard veto an admitted thread export', async () => {
  const threadModule = await implementation();
  const settingsModule = await import('../apps/desktop/settings-export.ts');
  const threadPolicy = threadModule.createThreadExportDownloads(), settingsPolicy = settingsModule.createSettingsExportDownloads();
  const contents = new NativeContents();
  settingsPolicy.guard(contents.session as never);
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

nativeExportCapacityTests(async () => (await implementation()).createThreadExportDownloads(), () => payload(), (policy, owner, input) => policy.export(owner as never, input));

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
