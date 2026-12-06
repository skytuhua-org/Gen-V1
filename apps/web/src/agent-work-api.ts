import {z} from 'zod';
import {authenticated, command, read} from './api.ts';
import {agentResultJsonSchemaFor} from '../../../packages/contracts/agent-work.ts';

type WorkState = 'QUEUED' | 'RUNNING' | 'WAITING_HUMAN' | 'COMPLETED_REPORTED' | 'VERIFIED' | 'FAILED' | 'CANCELLED' | 'INTERRUPTED';
export type AgentWorkVerification = 'NOT_REPORTED' | 'REPORTED_UNVERIFIED' | 'REPORTED_INCOMPLETE' | 'REPORTED_BLOCKED' | 'VERIFIED';
export interface AgentWorkEvidenceDetail {
  id: string; revision: number; currentRevision: number | null; status: 'current' | 'stale' | 'missing' | 'wrong-owner';
  provenance: string | null; outcome: string | null; requirementIds: string[]; reason: string | null;
}
export interface AgentWorkRow {
  workId: string; role: 'PLAN_READ' | 'RESEARCH_READ' | 'CODE_WORKTREE' | 'QA'; state: WorkState;
  failureReason: string | null; blockedReason: string | null; steerSupported: boolean;
  reportedOutcome: 'COMPLETED' | 'INCOMPLETE' | 'BLOCKED' | null; verification: AgentWorkVerification; outputStatus: 'none' | 'missing' | 'changed' | 'current';
  owner: {threadId: string; runId: string | null; epoch: number};
  worktree: string | null;
  /** Durable workspace breadcrumb. Null fields are explicit unbound states,
   * never guessed from siblings or parent grants. */
  workspace: {
    repository: string; repositoryId: string | null; branch: string | null; worktreeId: string | null; path: string | null;
    ownerThreadId: string; ownerKind: string; retained: boolean; allocationState?: string | null; allocationRevision?: number | null;
  };
  grants: {id: string; label: string; writable: boolean}[];
  budget: {tokens: number | null; ms: number | null}; outputRef: {id: string; revision: number} | null;
  repairAttempts: number; evidence: {refs: number; stale: number; outputRevision: number | null};
  updatedAt: string; revision: number;
}
export interface AgentWorkList {
  enabled: boolean; works: AgentWorkRow[]; budget: {reservedTokens: number; reservedMs: number; spentTokens: number; spentMs: number; admitted: number; completed: number; failed: number; cancelled: number; interrupted: number; limits: {tokens: number | null; ms: number | null}};
  roles: Record<string, {available: boolean; reason?: string}>;
  resources: {id: string; label: string; writable: boolean}[];
}
export interface AgentInputRow {
  inputId: string; workId?: string; targetOwner: {threadId: string}; kind: 'STEER' | 'FOLLOW_UP' | 'MESSAGE';
  order: number; delivery: 'ACCEPTED' | 'ENTERED_RUNTIME' | 'HANDLED' | 'REJECTED' | 'UNKNOWN'; error?: string; text: string | null; editable: boolean; createdAt: string; revision: number;
}
export interface AgentMessageRow {
  messageId: string; taskId: string; senderOwner: {threadId: string}; recipientOwner: {threadId: string};
  senderTitle: string; recipientTitle: string; topic: string; text?: string|null;
  receipt: {status: 'POSTED' | 'DELIVERED'; at: string}; createdAt: string;
}
export interface PlanProgress {
  extension: boolean; planId: string;
  weights?: {nodeId: string; units: number}[];
  parentRelationships?: {parentId: string; childId: string}[];
  /** Verbatim canonical status per node — reported completion, not accepted verification. Absent node = unreported. */
  reportedStatuses?: Record<string, string>;
  progress?: {completed: number; pending: number; unknown: number; total: number};
}

const id=z.string().min(1).max(160).regex(/^[\w:.-]+$/);
const iso=z.string().datetime();
const revision=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const count=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const boundedLabel=z.string().max(4096);
const utf8=(value:string)=>new TextEncoder().encode(value).byteLength;
const verificationSchema=z.enum(['NOT_REPORTED','REPORTED_UNVERIFIED','REPORTED_INCOMPLETE','REPORTED_BLOCKED','VERIFIED']);
const outputStatusSchema=z.enum(['none','missing','changed','current']);
const refSchema=z.strictObject({id:z.string().min(1).max(200),revision});
const ownerSchema=z.strictObject({threadId:id,runId:id.nullable(),epoch:count});
const childBudgetSchema=z.strictObject({tokens:z.number().int().positive().max(1_000_000).nullable(),ms:z.number().int().positive().max(1_000_000).nullable()});
const evidenceDetailSchema=z.strictObject({
 id:z.string().min(1).max(200),revision,currentRevision:revision.nullable(),status:z.enum(['current','stale','missing','wrong-owner']),
 provenance:z.string().max(8192).nullable(),outcome:z.string().max(200).nullable(),requirementIds:z.array(id).max(16),reason:z.string().max(1000).nullable(),
});
const workRowSchema=z.strictObject({
 workId:id,role:z.enum(['PLAN_READ','RESEARCH_READ','CODE_WORKTREE','QA']),state:z.enum(['QUEUED','RUNNING','WAITING_HUMAN','COMPLETED_REPORTED','VERIFIED','FAILED','CANCELLED','INTERRUPTED']),
 failureReason:z.string().max(200).nullable(),blockedReason:z.string().max(500).nullable(),steerSupported:z.boolean(),
 reportedOutcome:z.enum(['COMPLETED','INCOMPLETE','BLOCKED']).nullable(),verification:verificationSchema,outputStatus:outputStatusSchema,
 owner:ownerSchema,worktree:z.string().max(4096).nullable(),
 workspace:z.strictObject({
  repository:z.string().max(1000),repositoryId:id.nullable(),branch:z.string().max(1024).nullable(),worktreeId:id.nullable(),path:z.string().max(4096).nullable(),
  ownerThreadId:id,ownerKind:z.string().max(100),retained:z.boolean(),allocationState:z.string().max(100).nullish(),allocationRevision:revision.nullish(),
 }),
 grants:z.array(z.strictObject({id,label:boundedLabel,writable:z.boolean()})).max(16),
 budget:childBudgetSchema,outputRef:refSchema.nullable(),repairAttempts:z.number().int().min(0).max(1),
 evidence:z.strictObject({refs:count.max(8),stale:count.max(8),outputRevision:revision.nullable()}),updatedAt:iso,revision,
});
const roleAvailabilitySchema=z.strictObject({available:z.boolean(),reason:z.string().max(500).optional()});
const budgetLedgerSchema=z.strictObject({
 reservedTokens:count,reservedMs:count,spentTokens:count,spentMs:count,admitted:count,completed:count,failed:count,cancelled:count,interrupted:count,
 limits:z.strictObject({tokens:z.number().int().positive().max(1_000_000).nullable(),ms:z.number().int().positive().max(1_000_000).nullable()}),
});
const agentWorkListSchema=z.strictObject({
 enabled:z.boolean(),works:z.array(workRowSchema).max(24),budget:budgetLedgerSchema,
 roles:z.record(z.string(),roleAvailabilitySchema).refine(value=>Object.keys(value).length<=4&&Object.keys(value).every(key=>['PLAN_READ','RESEARCH_READ','CODE_WORKTREE','QA'].includes(key))),
 resources:z.array(z.strictObject({id,label:boundedLabel,writable:z.boolean()})),
});
const inputRowSchema=z.strictObject({
 inputId:id,workId:id.optional(),targetOwner:z.strictObject({threadId:id}),kind:z.enum(['STEER','FOLLOW_UP','MESSAGE']),order:count,
 delivery:z.enum(['ACCEPTED','ENTERED_RUNTIME','HANDLED','REJECTED','UNKNOWN']),error:z.string().max(1024).optional(),text:z.string().max(8192).refine(value=>utf8(value)<=8192).nullable(),editable:z.boolean(),createdAt:iso,revision,
});
const messageRowSchema=z.strictObject({
 messageId:id,taskId:id,senderOwner:z.strictObject({threadId:id}),recipientOwner:z.strictObject({threadId:id}),senderTitle:z.string().max(1024),recipientTitle:z.string().max(1024),
 topic:z.string().max(160),text:z.string().max(4096).refine(value=>utf8(value)<=4096).nullish(),receipt:z.strictObject({status:z.enum(['POSTED','DELIVERED']),at:iso}),createdAt:iso,
});
const boundedJson=z.unknown().refine(value=>new TextEncoder().encode(JSON.stringify(value)).byteLength<=65536,'Output evidence is too large');
const outputSchema=z.strictObject({
 workId:id,outputRef:refSchema.nullable(),output:boundedJson,lateArtifacts:count,reportedOutcome:z.enum(['COMPLETED','INCOMPLETE','BLOCKED']).nullable(),verification:verificationSchema,outputStatus:outputStatusSchema,evidence:z.array(evidenceDetailSchema).max(8),
});
const progressSchema=z.strictObject({completed:count,pending:count,unknown:count,total:count});
const nodeIdMap=(values:Record<string,unknown>)=>Object.keys(values).length<=96&&Object.keys(values).every(key=>id.safeParse(key).success);
const planProgressSchema=z.strictObject({
 extension:z.boolean(),planId:id,
 weights:z.array(z.strictObject({nodeId:id,units:z.number().int().positive().max(1_000_000)})).max(96).optional(),
 parentRelationships:z.array(z.strictObject({parentId:id,childId:id})).max(96).optional(),
 reportedStatuses:z.record(z.string(),z.string().max(160)).refine(nodeIdMap).optional(),progress:progressSchema.optional(),
});
const checked=<T,>(schema:z.ZodType<T>,value:unknown):T=>{const parsed=schema.safeParse(value);if(!parsed.success)throw new Error('The agent work response is invalid.');return parsed.data;};
const get = <T>(schema:z.ZodType<T>,path: string) => authenticated(() => fetch(path, {credentials: 'same-origin', cache: 'no-store'})).then(read<unknown>).then(value=>checked(schema,value));
export const getAgentWork = (taskId: string) => get(agentWorkListSchema,`/api/agent-work?taskId=${encodeURIComponent(taskId)}`);
export const getAgentWorkInputs = (taskId: string, targetThreadId: string) => get(z.strictObject({inputs:z.array(inputRowSchema).max(24)}),`/api/agent-work/inputs?taskId=${encodeURIComponent(taskId)}&targetThreadId=${encodeURIComponent(targetThreadId)}`);
export const getAgentWorkMessages = (taskId: string) => get(z.strictObject({messages:z.array(messageRowSchema).max(100)}),`/api/agent-work/messages?taskId=${encodeURIComponent(taskId)}`);
export const getAgentWorkOutput = (taskId: string, workId: string) => get(outputSchema,`/api/agent-work/output?taskId=${encodeURIComponent(taskId)}&workId=${encodeURIComponent(workId)}`);
export const getAgentWorkPlan = (taskId: string) => get(planProgressSchema,`/api/agent-work/plan?taskId=${encodeURIComponent(taskId)}`);

export const prepareAgentChildAllocation = (threadId: string, args: {workId: string; childThreadId: string}) =>
  command('agentWork.prepareChildAllocation', args, threadId);
export const createAgentWork = (threadId: string, args: {role: AgentWorkRow['role']; prompt: string; grantSubset: string[]; budget: {tokens: number | null; ms: number | null}; workId?: string; childThreadId?: string; allocationOperationId?: string; expectedOutputSchema?: Record<string, unknown>}, commandId: string = crypto.randomUUID()) =>
  command('agentWork.admit', {
    ...args,
    commandId,
    workId: args.workId ?? crypto.randomUUID(),
    childThreadId: args.childThreadId ?? crypto.randomUUID(),
    expectedOutputSchema: args.expectedOutputSchema ?? agentResultJsonSchemaFor(args.role),
  }, threadId, commandId as ReturnType<typeof crypto.randomUUID>);
export const sendAgentInput = (threadId: string, args: {workId: string; kind: 'STEER' | 'FOLLOW_UP'; text: string; inputId?: string; dedupeKey?: string}) =>
  command('agentWork.input', {...args, inputId: args.inputId ?? crypto.randomUUID(), dedupeKey: args.dedupeKey ?? crypto.randomUUID()}, threadId);
export const stopAgentWork = (threadId: string, workId: string) => command('agentWork.stop', {workId}, threadId);
export const openManagedChildWorkspace = (threadId: string, workId: string) => command('agentWork.managedChild.open', {workId}, threadId);
export const reviewManagedChildWorkspace = (threadId: string, workId: string) => command('agentWork.managedChild.review', {workId}, threadId);
export const deleteManagedChildWorkspace = (threadId: string, workId: string, expectedRevision: number) => command('agentWork.managedChild.delete', {workId, confirm: 'DELETE', expectedRevision}, threadId);
export const resumeAgentWork = (threadId: string, workId: string) => command('agentWork.resume', {workId}, threadId);
export const cancelAgentInput = (threadId: string, targetThreadId: string, inputId: string) => command('agentWork.input.cancel', {targetThreadId, inputId}, threadId);
export const editAgentInput = (threadId: string, targetThreadId: string, inputId: string, text: string, expectedRevision: number) => command('agentWork.input.edit', {targetThreadId, inputId, text, expectedRevision}, threadId);
export const reorderAgentInputs = (threadId: string, targetThreadId: string, orderedIds: string[]) => command('agentWork.input.reorder', {targetThreadId, orderedIds}, threadId);
export const postAgentMessage = (threadId: string, args: {recipientThreadId: string; topic: string; text: string; messageId?: string}) =>
  command('agentWork.message', {...args, messageId: args.messageId ?? crypto.randomUUID()}, threadId);
