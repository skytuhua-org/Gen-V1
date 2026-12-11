import {createHash} from 'node:crypto';
import type {Session, WebContents} from 'electron';
import type {DesktopThreadExportResult} from '../../packages/desktop-contract/index.ts';
import {desktopId} from '../../packages/desktop-contract/index.ts';
import {attachExportDownloadGuard,runExportDownload,surfaceOwnsThread,type ExportPermit,type ExportOwner} from './export-download-lane.ts';

const MAX_BYTES = 32 * 1024 * 1024;
const WORLD = 1702;
const FILENAME = /^[a-z0-9-]{1,60}-\d{4}-\d{2}-\d{2}\.md$/;
export type ThreadExportOwner = ExportOwner;
const error = (reason: string) => Error('Thread export: ' + reason);
function prepare(payload: unknown) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.getPrototypeOf(payload) !== Object.prototype) throw error('a valid export payload is required.');
  const request = payload as Record<string, unknown>;
  if (Object.keys(request).some(key => !['threadId', 'filename', 'content'].includes(key)) || !desktopId(request.threadId)) throw error('a valid export payload is required.');
  if (typeof request.filename !== 'string' || !FILENAME.test(request.filename)) throw error('a valid export filename is required.');
  if (typeof request.content !== 'string' || request.content.includes('\0')) throw error('the Markdown export content is required.');
  const bytes = Buffer.byteLength(request.content);
  if (bytes > MAX_BYTES) throw error('the export exceeds its byte bound.');
  return {filename: request.filename, content: request.content, threadId: request.threadId as string, bytes, sha256: createHash('sha256').update(request.content).digest('hex')};
}

/** Same deny-by-default download guard as the project memory export lane. */
export function createThreadExportDownloads() {
  const guarded = new WeakSet<Session>(), pending = new Map<WebContents, ExportPermit>();
  function guard(session: Session) {
    if (guarded.has(session)) return;
    guarded.add(session);
    attachExportDownloadGuard(session, contents => pending.get(contents), error);
  }
  async function exportThread(owner: ThreadExportOwner, payload: unknown): Promise<DesktopThreadExportResult> {
    const prepared = prepare(payload);
    return runExportDownload<typeof prepared, DesktopThreadExportResult>(owner, prepared, {
      world: WORLD,
      error,
      ownsSurface: surfaceOwnsThread(owner.surface, prepared.threadId),
      ownershipError: 'the native surface does not own this thread export.',
      urlPrefix: 'data:text/markdown;charset=utf-8;harness-thread-export=',
      dialog: {title: 'Export thread', filters: [{name: 'Markdown', extensions: ['md']}], properties: ['showOverwriteConfirmation']},
      guard,
      pendingHas: contents => pending.has(contents),
      pendingSet: entry => pending.set(entry.owner.contents, entry),
      pendingDelete: contents => pending.delete(contents),
      pendingSize: () => pending.size,
      verifyDone(entry, prepared, state, finish) {
        try {
          if (state !== 'completed' || entry.item!.getReceivedBytes() !== prepared.bytes) {finish(error('the native save was interrupted or its byte count changed.')); return;}
        } catch {finish(error('native save completion could not be verified.')); return;}
        finish(undefined, 'saved');
      },
    });
  }
  return {guard, export: exportThread};
}
