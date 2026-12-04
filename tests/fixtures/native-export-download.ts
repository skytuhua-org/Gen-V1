import {EventEmitter} from 'node:events';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';
import type {DesktopSurface} from '../../packages/desktop-contract/index.ts';

export const documentUrl = 'http://127.0.0.1:4317/?desktopWindow=main-1#launch=owned';
export type NativeExportOutcome<Result> = {result?: Result; error?: Error};

export class NativeContents extends EventEmitter {
  id = 7;
  mainFrame = {url: documentUrl};
  session = new EventEmitter();
  url = documentUrl;
  destroyed = false;
  scripts: {worldId: number; code: string}[] = [];
  requests: {url: string; filename: string}[] = [];
  scriptFailure: Error | undefined;
  getURL() {return this.url;}
  isDestroyed() {return this.destroyed;}
  async executeJavaScriptInIsolatedWorld(worldId: number, scripts: {code: string}[]) {
    if (this.scriptFailure) throw this.scriptFailure;
    for (const {code} of scripts) {
      this.scripts.push({worldId, code});
      const anchor = {href: '', download: '', remove() {}, click: () => this.requests.push({url: anchor.href, filename: anchor.download})};
      runInNewContext(code, {document: {createElement: (tag: string) => {if (tag !== 'a') throw Error('Unexpected element'); return anchor;}, body: {append: () => {}}}});
    }
  }
}

export class NativeDownload extends EventEmitter {
  dialog: Record<string, unknown> | undefined;
  origin = 'http://127.0.0.1:4317';
  chain: string[];
  received: number;
  cancelled = false;
  constructor(public url: string, public filename: string) {
    super(); this.chain = [url]; this.received = url.startsWith('data:') ? Buffer.from(url.split(',', 2)[1], 'base64').length : 0;
  }
  getURL() {return this.url;}
  getURLChain() {return this.chain;}
  getFilename() {return this.filename;}
  getInitiatorOrigin() {return this.origin;}
  getReceivedBytes() {return this.received;}
  savePath = '';
  getSavePath() {return this.savePath;}
  setSaveDialogOptions(options: Record<string, unknown>) {this.dialog = options;}
  cancel() {this.cancelled = true;}
}

export type NativeExportOwner = {
  contents: NativeContents;
  documentUrl: string;
  surface: DesktopSurface;
  isCurrent: () => boolean;
};

export type NativeExportFixture<Result> = {
  owner: NativeExportOwner;
  contents: NativeContents;
  request: (input?: unknown) => Promise<NativeExportOutcome<Result>>;
  download: (changes?: Partial<NativeDownload>, from?: NativeContents, frame?: unknown) => {item: NativeDownload; event: {preventDefault: () => void}};
  revoke: () => void;
};

export function createNativeExportFixture<Result>(
  policy: {guard(session: never): void},
  surface: DesktopSurface,
  exportDownload: (owner: NativeExportOwner, input: unknown) => Promise<Result>,
  defaultInput: () => unknown,
): NativeExportFixture<Result> {
  const contents = new NativeContents(); let current = true;
  const owner = {contents, documentUrl, surface, isCurrent: () => current};
  policy.guard(contents.session as never);
  const request = (input: unknown = defaultInput()): Promise<NativeExportOutcome<Result>> => exportDownload(owner, input).then(result => ({result}), error => ({error: error as Error}));
  const download = (changes: Partial<NativeDownload> = {}, from = contents, frame: unknown = contents.mainFrame) => {
    const requested = contents.requests.at(-1) ?? {url: 'https://example.com/unrelated.exe', filename: 'unrelated.exe'};
    const item = Object.assign(new NativeDownload(requested.url, requested.filename), changes), event = {preventDefault: vi.fn()};
    contents.session.emit('will-download', event, item, from, frame); return {item, event};
  };
  return {owner, contents, request, download, revoke: () => {current = false;}};
}

export function nativeExportContractTests<Result extends {status: string}>(fixture: (surface?: DesktopSurface) => Promise<NativeExportFixture<Result>>) {
  it.each<DesktopSurface>([{kind: 'thread', threadId: 'thread-a'}, {kind: 'plan', threadId: 'thread-a'}, {kind: 'workspace', threadId: 'thread-a', tab: 'context'}])('allows the owning detached %j surface', async surface => {
    const f = await fixture(surface), pending = f.request(); await Promise.resolve(); const {item, event} = f.download();
    expect(event.preventDefault).not.toHaveBeenCalled(); item.emit('done', {}, 'cancelled'); expect((await pending).result?.status).toBe('cancelled');
  });

  it.each<DesktopSurface>([{kind: 'plugin', pluginId: 'plugin-a', scopeId: 'scope-a', surfaceId: 'view-a'}, {kind: 'browser', browserId: 'browser-a'}, {kind: 'navigation'}, {kind: 'usage', threadId: 'thread-a'}, {kind: 'thread', threadId: 'foreign'}, {kind: 'plan', threadId: 'foreign'}, {kind: 'workspace', threadId: 'foreign', tab: 'context'}, {kind: 'workspace', tab: 'context'}])('refuses a surface without this export authority: %j', async surface => {
    const f = await fixture(surface); expect((await f.request()).error).toBeInstanceOf(Error); expect(f.contents.requests).toHaveLength(0);
  });

  it('refuses a changed live owner before a pending native download is admitted', async () => {
    const f = await fixture(), pending = f.request(); await Promise.resolve(); f.revoke();
    expect(f.download().event.preventDefault).toHaveBeenCalledOnce(); expect((await pending).error).toBeInstanceOf(Error);
  });

  it.each(['navigation', 'destroyed', 'replacement frame'] as const)('revokes a pending export on %s', async cause => {
    const f = await fixture(), pending = f.request(); await Promise.resolve();
    if (cause === 'navigation') f.contents.emit('did-start-navigation', {}, 'https://example.com', false, true);
    else if (cause === 'destroyed') {f.contents.destroyed = true; f.contents.emit('destroyed');}
    else {f.contents.mainFrame = {url: documentUrl}; f.download();}
    expect((await pending).error).toBeInstanceOf(Error); expect(f.download().event.preventDefault).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });

  it('expires an unused grant and never authorizes a late matching download', async () => {
    const f = await fixture(), pending = f.request(); await Promise.resolve(); await vi.advanceTimersByTimeAsync(10_000);
    expect((await pending).error).toBeInstanceOf(Error); expect(f.download().event.preventDefault).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels a hung admitted save within its separate completion bound', async () => {
    const f = await fixture(), pending = f.request(); await Promise.resolve(); const {item} = f.download();
    await vi.advanceTimersByTimeAsync(300_000); expect((await pending).error).toBeInstanceOf(Error); expect(item.cancelled).toBe(true); expect(vi.getTimerCount()).toBe(0);
  });

  it('reports native cancellation without claiming the file was saved', async () => {
    const f = await fixture(), pending = f.request(); await Promise.resolve(); f.download().item.emit('done', {}, 'cancelled');
    expect((await pending).result).toMatchObject({admitted: true, status: 'cancelled'});
  });

  it.each(['interrupted', 'short bytes'] as const)('refuses to acknowledge a completed export after %s', async failure => {
    const f = await fixture(), pending = f.request(); await Promise.resolve(); const {item} = f.download();
    if (failure === 'short bytes') item.received--;
    item.emit('done', {}, failure === 'interrupted' ? 'interrupted' : 'completed'); expect((await pending).error).toBeInstanceOf(Error);
  });

  it('revokes the grant when fixed-script execution fails', async () => {
    const f = await fixture(); f.contents.scriptFailure = Error('Frame execution refused');
    expect((await f.request()).error?.message).toContain('Frame execution refused'); expect(f.download().event.preventDefault).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });

  it('cleans native authority immediately when script dispatch throws synchronously', async () => {
    const f = await fixture();
    f.contents.executeJavaScriptInIsolatedWorld = () => {throw Error('Native dispatch threw');};
    expect((await f.request()).error?.message).toContain('Native dispatch threw');
    expect(vi.getTimerCount()).toBe(0); expect(f.contents.listenerCount('destroyed')).toBe(0); expect(f.contents.listenerCount('did-start-navigation')).toBe(0);
    expect(f.download().event.preventDefault).toHaveBeenCalledOnce();
  });

  it('does not replace a live export with a second same-window request', async () => {
    const f = await fixture(), first = f.request(); await Promise.resolve(); expect((await f.request()).error).toBeInstanceOf(Error);
    expect(f.contents.requests).toHaveLength(1); f.download().item.emit('done', {}, 'cancelled'); expect((await first).result?.status).toBe('cancelled');
  });

  it('cancels an admitted native download when its owning document is destroyed', async () => {
    const f = await fixture(), pending = f.request(); await Promise.resolve(); const {item} = f.download();
    f.contents.emit('destroyed'); expect((await pending).error).toBeInstanceOf(Error); expect(item.cancelled).toBe(true);
    item.emit('done', {}, 'completed'); expect(vi.getTimerCount()).toBe(0);
  });
}
