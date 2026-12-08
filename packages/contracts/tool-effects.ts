import { z } from "zod";
import { Sha256Hex } from "./hashing.ts";

/** M02 execution-ledger contracts: one authority, a recoverable ToolEffect
 * ledger and single-use approvals. Append-only transitions are retained on the
 * record; the store's own event log is the durability boundary. */
const safeInteger = z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const safeNonnegativeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const safePositiveInteger = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const toolRiskSchema = z.enum(["READ", "WORKSPACE_WRITE", "HOST_EXECUTE", "NETWORK_WRITE"]);
export type ToolRisk = z.infer<typeof toolRiskSchema>;
const replayClassSchema = z.enum(["READ_RETRYABLE", "PROVIDER_IDEMPOTENT", "PROCESS_BOUND", "NONREPLAYABLE"]);
export type ReplayClass = z.infer<typeof replayClassSchema>;
const effectStateSchema = z.enum(["PREPARED", "DISPATCHED", "SUCCEEDED", "FAILED", "CANCELLED", "DENIED", "UNKNOWN_EXTERNAL_OUTCOME"]);
export type EffectState = z.infer<typeof effectStateSchema>;
export const actorRoleSchema = z.enum(["user", "run", "planning_child", "learning", "side", "background_read"]);
export type ActorRole = z.infer<typeof actorRoleSchema>;
const observationFreshnessSchema = z.enum(["CURRENT", "STALE", "INDETERMINATE"]);
export type ObservationFreshness = z.infer<typeof observationFreshnessSchema>;

export const toolOwnerSchema = z.strictObject({
  threadId: z.string(),
  runId: z.string().nullable(),
  epoch: safeInteger,
  projectId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  accountBinding: z.string().nullable(),
});
export type ToolOwner = z.infer<typeof toolOwnerSchema>;

export const toolDefinitionSchema = z.strictObject({
  id: z.string().min(1),
  version: z.literal(1),
  schemaDigest: z.string().min(1),
  risk: toolRiskSchema,
  replayClass: replayClassSchema,
  allowedRoles: z.array(actorRoleSchema).min(1),
  executorBinding: z.string().min(1),
});
export type ToolDefinitionV1 = z.infer<typeof toolDefinitionSchema>;

export const toolEffectSchema = z.strictObject({
  effectId: z.string(),
  invocationId: z.string(),
  attemptId: safePositiveInteger,
  parentInvocationId: z.string().nullable(),
  owner: toolOwnerSchema,
  toolId: z.string(),
  definitionDigest: z.string(),
  privateArgumentCommitment: z.string(),
  publicRedactedSummary: z.string(),
  targetPreconditions: z.array(z.string()),
  approvalId: z.string().nullable(),
  state: effectStateSchema,
  providerReceiptRef: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
type ToolEffectV1 = z.infer<typeof toolEffectSchema>;

const hostApprovalAuthenticatorSchema = z.strictObject({
  version: z.literal(1),
  keyId: z.string().uuid(),
  tag: z.string().regex(/^v1:[a-f0-9-]{36}:[a-f0-9]{64}$/),
});

export const approvalSchema = z.strictObject({
  approvalId: z.string(),
  operationId: z.string(),
  actionCommitment: z.string(),
  owner: toolOwnerSchema,
  targetPreconditions: z.array(z.string()),
  issuedAt: z.string(),
  expiresAt: z.string(),
  remainingUses: safeNonnegativeInteger,
  issuer: z.string(),
  hostAuthenticator: hostApprovalAuthenticatorSchema.optional(),
});
export type ApprovalV1 = z.infer<typeof approvalSchema>;

/** Legacy rows remain readable; enabled-mode dispatch requires this strict form. */
export const authenticatedApprovalSchema = approvalSchema.extend({
  issuer: z.literal("authenticated_user"),
  remainingUses: z.union([z.literal(0), z.literal(1)]),
  issuedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  hostAuthenticator: hostApprovalAuthenticatorSchema,
});


const responseId = z.string().min(1).max(400);
const responseIsoDate = z.iso.datetime({offset: true}).max(64);
const responseText = z.string().max(64 * 1024);
const responseOwnerSchema = z.strictObject({
  threadId: responseId,
  runId: responseId.nullable(),
  epoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  projectId: responseId.nullable(),
  workspaceId: responseId.nullable(),
  accountBinding: responseId.nullable(),
});
const responseOutcomeSchema = z.strictObject({value: z.unknown().optional(), error: responseText.optional()});
export const toolEffectPublicRecordResponseSchema = z.strictObject({
  effectId: responseId,
  invocationId: responseId,
  attemptId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  parentInvocationId: responseId.nullable(),
  threadId: responseId,
  owner: responseOwnerSchema,
  toolId: z.string().min(1).max(400),
  publicRedactedSummary: responseText,
  targetPreconditions: z.array(z.string().min(1).max(1024)).max(64),
  approvalId: responseId.nullable(),
  state: effectStateSchema,
  providerReceiptRef: responseId.nullable(),
  createdAt: responseIsoDate,
  updatedAt: responseIsoDate,
  transitions: z.array(z.strictObject({from: effectStateSchema.nullable(), to: effectStateSchema, at: responseIsoDate, note: z.string().max(2048).optional()})).max(200),
  outcome: responseOutcomeSchema.optional(),
});
export const toolEffectApprovalResponseSchema = z.strictObject({
  approvalId: responseId,
  operationId: responseId,
  owner: responseOwnerSchema,
  targetPreconditions: z.array(z.string().min(1).max(1024)).max(64),
  issuedAt: responseIsoDate,
  expiresAt: responseIsoDate,
  remainingUses: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  issuer: z.string().min(1).max(200),
});
export const toolEffectContextResponseSchema = z.strictObject({
  authority: z.literal('personal'),
  threadId: responseId,
  scopeKey: Sha256Hex,
  sequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  coverage: z.array(z.string().min(1).max(2048)).max(32),
  freshness: observationFreshnessSchema,
});
export const toolEffectObservationResponseSchema = z.strictObject({
  effect: toolEffectPublicRecordResponseSchema,
  approval: toolEffectApprovalResponseSchema.nullable(),
  freshness: observationFreshnessSchema,
});

export interface EffectTransition { from: EffectState | null; to: EffectState; at: string; note?: string }

/** Store entity (kind "toolEffect"): current state plus the retained
 * transition history and the settled outcome needed for dedupe replay. */
export interface ToolEffectRecord extends ToolEffectV1 {
  threadId: string;
  transitions: EffectTransition[];
  outcome?: { value?: unknown; error?: string };
}
