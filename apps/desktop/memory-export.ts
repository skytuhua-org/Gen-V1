import {createHash} from 'node:crypto';
import type {Session, WebContents} from 'electron';
import {stat, writeFile} from 'node:fs/promises';
import type {DesktopMemoryExportResult} from '../../packages/desktop-contract/index.ts';
import {memoryExportSchema, type MemoryExport} from '../../packages/contracts/project-memory.ts';
import {memoryContainsSecret} from '../../packages/core/memory-publication.ts';
import {readBoundFile} from '../../packages/core/file-access.ts';
import {attachExportDownloadGuard,runExportDownload,surfaceOwnsThread,type ExportPermit,type ExportOwner,type DownloadPermit} from './export-download-lane.ts';

// JSON escaping can expand each of the 500 permitted 2 KiB texts sixfold.
const MAX_BYTES = 8 * 1024 * 1024;
const WORLD = 1701;
export type MemoryExportOwner = ExportOwner;
export type {DownloadPermit};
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
interface MemoryPermit extends ExportPermit {
  fullyReceived: boolean;
}

/** The normal trusted-session guard remains deny-by-default, including during an export. */
export function createMemoryExportDownloads() {
  const guarded = new WeakSet<Session>(), pending = new Map<WebContents, MemoryPermit>(), foreign = new Array<Map<WebContents, DownloadPermit>>();
  function attach(source: Map<WebContents, DownloadPermit>) {foreign.push(source);}
  function guard(session: Session) {
    if (guarded.has(session)) return;
    guarded.add(session);
    attachExportDownloadGuard(session, contents => pending.get(contents) ?? foreign.map(source => source.get(contents)).find(found => found !== undefined), error);
  }
  async function exportMemory(owner: MemoryExportOwner, serialized: unknown): Promise<DesktopMemoryExportResult> {
    const prepared = prepare(serialized);
    return runExportDownload<typeof prepared, DesktopMemoryExportResult>(owner, prepared, {
      world: WORLD,
      error,
      ownsSurface: surfaceOwnsThread(owner.surface, prepared.value.scope.threadId),
      ownershipError: 'the native surface does not own this project review.',
      urlPrefix: 'data:application/json;charset=utf-8;harness-memory-export=',
      dialog: {title: 'Export project memory', filters: [{name: 'JSON', extensions: ['json']}], properties: ['showOverwriteConfirmation']},
      guard,
      pendingHas: contents => pending.has(contents),
      pendingSet: entry => pending.set(entry.owner.contents, entry as MemoryPermit),
      pendingDelete: contents => pending.delete(contents),
      pendingSize: () => pending.size,
      updated(entry, prepared, state) {
        try {if (state === 'progressing' && entry.item!.getReceivedBytes() >= prepared.bytes) (entry as MemoryPermit).fullyReceived = true;} catch { /* Byte observation is only a recovery gate. */ }
      },
      verifyDone(entry, prepared, state, finish) {
        const permit = entry as MemoryPermit;
        const recoverInterrupted = state === 'interrupted' && permit.fullyReceived === true;
        if (state !== 'completed' && !recoverInterrupted) {finish(error('the native save was interrupted or its byte count changed.')); return;}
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
            finish(undefined, 'saved');
          } catch (cause) {
            finish(cause instanceof Error && cause.message.startsWith('Project memory export:') ? cause : error('native save completion could not be verified.'));
          }
        })();
      },
    });
  }
  return {guard, attach, export: exportMemory};
}
