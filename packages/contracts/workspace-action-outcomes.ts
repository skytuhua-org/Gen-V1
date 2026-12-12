import { z } from 'zod';
import { workspaceIdentifier as identifier, workspaceRevision as revision, workspaceOid as oid, workspaceRepo as repo, unicodeWellFormed as unicode, workspaceText as text } from './workspace-text-domains.ts';
import type { CommandReceipt } from './index.ts';
import type { ComparisonIdentity } from './code-review.ts';

// Durable command IDs retain the same domain at admission and read-only recovery.
export const workspaceActionTypeSchema = z.enum(['stage', 'unstage', 'discard', 'commit', 'undo', 'review-pr', 'create-pr', 'fetch', 'pull', 'stash-push', 'stash-apply', 'stash-pop', 'stash-drop']);
type WorkspaceActionType = z.infer<typeof workspaceActionTypeSchema>;
export const workspaceActionEnvelopeSchema = z.strictObject({
  id: identifier,
  type: workspaceActionTypeSchema,
  payload: z.record(z.string(), z.json()),
  threadId: identifier.optional(),
});
export interface WorkspaceActionEnvelope {
  id: string;
  type: WorkspaceActionType;
  payload: Record<string, unknown>;
  threadId?: string;
}
const local = { revision, expectedHead: oid };
// A stash OID is the merge commit git writes for the stash entry (40-hex); the
// widened form also admits the 64-hex object names SHA-256 repositories produce.
const stashOid = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);
const stashTarget = { ...local, oid: stashOid, stashRevision: z.string().regex(/^[0-9a-f]{64}$/) };
const paths = z.array(z.string().min(1).max(1024)).min(1).max(1000);
export const workspaceActionPayloadSchemas = {
  stage: z.strictObject({ ...local, paths }),
  unstage: z.strictObject({ ...local, paths }),
  discard: z.strictObject({ ...local, paths: z.array(z.string().min(1).max(1024)).length(1) }),
  commit: z.strictObject({ ...local, message: text(4000).refine((value) => value.trim().length > 0), secretApprovalId: identifier.optional() }),
  undo: z.strictObject({ ...local }),
  'review-pr': z.strictObject({
    repo: repo.optional(),
    number: z.number().int().positive(),
    event: z.enum(['COMMENT', 'APPROVE', 'REQUEST_CHANGES']),
    body: z.string().max(64000).refine(unicode),
    head: oid,
    revision,
  }),
  'create-pr': z.strictObject({
    repo: repo.optional(),
    title: text(200).refine(value => value.trim().length > 0),
    body: z.string().max(64000).refine(unicode).optional(),
    base: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9/_-]{0,150}$/).optional(),
    push: z.boolean().optional(),
    secretApprovalId: identifier.optional(),
    head: oid,
    revision,
  }),
  fetch: z.strictObject({ ...local }),
  pull: z.strictObject({ ...local }),
  'stash-push': z.strictObject({ ...local, message: text(200).refine((value) => value.trim().length > 0) }),
  'stash-apply': z.strictObject(stashTarget),
  'stash-pop': z.strictObject(stashTarget),
  'stash-drop': z.strictObject(stashTarget),
};
type WorkspaceActionPayload = z.infer<(typeof workspaceActionPayloadSchemas)[WorkspaceActionType]>;
export const workspaceActionOwnerSchema = z.strictObject({
  authority: z.strictObject({ kind: z.literal('local') }),
  projectId: identifier,
  threadId: identifier.optional(),
});
const branch = z.string().max(1024);
export const createdPullRequestResultSchema = z.strictObject({url:z.string().max(2048),head:oid,revision,repo})
  .refine(value => value.url.toLowerCase().startsWith(`https://github.com/${value.repo}/pull/`.toLowerCase()) && /^[1-9]\d*$/.test(value.url.slice(`https://github.com/${value.repo}/pull/`.length)));
export const undoneCommitResultSchema = z.strictObject({ undoneHead: oid, head: oid, message: z.string().max(64000) });
export const workspaceActionSummaryReceiptResponseSchema = z.strictObject({
  commandId: identifier,
  eventSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  result: z.strictObject({
    operationId: identifier,
    operation: workspaceActionTypeSchema,
    state: z.enum(['confirmed', 'not-applied', 'uncertain', 'revoked']),
  }),
}).refine(value => value.result.operationId === value.commandId);
const localComparison = z.strictObject({
  kind: z.literal('local'),
  id: revision,
  scope: z.enum(['staged', 'worktree']),
  headOid: oid,
  branch,
  revision,
  base: z.strictObject({ kind: z.enum(['commit', 'index']), revision: z.string().min(1).max(128) }),
  head: z.strictObject({ kind: z.enum(['index', 'worktree']), revision: z.string().min(1).max(128) }),
});
const pullComparison = z.strictObject({
  kind: z.literal('pull-request'),
  id: revision,
  repo,
  number: z.number().int().positive(),
  pullRequestId: z.string().min(1).max(200),
  baseOid: oid,
  headOid: oid,
  mergeBaseOid: oid,
  baseRef: branch,
  headRef: branch,
  semantics: z.literal('merge-base'),
});
export const workspaceActionOperationSchema = z.strictObject({
  operationId: identifier,
  operation: workspaceActionTypeSchema,
  selection: z.strictObject({
    owner: workspaceActionOwnerSchema,
    target: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('local'), scope: z.enum(['staged', 'worktree']) }),
      z.strictObject({ kind: z.literal('pull-request'), repo, number: z.number().int().positive() }),
    ]),
  }),
  comparison: z.discriminatedUnion('kind', [localComparison, pullComparison]),
  action: z.strictObject({ head: oid, revision, branch }),
  payload: z.record(z.string(), z.json()),
});
/** Exact browser journal context; none of these fields grant host write authority. */
export interface WorkspaceActionOperation {
  operationId: string;
  operation: WorkspaceActionType;
  selection: {
    owner: { authority: { kind: 'local' }; projectId: string; threadId?: string };
    target: { kind: 'local'; scope: 'staged' | 'worktree' } | { kind: 'pull-request'; repo: string; number: number };
  };
  comparison: ComparisonIdentity;
  action: { head: string; revision: string; branch: string };
  payload: WorkspaceActionPayload;
}
export type WorkspaceActionOutcome = { state: 'confirmed' | 'not-applied' | 'uncertain' | 'revoked' };
export type WorkspaceActionExecution = { state: 'confirmed'; receipt: CommandReceipt } | { state: 'not-applied' | 'uncertain' | 'revoked'; reason?: { code: string; message: string; details?: unknown } };

export interface StashFile { path: string; oldPath?: string; status: 'A' | 'M' | 'D' | 'R'; untracked: boolean }
export interface StashEntry { oid: string; index: number; message: string; branch: string | null; createdAt: string; files: StashFile[]; filesTruncated: boolean }
export interface StashList { stashRevision: string; entries: StashEntry[]; total: number; gitWrite: boolean }
/** apply/pop results; push returns `{ created: StashEntry }`; drop returns `{ dropped: true }`. */
export type StashActionResult = { restored: 'clean' | 'conflicts'; conflicts: string[]; dropped: boolean };
