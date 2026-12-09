import {randomBytes} from 'node:crypto';
import type {Session, WebContents, WebFrameMain, DownloadItem} from 'electron';
import type {DesktopSurface} from '../../packages/desktop-contract/index.ts';
import {addExportDownloadPending,hasExportDownloadPending} from './export-download-pending.ts';

export const MAX_PENDING = 4, ADMISSION_MS = 10_000, SAVE_MS = 300_000;
export type ExportRefusal = 'NO_OWNED_EVENT' | 'CONTENTS_MISMATCH' | 'FRAME_MISMATCH' | 'ORIGIN_MISMATCH' | 'URL_MISMATCH' | 'CHAIN_MISMATCH' | 'FILENAME_MISMATCH';
export interface ExportOwner {
  contents: WebContents;
  surface: DesktopSurface;
  documentUrl: string;
  isCurrent(): boolean;
}
type Dialog = {title: string; filters: {name: string; extensions: string[]}[]; properties: ('showHiddenFiles' | 'createDirectory' | 'treatPackageAsDirectory' | 'showOverwriteConfirmation' | 'dontAddToRecent')[]};
export interface ExportPermit {
  owner: ExportOwner;
  frame: WebFrameMain;
  origin: string;
  url: string;
  receipt: {admitted: true; filename: string; bytes: number; sha256: string};
  admitted: boolean;
  refusal: ExportRefusal;
  item?: DownloadItem;
  timer: ReturnType<typeof setTimeout>;
  dialog: Dialog;
  finish(error?: Error, status?: string): void;
  done(event: unknown, state: string): void;
  updated?(event: unknown, state: string): void;
}
/** Permits owned by sibling export policies that share this session listener. */
export type DownloadPermit = ExportPermit;

export function exportOwnerCurrent(entry: Pick<ExportPermit, 'owner' | 'frame'>): boolean {
  try {
    const {owner, frame} = entry, contents = owner.contents;
    return owner.isCurrent() && !contents.isDestroyed() && contents.getURL() === owner.documentUrl && contents.mainFrame === frame && frame.url === owner.documentUrl;
  } catch {return false;}
}

export function surfaceOwnsThread(surface: DesktopSurface, threadId: string): boolean {
  return surface.kind === 'main' || (surface.kind === 'thread' || surface.kind === 'plan' || surface.kind === 'workspace') && surface.threadId === threadId;
}

/** Deny-by-default one-use download admission shared by every export lane: the
 * will-download listener admits only the exact owned event matching its permit's
 * contents, frame, origin, URL chain and filename, then consumes the permit before
 * any native callback so no second event can reuse it. */
export function attachExportDownloadGuard<Permit extends ExportPermit>(
  session: Session,
  lookup: (contents: WebContents) => Permit | undefined,
  error: (reason: string) => Error,
) {
  session.on('will-download', (event, item, contents, frame) => {
    const entry = lookup(contents);
    if (!entry) {
      if (!hasExportDownloadPending(contents)) event.preventDefault();
      return;
    }
    if (entry.admitted) {event.preventDefault(); return;}
    if (!exportOwnerCurrent(entry)) {event.preventDefault(); entry.finish(error('the owning document changed.')); return;}
    try {
      const chain = item.getURLChain();
      const refusal: ExportRefusal | undefined = contents !== entry.owner.contents ? 'CONTENTS_MISMATCH'
        : frame !== entry.frame ? 'FRAME_MISMATCH'
        : item.getInitiatorOrigin() !== entry.origin ? 'ORIGIN_MISMATCH'
        : item.getURL() !== entry.url ? 'URL_MISMATCH'
        : chain.length !== 1 || chain[0] !== entry.url ? 'CHAIN_MISMATCH'
        : item.getFilename() !== entry.receipt.filename ? 'FILENAME_MISMATCH' : undefined;
      // Retain only the fixed reason for an owned event. Unrelated events never consume the permit.
      if (refusal) {entry.refusal = refusal; event.preventDefault(); return;}
      // Consume before native callbacks. No second event can reuse the permit.
      entry.admitted = true; entry.item = item; clearTimeout(entry.timer); entry.url = '';
      item.once('done', entry.done); if (entry.updated) item.on('updated', entry.updated);
      entry.timer = setTimeout(() => entry.finish(error('the native save did not complete within five minutes.')), SAVE_MS);
      item.setSaveDialogOptions({...entry.dialog, defaultPath: entry.receipt.filename});
    } catch {event.preventDefault(); entry.finish(error('native download admission failed.'));}
  });
}

/** Shared export flow: validate ownership, admit one bounded download through the
 * guard, drive it from fixed code in the lane's isolated world, and settle exactly
 * once on save completion, cancellation, navigation or window loss. */
export function runExportDownload<Prepared extends {content: string; filename: string; bytes: number; sha256: string}, Result>(
  owner: ExportOwner,
  prepared: Prepared,
  config: {
    world: number;
    error: (reason: string) => Error;
    ownsSurface: boolean;
    ownershipError: string;
    urlPrefix: string;
    dialog: Dialog;
    guard(session: Session): void;
    pendingHas(contents: WebContents): boolean;
    pendingSet(entry: ExportPermit): void;
    pendingDelete(contents: WebContents): void;
    pendingSize(): number;
    verifyDone(entry: ExportPermit, prepared: Prepared, state: string, finish: (error?: Error, status?: string) => void): void;
    updated?(entry: ExportPermit, prepared: Prepared, state: string): void;
  },
): Promise<Result> {
  const frame = owner.contents.mainFrame, error = config.error;
  if (!config.ownsSurface || !exportOwnerCurrent({owner, frame})) throw error(config.ownershipError);
  if (config.pendingHas(owner.contents) || config.pendingSize() >= MAX_PENDING) throw error('another export must finish before opening this save dialog.');
  config.guard(owner.contents.session);
  const origin = new URL(owner.documentUrl).origin;
  if (origin === 'null') throw error('the trusted application origin is unavailable.');
  const url = config.urlPrefix + randomBytes(24).toString('hex') + ';base64,' + Buffer.from(prepared.content).toString('base64');
  const script = '(()=>{const link=document.createElement("a");link.href=' + JSON.stringify(url) + ';link.download=' + JSON.stringify(prepared.filename) + ';document.body.append(link);link.click();link.remove();})()';
  return new Promise<Result>((resolve, reject) => {
    let settled = false;
    const navigation = (details: {isMainFrame?: boolean}, _url?: string, _inPlace?: boolean, mainFrame?: boolean) => {if (details?.isMainFrame ?? mainFrame) entry.finish(error('the owning document navigated.'));};
    const destroyed = () => entry.finish(error('the owning window closed.'));
    const releasePending = addExportDownloadPending(owner.contents);
    const entry: ExportPermit = {
      owner, frame, origin, url, admitted: false, refusal: 'NO_OWNED_EVENT',
      receipt: {admitted: true, filename: prepared.filename, bytes: prepared.bytes, sha256: prepared.sha256},
      dialog: config.dialog,
      timer: setTimeout(() => entry.finish(error('the native download was not admitted before expiry (refusal=' + entry.refusal + ').')), ADMISSION_MS),
      finish(cause, status) {
        if (settled) return; settled = true;
        releasePending();
        clearTimeout(entry.timer); config.pendingDelete(owner.contents); entry.url = '';
        owner.contents.removeListener('did-start-navigation', navigation); owner.contents.removeListener('destroyed', destroyed);
        if (entry.item) {entry.item.removeListener('done', entry.done); if (entry.updated) entry.item.removeListener('updated', entry.updated); if (cause) {try {entry.item.cancel();} catch { /* The failed request stays failed if the native item already closed. */ }}}
        if (cause) reject(cause); else resolve({...entry.receipt, status} as unknown as Result);
      },
      done(_event, state) {
        if (!exportOwnerCurrent(entry)) {entry.finish(error('the owning document changed before save completion.')); return;}
        if (state === 'cancelled') {entry.finish(undefined, 'cancelled'); return;}
        config.verifyDone(entry, prepared, state, (cause, status) => entry.finish(cause, status));
      },
    };
    if (config.updated) entry.updated = (_event, state) => config.updated!(entry, prepared, state);
    config.pendingSet(entry);
    owner.contents.on('did-start-navigation', navigation); owner.contents.once('destroyed', destroyed);
    // Fixed code and main-created bytes only; no custom isolated-world origin.
    try {
      void owner.contents.executeJavaScriptInIsolatedWorld(config.world, [{code: script}], true).then(() => {
        if (!settled && !exportOwnerCurrent(entry)) entry.finish(error('the owning document changed during export.'));
      }, cause => entry.finish(cause instanceof Error ? cause : error('the download could not start.')));
    } catch (cause) {entry.finish(cause instanceof Error ? cause : error('the download could not start.'));}
  });
}
