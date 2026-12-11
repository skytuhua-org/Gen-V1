import {createHash} from 'node:crypto';
import type {Session, WebContents} from 'electron';
import type {DesktopSettingsExportResult} from '../../packages/desktop-contract/index.ts';
import {parseSettingsFile, SETTINGS_FILE_LIMIT} from '../../packages/contracts/settings-transfer.ts';
import type {DownloadPermit} from './memory-export.ts';
import {attachExportDownloadGuard,runExportDownload,type ExportPermit,type ExportOwner} from './export-download-lane.ts';

const WORLD = 1702;
export type SettingsExportOwner = ExportOwner;
const error = (reason: string) => Error('Settings export: ' + reason);
function prepare(serialized: unknown, filename: unknown) {
  if (typeof serialized !== 'string' || serialized.length > SETTINGS_FILE_LIMIT || Buffer.byteLength(serialized) > SETTINGS_FILE_LIMIT) throw error('the bounded settings file is required.');
  if (typeof filename !== 'string' || !/^gen-settings-\d{4}-\d{2}-\d{2}\.json$/.test(filename)) throw error('the generated settings filename is required.');
  const parsed = parseSettingsFile(serialized);
  if (!parsed.ok) throw error('a valid gen.settings file is required.');
  const content = serialized.endsWith('\n') ? serialized : serialized + '\n', bytes = Buffer.byteLength(content);
  return {content, filename, bytes, sha256: createHash('sha256').update(content).digest('hex')};
}

/** Settings export reuses the bounded one-use download policy of project memory. When
 *  the memory policy is passed in, its single `will-download` listener serves both permit
 *  maps — two listeners on one session would each deny the other's owned download. */
export function createSettingsExportDownloads(host?: {guard(session: Session): void; attach(source: Map<WebContents, DownloadPermit>): void}) {
  const pending = new Map<WebContents, ExportPermit>();
  host?.attach(pending);
  const guarded = new WeakSet<Session>();
  function ownGuard(session: Session) {
    if (guarded.has(session)) return;
    guarded.add(session);
    attachExportDownloadGuard(session, contents => pending.get(contents), error);
  }
  const guard = (session: Session) => (host ? host.guard : ownGuard)(session);
  async function exportSettings(owner: SettingsExportOwner, serialized: unknown, filename: unknown): Promise<DesktopSettingsExportResult> {
    const prepared = prepare(serialized, filename);
    return runExportDownload<typeof prepared, DesktopSettingsExportResult>(owner, prepared, {
      world: WORLD,
      error,
      ownsSurface: owner.surface.kind === 'main',
      ownershipError: 'the native surface does not own this export.',
      urlPrefix: 'data:application/json;charset=utf-8;harness-settings-export=',
      dialog: {title: 'Export settings', filters: [{name: 'JSON', extensions: ['json']}], properties: ['showOverwriteConfirmation']},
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
  return {guard, export: exportSettings};
}
