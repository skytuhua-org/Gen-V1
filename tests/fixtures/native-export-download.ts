import {EventEmitter} from 'node:events';
import {runInNewContext} from 'node:vm';
import {vi} from 'vitest';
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

export function createNativeExportFixture<Result>(
  policy: {guard(session: never): void},
  surface: DesktopSurface,
  exportDownload: (owner: NativeExportOwner, input: unknown) => Promise<Result>,
  defaultInput: () => unknown,
) {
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
