import {createHash, randomBytes} from 'node:crypto';
import type {DownloadItem, Session, WebContents, WebFrameMain} from 'electron';
import {stat, writeFile} from 'node:fs/promises';
import type {DesktopMemoryExportResult, DesktopSurface} from '../../packages/desktop-contract/index.ts';
import {memoryExportSchema, type MemoryExport} from '../../packages/contracts/project-memory.ts';
import {memoryContainsSecret} from '../../packages/core/memory-publication.ts';
import {addExportDownloadPending,hasExportDownloadPending} from './export-download-pending.ts';
import {readBoundFile} from '../../packages/core/file-access.ts';

// JSON escaping can expand each of the 500 permitted 2 KiB texts sixfold.
const MAX_BYTES = 8 * 1024 * 1024, MAX_PENDING = 4, ADMISSION_MS = 10_000, SAVE_MS = 300_000;
const WORLD = 1701;
type Refusal = 'NO_OWNED_EVENT' | 'CONTENTS_MISMATCH' | 'FRAME_MISMATCH' | 'ORIGIN_MISMATCH' | 'URL_MISMATCH' | 'CHAIN_MISMATCH' | 'FILENAME_MISMATCH';
export interface MemoryExportOwner {
  contents: WebContents;
  surface: DesktopSurface;
  documentUrl: string;
  isCurrent(): boolean;
}
interface Pending {
  owner: MemoryExportOwner;
  frame: WebFrameMain;
  origin: string;
  url: string;
  receipt: Omit<DesktopMemoryExportResult, 'status'>;
  admitted: boolean;
  fullyReceived: boolean;
  refusal: Refusal;
  item?: DownloadItem;
  timer: ReturnType<typeof setTimeout>;
  /** Save-dialog options for the owning policy; `defaultPath` is added from the receipt. */
  dialog: {title: string; filters: {name: string; extensions: string[]}[]; properties: ('showHiddenFiles' | 'createDirectory' | 'treatPackageAsDirectory' | 'showOverwriteConfirmation' | 'dontAddToRecent')[]};
  finish(error?: Error, status?: DesktopMemoryExportResult['status']): void;
  done(event: unknown, state: string): void;
  updated(event: unknown, state: string): void;
}
/** Permits owned by sibling export policies that share this session listener. */
export type DownloadPermit = Pick<Pending, 'owner' | 'frame' | 'origin' | 'url' | 'receipt' | 'admitted' | 'refusal' | 'item' | 'timer' | 'dialog' | 'finish' | 'done'> & {updated?: Pending['updated']};
const error = (reason: string) => Error('Project memory export: ' + reason);
function prepare(serialized: unknown) {
  if (typeof serialized !== 'string' || serialized.length > MAX_BYTES || Buffer.byteLength(serialized) > MAX_BYTES) throw error('the bounded serialized export is required.');
  let value: MemoryExport;
  try {value = memoryExportSchema.parse(JSON.parse(serialized));}
  catch {throw error('a valid redacted export is required.');}
  if (value.items.some(item => memoryContainsSecret(item.text) || item.text.includes('\0'))) throw error('the export contains unredacted credentials.');
  const content = JSON.stringify(value, null, 2) + '\n', bytes = Buffer.byteLength(content);
  if (bytes > MAX_BYTES) throw error('the canonical export exceeds its byte bound.');
  // IDs permit colons; Windows filenames do not. The fixed prefix avoids device names.
  const filename = 'project-memory-' + value.scope.projectId.replaceAll(':', '_') + '.json';
  return {value, content, filename, bytes, sha256: createHash('sha256').update(content).digest('hex')};
}
function surfaceOwns(surface: DesktopSurface, threadId: string) {
  return surface.kind === 'main' || (surface.kind === 'thread' || surface.kind === 'plan' || surface.kind === 'workspace') && surface.threadId === threadId;
}
function current(entry: Pick<Pending, 'owner' | 'frame'>) {
  try {
    const {owner, frame} = entry, contents = owner.contents;
    return owner.isCurrent() && !contents.isDestroyed() && contents.getURL() === owner.documentUrl && contents.mainFrame === frame && frame.url === owner.documentUrl;
  } catch {return false;}
}

/** The normal trusted-session guard remains deny-by-default, including during an export. */
export function createMemoryExportDownloads() {
  const guarded = new WeakSet<Session>(), pending = new Map<WebContents, Pending>(), foreign = new Array<Map<WebContents, DownloadPermit>>();
  function attach(source: Map<WebContents, DownloadPermit>) {foreign.push(source);}
  function guard(session: Session) {
    if (guarded.has(session)) return;
    guarded.add(session);
    session.on('will-download', (event, item, contents, frame) => {
      const entry: DownloadPermit | undefined = pending.get(contents) ?? foreign.map(source => source.get(contents)).find(found => found !== undefined);
      if (!entry) {
        if (!hasExportDownloadPending(contents)) event.preventDefault();
        return;
      }
      if (entry.admitted) {event.preventDefault(); return;}
      if (!current(entry)) {event.preventDefault(); entry.finish(error('the owning document changed.')); return;}
      try {
        const chain = item.getURLChain();
        const refusal: Refusal | undefined = contents !== entry.owner.contents ? 'CONTENTS_MISMATCH'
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
  async function exportMemory(owner: MemoryExportOwner, serialized: unknown): Promise<DesktopMemoryExportResult> {
    const prepared = prepare(serialized), frame = owner.contents.mainFrame;
    if (!surfaceOwns(owner.surface, prepared.value.scope.threadId) || !current({owner, frame})) throw error('the native surface does not own this project review.');
    if (pending.has(owner.contents) || pending.size >= MAX_PENDING) throw error('another export must finish before opening this save dialog.');
    guard(owner.contents.session);
    const origin = new URL(owner.documentUrl).origin;
    if (origin === 'null') throw error('the trusted application origin is unavailable.');
    const url = 'data:application/json;charset=utf-8;harness-memory-export=' + randomBytes(24).toString('hex') + ';base64,' + Buffer.from(prepared.content).toString('base64');
    const script = '(()=>{const link=document.createElement("a");link.href=' + JSON.stringify(url) + ';link.download=' + JSON.stringify(prepared.filename) + ';document.body.append(link);link.click();link.remove();})()';
    return new Promise<DesktopMemoryExportResult>((resolve, reject) => {
      let settled = false;
      const navigation = (details: {isMainFrame?: boolean}, _url?: string, _inPlace?: boolean, mainFrame?: boolean) => {if (details?.isMainFrame ?? mainFrame) entry.finish(error('the owning document navigated.'));};
      const destroyed = () => entry.finish(error('the owning window closed.'));
      const releasePending = addExportDownloadPending(owner.contents);
      const entry: Pending = {
        owner, frame, origin, url, admitted: false, fullyReceived: false, refusal: 'NO_OWNED_EVENT',
        receipt: {admitted: true, filename: prepared.filename, bytes: prepared.bytes, sha256: prepared.sha256},
        dialog: {title: 'Export project memory', filters: [{name: 'JSON', extensions: ['json']}], properties: ['showOverwriteConfirmation']},
        timer: setTimeout(() => entry.finish(error('the native download was not admitted before expiry (refusal=' + entry.refusal + ').')), ADMISSION_MS),
        finish(cause, status) {
          if (settled) return; settled = true;
          releasePending();
          clearTimeout(entry.timer); pending.delete(owner.contents); entry.url = '';
          owner.contents.removeListener('did-start-navigation', navigation); owner.contents.removeListener('destroyed', destroyed);
          if (entry.item) {entry.item.removeListener('done', entry.done); entry.item.removeListener('updated', entry.updated); if (cause) {try {entry.item.cancel();} catch { /* The failed request stays failed if the native item already closed. */ }}}
          if (cause) reject(cause); else resolve({...entry.receipt, status: status!});
        },
        done(_event, state) {
          if (!current(entry)) {entry.finish(error('the owning document changed before save completion.')); return;}
          if (state === 'cancelled') {entry.finish(undefined, 'cancelled'); return;}
          const recoverInterrupted = state === 'interrupted' && entry.fullyReceived;
          if (state !== 'completed' && !recoverInterrupted) {entry.finish(error('the native save was interrupted or its byte count changed.')); return;}
          void (async () => {
            try {
              const received = entry.item!.getReceivedBytes();
              // Windows may fully receive an in-memory data-url export and then
              // fail only while committing the user-selected target. After that
              // exact native choice, rewrite the bounded canonical bytes once and
              // read the same target back before acknowledging the export.
              if (recoverInterrupted || received !== prepared.bytes) {
                const savePath = entry.item!.getSavePath();
                if (!savePath || savePath.length > 1024 || savePath.includes('\0')) throw error('native save completion could not be verified.');
                if (recoverInterrupted) await writeFile(savePath, prepared.content, 'utf8');
                const info = await stat(savePath);
                if (!info.isFile() || info.size !== prepared.bytes) throw error('native save completion could not be verified.');
                const bytes = await readBoundFile(savePath, MAX_BYTES);
                if (bytes.length !== prepared.bytes || bytes.toString('utf8') !== prepared.content) throw error('native save completion could not be verified.');
              }
              entry.finish(undefined, 'saved');
            } catch (cause) {
              entry.finish(cause instanceof Error && cause.message.startsWith('Project memory export:') ? cause : error('native save completion could not be verified.'));
            }
          })();
        },
        updated(_event, state) {
          try {if (state === 'progressing' && entry.item!.getReceivedBytes() >= prepared.bytes) entry.fullyReceived = true;} catch { /* Byte observation is only a recovery gate. */ }
        },
      };
      pending.set(owner.contents, entry);
      owner.contents.on('did-start-navigation', navigation); owner.contents.once('destroyed', destroyed);
      // Fixed code and main-created bytes only; no custom isolated-world origin.
      try {
        void owner.contents.executeJavaScriptInIsolatedWorld(WORLD, [{code: script}], true).then(() => {
          if (!settled && !current(entry)) entry.finish(error('the owning document changed during export.'));
        }, cause => entry.finish(cause instanceof Error ? cause : error('the download could not start.')));
      } catch (cause) {entry.finish(cause instanceof Error ? cause : error('the download could not start.'));}
    });
  }
  return {guard, attach, export: exportMemory};
}
