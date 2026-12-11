import {createHash} from 'node:crypto';
import type {DesktopThreadExportResult} from '../../packages/desktop-contract/index.ts';
import {desktopId} from '../../packages/desktop-contract/index.ts';
import {createSimpleExportLane,surfaceOwnsThread,type ExportOwner} from './export-download-lane.ts';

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
  const lane = createSimpleExportLane<ReturnType<typeof prepare>, DesktopThreadExportResult>({
    error,
    world: WORLD,
    ownershipError: 'the native surface does not own this thread export.',
    urlPrefix: 'data:text/markdown;charset=utf-8;harness-thread-export=',
    dialog: {title: 'Export thread', filters: [{name: 'Markdown', extensions: ['md']}], properties: ['showOverwriteConfirmation']},
    ownsSurface: (owner, prepared) => surfaceOwnsThread(owner.surface, prepared.threadId),
  });
  async function exportThread(owner: ThreadExportOwner, payload: unknown): Promise<DesktopThreadExportResult> {
    return lane.run(owner, prepare(payload));
  }
  return {guard: lane.guard, export: exportThread};
}
