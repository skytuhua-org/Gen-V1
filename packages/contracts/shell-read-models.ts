import {z} from 'zod';
import type {Thread, Snapshot, ResourceGrant, LearningStatus} from './index.ts';
import {isConnectionProviderId} from './connections.ts';
import {preferencePatchSchema} from './preferences.ts';
import {PlanningQuestionSchema} from './planning-question.ts';
import {runtimeUsagePatchSchema, taskStatusSchema, threadPresentationSchema} from './durable-entities.ts';
import type {ConnectionAccount} from './accounts.ts';
import type {SkillSummary, SkillProposalSummary} from './skills.ts';

export type ThreadNavigationRow = Pick<Thread, 'id' | 'title' | 'projectId' | 'projectName' | 'createdAt' | 'updatedAt' | 'status' | 'runId' | 'kind' | 'parentThreadId' | 'presentation'> & Partial<Pick<Thread,'workspaceId'|'modelId'|'thinkingLevel'>> & {threadRevision?: string};
/** Presentation metadata identity, not command or credential authority. */
export function threadNavigationRevision(thread: Pick<Thread,'id'|'updatedAt'> & Partial<Pick<Thread,'projectId'|'workspaceId'|'epoch'|'modelId'|'thinkingLevel'|'kind'|'parentThreadId'>>): string {
  return JSON.stringify([thread.id,thread.projectId??null,thread.workspaceId??null,thread.epoch??null,thread.updatedAt,thread.modelId??null,thread.thinkingLevel??null,thread.kind??null,thread.parentThreadId??null]);
}
export interface ShellPage<T> {sequence: number; total: number; items: T[]; nextCursor: string | null}
export interface NavigationPage extends ShellPage<ThreadNavigationRow> {
  order: 'created-desc';
  stats: {pinned: number; working: number; waiting: number; settled: number; minOrder: number; maxOrder: number};
}
export type ShellResourceRow = Pick<ResourceGrant, 'id' | 'threadId' | 'kind' | 'label' | 'writable' | 'path'> & {threadTitle?: string};
export interface ShellSettingsReadModel {
  sequence: number;
  settings: Snapshot['settings'];
  accounts: ConnectionAccount[];
  skills: SkillSummary[];
  skillProposals: SkillProposalSummary[];
  learning: LearningStatus;
  projects: {id: string; name: string}[];
  resources: ShellResourceRow[];
  resourcePage: {total: number; nextCursor: string | null};
  counts: {threads: number; archivedThreads: number; artifacts: number; resources: number; uncertainOperations: number};
}
/** Only reference validation metadata, never a fake Snapshot or artifact values. */
export interface DraftTransferReferences {
  threads: {id: string}[];
  skills: {name: string; revision: number}[];
  userStates: {id: string; revision: number}[];
  requests: {id: string; revision: number; presentation?: unknown; responseSchema: Record<string, unknown>}[];
}

const boundedId = z.string().min(1).max(200);
const isoDate = z.iso.datetime({offset: true}).max(64);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const threadNavigationRowSchema = z.strictObject({
  id: boundedId,
  title: z.string().max(1024),
  projectId: boundedId.optional(),
  projectName: z.string().max(1024).nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  status: taskStatusSchema,
  runId: boundedId.nullable(),
  kind: z.enum(['main', 'side', 'delegate']).optional(),
  parentThreadId: boundedId.optional(),
  presentation: threadPresentationSchema.optional(),
  workspaceId: boundedId.optional(),
  modelId: z.string().max(300).nullish(),
  thinkingLevel: z.string().max(40).nullish(),
  threadRevision: z.string().max(4096).optional(),
});

const shellPageShape = {
  sequence: count,
  total: count,
  nextCursor: z.string().max(2048).nullable(),
};
export const shellThreadPageSchema = z.strictObject({
  ...shellPageShape,
  items: z.array(threadNavigationRowSchema).max(100),
});
export const shellNavigationPageSchema = shellThreadPageSchema.extend({
  order: z.literal('created-desc'),
  stats: z.strictObject({
    pinned: count, working: count, waiting: count, settled: count,
    minOrder: z.number().finite(), maxOrder: z.number().finite(),
  }),
}).strict();
export const shellResourceRowSchema = z.strictObject({
  id: boundedId,
  threadId: boundedId,
  threadTitle: z.string().max(1024).optional(),
  kind: z.enum(['project', 'file', 'database', 'export', 'attachment']),
  label: z.string().max(1024),
  writable: z.boolean(),
  path: z.string().max(4096),
});
export const shellResourcePageSchema = z.strictObject({
  ...shellPageShape,
  items: z.array(shellResourceRowSchema).max(100),
});

const providerKey = z.string().refine(isConnectionProviderId, 'Unknown connection provider.');
const shellSettingsSchema = z.strictObject({
  theme: z.enum(['light', 'dark', 'system']),
  modelId: z.string().max(300).nullable(),
  selectedAccounts: z.record(providerKey, z.string().max(200).nullable()).optional(),
  preferences: preferencePatchSchema.optional(),
});
const connectionAccountSchema = z.strictObject({
  id: boundedId,
  providerId: providerKey,
  label: z.string().max(500),
  enabled: z.boolean(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
const skillSummarySchema = z.strictObject({
  name: z.string().min(1).max(200), description: z.string().max(2048), category: z.string().max(200),
  revision: count, state: z.enum(['active', 'stale', 'archived']), enabled: z.boolean(), protected: z.boolean(),
  origin: z.enum(['user', 'agent']), managed: z.boolean(), author: z.enum(['user', 'agent', 'curator']),
  sourceThreadId: boundedId.optional(), sourceRunId: boundedId.optional(),
  createdAt: isoDate, updatedAt: isoDate, lastUsedAt: isoDate.nullable(), useCount: count, patchCount: count,
  migrationError: z.string().max(2048).optional(),
});
const skillActorSchema = z.strictObject({
  kind: z.enum(['user', 'agent', 'curator']), threadId: boundedId.optional(), runId: boundedId.optional(),
  evidence: z.array(z.string().max(1024)).max(32).optional(),
});
const skillProposalSummarySchema = z.strictObject({
  id: boundedId, createdAt: isoDate, status: z.enum(['pending', 'approved', 'rejected']),
  actor: skillActorSchema, targets: z.array(z.string().min(1).max(200)).max(100),
});
const learningReviewSchema = z.strictObject({
  sourceThreadId: boundedId, sourceRunId: boundedId, modelId: z.string().max(300), accountId: boundedId.nullable(),
  status: z.enum(['reviewing', 'completed', 'settled', 'cancelled', 'failed', 'limit', 'timeout']),
  startedAt: isoDate, finishedAt: isoDate.optional(), toolCalls: count, inputBytes: count, appliedChanges: count,
  usage: runtimeUsagePatchSchema.optional(), error: z.string().max(4096).optional(), cleanupConfirmed: z.boolean().optional(),
  engine: z.literal('hermes-source').optional(), summary: z.string().max(8192).optional(),
});
const learningStatusSchema = z.strictObject({
  supported: z.boolean(), status: z.enum(['idle', 'reviewing', 'blocked']),
  lastReview: learningReviewSchema.nullable(), lastCuratedAt: isoDate.optional(),
});
export const shellSettingsReadModelSchema = z.strictObject({
  sequence: count,
  settings: shellSettingsSchema,
  accounts: z.array(connectionAccountSchema).max(200),
  skills: z.array(skillSummarySchema).max(500),
  skillProposals: z.array(skillProposalSummarySchema).max(100),
  learning: learningStatusSchema,
  projects: z.array(z.strictObject({id: boundedId, name: z.string().max(1024)})).max(1000),
  resources: z.array(shellResourceRowSchema).max(100),
  resourcePage: z.strictObject({total: count, nextCursor: z.string().max(2048).nullable()}),
  counts: z.strictObject({threads: count, archivedThreads: count, artifacts: count, resources: count, uncertainOperations: count}),
});

const boundedJsonSchemaObject = z.record(z.string(), z.unknown()).refine(value => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 64 * 1024, 'Response schema metadata is too large.');
export const draftTransferReferencesSchema = z.strictObject({
  threads: z.array(z.strictObject({id: boundedId})).max(5000),
  skills: z.array(z.strictObject({name: z.string().min(1).max(200), revision: count})).max(500),
  userStates: z.array(z.strictObject({id: boundedId, revision: count})).max(500),
  requests: z.array(z.strictObject({
    id: boundedId, revision: count, presentation: z.union([z.literal(true), PlanningQuestionSchema]).optional(), responseSchema: boundedJsonSchemaObject,
  })).max(500),
});
