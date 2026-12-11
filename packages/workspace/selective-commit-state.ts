import { z } from "zod";
import { HarnessError } from "../contracts/index.ts";
import { Sha256Hex } from "../contracts/hashing.ts";
import { selectiveCommitV1Schema } from "../contracts/workspace-checkpoints.ts";
import type { Store } from "../storage/store.ts";
import { checkedDurableState, durableStateRow, durableStateRows } from "../storage/durable-rows.ts";

const id = z.string().regex(/^[a-zA-Z0-9:_.-]{1,200}$/);
const oid = z.string().regex(/^[0-9a-f]{40}$/);
const branch = z.string().min(1);

export const SELECTIVE_COMMIT_KIND = "workspaceSelectiveCommit" as const;
export const SELECTIVE_PREVIEW_KIND = "workspaceSelectivePreview" as const;
export const SELECTIVE_APPROVAL_KIND = "workspaceSelectiveApproval" as const;

const selectivePreviewBindingSchema = z.strictObject({
  version: z.literal(1),
  managedWorktreeId: id,
  branch,
  expectedHead: oid,
  indexDigest: Sha256Hex,
  createdAt: z.iso.datetime(),
});
export type SelectivePreviewBinding = z.infer<typeof selectivePreviewBindingSchema>;

const selectiveApprovalBindingSchema = z.strictObject({
  version: z.literal(1),
  approvalId: id,
  threadId: id,
  managedWorktreeId: id,
  branch,
  expectedHead: oid,
  indexDigest: Sha256Hex,
  selectedHunks: selectiveCommitV1Schema.shape.selectedHunks.min(1),
  message: z.string().min(1).max(4000),
  createdAt: z.iso.datetime(),
});
export type SelectiveApprovalBinding = z.infer<typeof selectiveApprovalBindingSchema>;

const publicationSchema = z.strictObject({
  branch: z.enum(["not-updated", "updated", "unknown"]),
  index: z.enum(["not-published", "published", "unknown"]),
});
export type Publication = z.infer<typeof publicationSchema>;

const selectiveRecordSchema = selectiveCommitV1Schema.extend({
  uncertain: z.boolean().optional(),
  // An interrupted publication probe can legitimately record an empty head
  // when the process was cancelled before refs/heads/<branch> could be read.
  observedHead: z.union([oid, z.literal("")]).optional(),
  publication: publicationSchema.optional(),
});
export type SelectiveRecord = z.infer<typeof selectiveRecordSchema>;

function invalidSelectiveCommitState(): never {
  throw new HarnessError("SELECTIVE_COMMIT_STORE_INVALID", "Durable selective-commit state is invalid.");
}
function checkedSelectiveCommitState<T>(schema: z.ZodType<T>, value: unknown): T {
  return checkedDurableState(schema, value, invalidSelectiveCommitState);
}

export function storedSelectivePreview(store: Store, bindingId: string, threadId: string): SelectivePreviewBinding | null {
  const row = durableStateRow(store, SELECTIVE_PREVIEW_KIND, bindingId, invalidSelectiveCommitState);
  if (!row) return null;
  const value = checkedSelectiveCommitState(selectivePreviewBindingSchema, row.value);
  if (row.threadId !== threadId || value.managedWorktreeId !== bindingId) invalidSelectiveCommitState();
  return value;
}

export function storedSelectiveApproval(store: Store, approvalId: string, threadId: string): SelectiveApprovalBinding | null {
  const row = durableStateRow(store, SELECTIVE_APPROVAL_KIND, approvalId, invalidSelectiveCommitState);
  if (!row) return null;
  const value = checkedSelectiveCommitState(selectiveApprovalBindingSchema, row.value);
  if (row.threadId !== threadId || value.approvalId !== approvalId || value.threadId !== threadId) invalidSelectiveCommitState();
  return value;
}

export function storedSelectiveRecords(store: Store, bindingId: string, threadId?: string): SelectiveRecord[] {
  return durableStateRows(store, SELECTIVE_COMMIT_KIND, invalidSelectiveCommitState).flatMap(row => {
    const value = checkedSelectiveCommitState(selectiveRecordSchema, row.value);
    if (row.threadId === null || value.observedCommit !== row.id || (threadId !== undefined && row.threadId !== threadId)) invalidSelectiveCommitState();
    return value.managedWorktreeId === bindingId ? [value] : [];
  });
}
