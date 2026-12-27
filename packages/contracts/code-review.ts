import { z } from "zod";
import { Sha256Hex } from './hashing.ts';

/** Read-only contracts. These identifiers do not authorize Git or review writes. */
export const CODE_REVIEW_LIMITS = {
  files: 1000,
  patchBytes: 256 * 1024,
} as const;
export type ComparisonFile = z.infer<typeof ComparisonFileSchema>;
export interface ComparisonCheck {
  name: string;
  status: "pending" | "passed" | "failed" | "neutral" | "unknown";
}

/** Read-only Git history contracts. Scoped to the owning project and optional thread. */
export const GIT_HISTORY_LIMITS = {
  page: 50,
  rowsPerSnapshot: 1000,
  snapshotsPerOwner: 8,
  snapshotsGlobal: 64,
  idleMs: 15 * 60 * 1000,
  unpushedDepth: 10001,
} as const;
const gitHistoryOid = z.string().regex(/^[a-f0-9]{40}$/);
export const GitHistoryQuerySchema = z.strictObject({
  threadId: z.string().regex(/^[a-zA-Z0-9:_.-]{1,200}$/).optional(),
  cursor: z.string().min(1).max(200).optional(),
});
export const GitHistoryCommitQuerySchema = z.strictObject({
  threadId: z.string().regex(/^[a-zA-Z0-9:_.-]{1,200}$/).optional(),
  snapshotId: Sha256Hex,
  oid: gitHistoryOid,
});
export const GitHistoryFileQuerySchema = z.strictObject({
  threadId: z.string().regex(/^[a-zA-Z0-9:_.-]{1,200}$/).optional(),
  comparisonId: Sha256Hex,
  path: z
    .string()
    .min(1)
    .max(4096)
    .refine((value) => !value.includes("\0")),
});
export type GitHistoryCommit = z.infer<typeof GitHistoryCommitSchema>;
/** `snapshotId` is null when the working copy has no commits yet. */
export type GitHistoryPage = z.infer<typeof GitHistoryPageSchema>;
export type GitHistoryCommitDetail = z.infer<typeof GitHistoryCommitDetailSchema>;
/** Never contains a partial patch. Treat repository content as inert text. */
export type GitHistoryPatch = z.infer<typeof GitHistoryPatchSchema>;

const comparisonPath = z.string().min(1).max(4096).refine((value) => !value.includes("\0"));
const ComparisonFileSchema = z.strictObject({
  path: comparisonPath,
  oldPath: comparisonPath.optional(),
  status: z.string().min(1).max(32),
  index: z.string().max(8).optional(),
  worktree: z.string().max(8).optional(),
  untracked: z.boolean(),
  additions: z.number().int().nonnegative().nullable(),
  deletions: z.number().int().nonnegative().nullable(),
  blobOid: gitHistoryOid.optional(),
  patchUnavailable: z.enum(["unsupported-file", "unsupported-path"]).optional(),
});
const GitHistoryCommitSchema = z.strictObject({
  oid: gitHistoryOid,
  subject: z.string().max(1024),
  author: z.string().max(512),
  authoredAt: z.string().max(64),
  filesChanged: z.number().int().nonnegative().nullable(),
  pushState: z.enum(["unpushed", "notMarked", "unknown"]),
});
export const GitHistoryPageSchema = z.strictObject({
  snapshotId: Sha256Hex.nullable(),
  branch: z.string().max(1024).nullable(),
  headOid: gitHistoryOid.nullable(),
  upstreamRef: z.string().min(1).max(1024).nullable(),
  commits: z.array(GitHistoryCommitSchema).max(GIT_HISTORY_LIMITS.page),
  nextCursor: z.string().min(1).max(200).nullable(),
});
export const GitHistoryCommitDetailSchema = z.strictObject({
  comparisonId: Sha256Hex,
  oid: gitHistoryOid,
  parentOid: gitHistoryOid.nullable(),
  basis: z.enum(["first-parent", "root"]),
  files: z.array(ComparisonFileSchema).max(CODE_REVIEW_LIMITS.files),
  filesTruncated: z.boolean(),
});
export const GitHistoryPatchSchema = z.strictObject({
  comparisonId: Sha256Hex,
  file: ComparisonFileSchema,
  state: z.enum(["text", "empty", "untracked", "binary", "truncated", "unavailable"]),
  text: z.string().refine((value) => new TextEncoder().encode(value).byteLength <= CODE_REVIEW_LIMITS.patchBytes).nullable(),
  reason: z.enum(["patch-omitted", "unsupported-path", "conflict", "resource-limit", "unsupported-file"]).optional(),
});
