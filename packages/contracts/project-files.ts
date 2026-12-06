import { z } from 'zod';
import { Sha256Hex } from './hashing.ts';
import { manualEditFileStateV1 } from './manual-edit.ts';
import { lineAttributionPreviewSchema } from './file-line-attribution.ts';

const identifier = z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/);
const fileName = z.string().min(1).max(512);
const projectPath = z.string().min(1).max(1024);

/** Directory-entry identity is intentionally sparse: file names may contain
 * invisible Unicode/control characters, which the browser renders explicitly. */
export const projectFileEntrySchema = z.strictObject({
  name: fileName,
  path: projectPath,
  kind: z.enum(['file', 'directory']),
  bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
});
export const projectFolderResponseSchema = z.strictObject({
  // Legacy host implementations may omit folder metadata that the browser does
  // not consume; entry identity and custody binding remain strictly validated.
  path: z.string().max(1024).optional(),
  bindingId: identifier.optional(),
  entries: z.array(projectFileEntrySchema).max(500),
  truncated: z.boolean().optional(),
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
