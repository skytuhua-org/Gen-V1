import {createHash} from 'node:crypto';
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

export function nativeExportContractTests<Result extends {status: string}>(fixture: (surface?: DesktopSurface) => Promise<NativeExportFixture<Result>>, label: string, admission: {filename: string; dialog: Record<string, unknown>; verifyText: (text: string) => void; url?: RegExp}) {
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


  it('admits the exact payload once and acknowledges only a completed native save', async () => {
    const f = await fixture(), pending = f.request(); let settled = false; void pending.then(() => {settled = true;});
    await Promise.resolve();
    const request = f.contents.requests[0], text = Buffer.from(request.url.split(',', 2)[1], 'base64').toString('utf8');
    admission.verifyText(text); expect(request.filename).toBe(admission.filename);
    if (admission.url) expect(request.url).toMatch(admission.url);
    expect(f.contents.scripts[0].worldId).not.toBe(0); expect(f.contents.scripts[0].worldId).not.toBe(999);
    const {item, event} = f.download(); expect(event.preventDefault).not.toHaveBeenCalled();
    expect(item.dialog).toMatchObject(admission.dialog);
    await Promise.resolve(); expect(settled).toBe(false);
    const replay = f.download(); expect(replay.event.preventDefault).toHaveBeenCalledOnce();
    item.emit('done', {}, 'completed');
    expect(await pending).toEqual({result: {status: 'saved', admitted: true, filename: request.filename, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex')}});
    expect(f.contents.listenerCount('destroyed')).toBe(0); expect(vi.getTimerCount()).toBe(0);
  });


  it.each(['origin', 'url', 'filename', 'chain', 'frame', 'contents'] as const)('does not consume the permit for a foreign %s', async field => {
    const f = await fixture(), pending = f.request(); await Promise.resolve();
    const changes: Partial<NativeDownload> = field === 'origin' ? {origin: ''} : field === 'url' ? {url: 'https://example.com/file.export'} : field === 'filename' ? {filename: 'other.export'} : field === 'chain' ? {chain: ['https://example.com/redirect']} : {};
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
    expect((await pending).error?.message).toBe(label + ': the native download was not admitted before expiry (refusal=' + field.toUpperCase() + '_MISMATCH).');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cleans the admitted export when the native received-byte getter throws', async () => {
    const f = await fixture(), pending = f.request(); await Promise.resolve(); const {item} = f.download();
    item.getReceivedBytes = () => {throw Error('private-native-getter-detail');};
    expect(() => item.emit('done', {}, 'completed')).not.toThrow();
    expect((await pending).error?.message).toBe(label + ': native save completion could not be verified.');
    expect(item.cancelled).toBe(true); expect(vi.getTimerCount()).toBe(0); expect(item.listenerCount('done')).toBe(0);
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

export function nativeExportCapacityTests<Policy extends {guard(session: never): void}, Input, Result extends {status: string}>(
  createPolicy: () => Promise<Policy>,
  input: () => Input,
  exportDownload: (policy: Policy, owner: NativeExportOwner, input: Input) => Promise<Result>,
) {
  it('bounds active exports across windows and releases capacity after terminal cancellation', async () => {
    const policy = await createPolicy();
    const entries = Array.from({length: 5}, (_, index) => {
      const contents = new NativeContents(); contents.id += index; policy.guard(contents.session as never);
      const owner = {contents, surface: {kind: 'main' as const}, documentUrl, isCurrent: () => true};
      const request = (): Promise<NativeExportOutcome<Result>> => exportDownload(policy, owner, input()).then(result => ({result}), error => ({error: error as Error}));
      return {contents, request};
    });
    const pending = entries.slice(0, 4).map(entry => entry.request()); await Promise.resolve();
    expect((await entries[4].request()).error).toBeInstanceOf(Error); expect(entries[4].contents.requests).toHaveLength(0);
    entries[0].contents.emit('destroyed'); expect((await pending[0]).error).toBeInstanceOf(Error);
    const next = entries[4].request(); await Promise.resolve(); expect(entries[4].contents.requests).toHaveLength(1);
    for (const entry of entries.slice(1)) entry.contents.emit('destroyed');
    await Promise.all([...pending, next]); expect(vi.getTimerCount()).toBe(0);
  });
}
