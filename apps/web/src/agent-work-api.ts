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
  senderTitle: string; recipientTitle: string; topic: string; text?: string;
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

const get = <T>(path: string) => authenticated(() => fetch(path, {credentials: 'same-origin', cache: 'no-store'})).then(read<T>);
export const getAgentWork = (taskId: string) => get<AgentWorkList>(`/api/agent-work?taskId=${encodeURIComponent(taskId)}`);
export const getAgentWorkInputs = (taskId: string, targetThreadId: string) => get<{inputs: AgentInputRow[]}>(`/api/agent-work/inputs?taskId=${encodeURIComponent(taskId)}&targetThreadId=${encodeURIComponent(targetThreadId)}`);
export const getAgentWorkMessages = (taskId: string) => get<{messages: AgentMessageRow[]}>(`/api/agent-work/messages?taskId=${encodeURIComponent(taskId)}`);
export const getAgentWorkOutput = (taskId: string, workId: string) => get<{workId: string; output: unknown; lateArtifacts: number; reportedOutcome: AgentWorkRow['reportedOutcome']; verification: AgentWorkVerification; outputStatus: AgentWorkRow['outputStatus']; evidence: AgentWorkEvidenceDetail[]}>(`/api/agent-work/output?taskId=${encodeURIComponent(taskId)}&workId=${encodeURIComponent(workId)}`);
export const getAgentWorkPlan = (taskId: string) => get<PlanProgress>(`/api/agent-work/plan?taskId=${encodeURIComponent(taskId)}`);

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
