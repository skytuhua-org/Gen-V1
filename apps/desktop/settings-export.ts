import {createHash} from 'node:crypto';
import type {Session, WebContents} from 'electron';
import type {DesktopSettingsExportResult} from '../../packages/desktop-contract/index.ts';
import {parseSettingsFile, SETTINGS_FILE_LIMIT} from '../../packages/contracts/settings-transfer.ts';
import type {DownloadPermit} from './memory-export.ts';
import {createSimpleExportLane,type ExportOwner} from './export-download-lane.ts';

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
 *  maps - two listeners on one session would each deny the other's owned download. */
export function createSettingsExportDownloads(host?: {guard(session: Session): void; attach(source: Map<WebContents, DownloadPermit>): void}) {
  const lane = createSimpleExportLane<ReturnType<typeof prepare>, DesktopSettingsExportResult>({
    error,
    world: WORLD,
    ownershipError: 'the native surface does not own this export.',
    urlPrefix: 'data:application/json;charset=utf-8;harness-settings-export=',
    dialog: {title: 'Export settings', filters: [{name: 'JSON', extensions: ['json']}], properties: ['showOverwriteConfirmation']},
    ownsSurface: owner => owner.surface.kind === 'main',
    ...(host !== undefined ? {host} : {}),
  });
  async function exportSettings(owner: SettingsExportOwner, serialized: unknown, filename: unknown): Promise<DesktopSettingsExportResult> {
    return lane.run(owner, prepare(serialized, filename));
  }
  return {guard: lane.guard, export: exportSettings};
}
