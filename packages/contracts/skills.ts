import {z} from 'zod';
type SkillState='active'|'stale'|'archived';
export interface SkillActor {kind:'user'|'agent'|'curator';threadId?:string;runId?:string;evidence?:string[]}
export interface SkillSummary {
 name:string;description:string;category:string;revision:number;state:SkillState;enabled:boolean;protected:boolean;
 origin:'user'|'agent';managed:boolean;author:SkillActor['kind'];sourceThreadId?:string;sourceRunId?:string;
 createdAt:string;updatedAt:string;lastUsedAt:string|null;useCount:number;patchCount:number;
 migrationError?:string;
}
export interface SkillVersionSummary {revision:number;at:string;actor:SkillActor;action:string;sourceAvailability?:'retained'|'unavailable'}
export interface SkillDetail {skill:SkillSummary;content:string;document?:string;files:string[];versions:SkillVersionSummary[];nextVersionOffset:number|null}
export interface SkillOperation {
 action:'create'|'patch'|'write_file'|'remove_file'|'delete'|'restore'|'rollback';name:string;baseRevision:number;
 description?:string;category?:string;content?:string;oldText?:string;newText?:string;path?:string;revision?:number;
}
export interface SkillPolicy {requireApproval?:boolean;readVersions?:ReadonlyMap<string,number>;now?:string}
export interface SkillChangeResult {status:'applied'|'pending'|'rejected';changes:SkillSummary[];proposalId?:string;appliedOperations?:number}
export interface SkillProposalSummary {id:string;createdAt:string;status:'pending'|'approved'|'rejected';actor:SkillActor;targets:string[]}
export interface SkillProposal extends SkillProposalSummary {operations:SkillOperation[];decidedAt?:string}
export interface SkillPage {skills:SkillSummary[];nextOffset:number|null;catalogId:string}

const responseId = z.string().min(1).max(200).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/);
const responseIsoDate = z.iso.datetime({offset: true}).max(64);
const responseCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const responseText = z.string().max(32 * 1024 * 1024);

export const skillActorResponseSchema = z.strictObject({
  kind: z.enum(['user', 'agent', 'curator']),
  threadId: responseId.optional(),
  runId: responseId.optional(),
  evidence: z.array(responseId).max(8).optional(),
});
export const skillSummaryResponseSchema = z.strictObject({
  name: responseId,
  description: z.string().max(2048),
  category: z.string().max(200),
  revision: responseCount.min(1),
  state: z.enum(['active', 'stale', 'archived']),
  enabled: z.boolean(),
  protected: z.boolean(),
  origin: z.enum(['user', 'agent']),
  managed: z.boolean(),
  author: z.enum(['user', 'agent', 'curator']),
  sourceThreadId: responseId.optional(),
  sourceRunId: responseId.optional(),
  createdAt: responseIsoDate,
  updatedAt: responseIsoDate,
  lastUsedAt: responseIsoDate.nullable(),
  useCount: responseCount,
  patchCount: responseCount,
  migrationError: z.string().max(2048).optional(),
});
export const skillVersionSummaryResponseSchema = z.strictObject({
  revision: responseCount.min(1),
  at: responseIsoDate,
  actor: skillActorResponseSchema,
  action: z.string().min(1).max(200),
  sourceAvailability: z.enum(['retained', 'unavailable']).optional(),
});
export const skillDetailResponseSchema = z.strictObject({
  skill: skillSummaryResponseSchema,
  content: responseText,
  document: responseText.optional(),
  files: z.array(z.string().min(1).max(1024)).max(512),
  versions: z.array(skillVersionSummaryResponseSchema).max(20),
  nextVersionOffset: responseCount.nullable(),
});

const skillOperationBase = {name: responseId, baseRevision: responseCount};
const operationText = z.string().max(1024 * 1024);
const operationPath = z.string().min(1).max(1024);
export const skillOperationResponseSchema = z.discriminatedUnion('action', [
  z.strictObject({...skillOperationBase, action: z.literal('create'), description: z.string().max(2048).optional(), category: z.string().max(200).optional(), content: operationText}),
  z.strictObject({...skillOperationBase, action: z.literal('patch'), description: z.string().max(2048).optional(), category: z.string().max(200).optional(), path: operationPath.optional(), content: operationText.optional(), oldText: operationText.optional(), newText: operationText.optional()}),
  z.strictObject({...skillOperationBase, action: z.literal('write_file'), path: operationPath, content: operationText}),
  z.strictObject({...skillOperationBase, action: z.literal('remove_file'), path: operationPath}),
  z.strictObject({...skillOperationBase, action: z.literal('delete')}),
  z.strictObject({...skillOperationBase, action: z.literal('restore')}),
  z.strictObject({...skillOperationBase, action: z.literal('rollback'), revision: responseCount.min(1)}),
]);
export const skillProposalResponseSchema = z.strictObject({
  id: responseId,
  createdAt: responseIsoDate,
  status: z.enum(['pending', 'approved', 'rejected']),
  actor: skillActorResponseSchema,
  targets: z.array(responseId).max(32),
  operations: z.array(skillOperationResponseSchema).min(1).max(32),
  decidedAt: responseIsoDate.optional(),
});
