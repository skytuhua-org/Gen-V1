import { z } from 'zod';
import { Sha256Hex } from './hashing.ts';
import { manualEditFileStateV1 } from './manual-edit.ts';
import { lineAttributionPreviewSchema } from './file-line-attribution.ts';

const identifier = z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/);
const PROJECT_FOLDER_PATH_MAX = 1024;
const PROJECT_FILE_NAME_MAX = 512;
/** Browsing joins a bounded folder path, one separator and one bounded entry name. */
export const PROJECT_ENTRY_PATH_MAX = PROJECT_FOLDER_PATH_MAX + 1 + PROJECT_FILE_NAME_MAX;
const fileName = z.string().min(1).max(PROJECT_FILE_NAME_MAX);
const projectFolderPath = z.string().max(PROJECT_FOLDER_PATH_MAX);
const projectEntryPath = z.string().min(1).max(PROJECT_ENTRY_PATH_MAX);

/** Directory-entry identity is intentionally sparse: file names may contain
 * invisible Unicode/control characters, which the browser renders explicitly. */
export const projectFileEntrySchema = z.strictObject({
  name: fileName,
  path: projectEntryPath,
  kind: z.enum(['file', 'directory']),
  bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  terminalDirectoryProof: z.string().min(1).max(2048).optional(),
});
export const projectFolderResponseSchema = z.strictObject({
  // Legacy host implementations may omit folder metadata that the browser does
  // not consume; entry identity and custody binding remain strictly validated.
  path: projectFolderPath.optional(),
  bindingId: identifier.optional(),
  entries: z.array(projectFileEntrySchema).max(500),
  truncated: z.boolean().optional(),
  terminalDirectoryProof: z.string().min(1).max(2048).optional(),
});
export const projectFileResponseSchema = z.strictObject({
  text: z.string().max(1024 * 1024).nullable(),
  binary: z.boolean(),
  sha256: Sha256Hex,
  bindingId: identifier.optional(),
  edit: manualEditFileStateV1.optional(),
  lineAttribution: lineAttributionPreviewSchema.optional(),
});
export type ProjectFileEntryResponse = z.infer<typeof projectFileEntrySchema>;
export type ProjectFolderResponse = z.infer<typeof projectFolderResponseSchema>;
export type ProjectFileResponse = z.infer<typeof projectFileResponseSchema>;
