import {z} from 'zod';
import type {Thread, Snapshot, ResourceGrant, LearningStatus} from './index.ts';
import {isConnectionProviderId} from './connections.ts';
import {preferencesSchema} from './preferences.ts';
import type {ConnectionAccount} from './accounts.ts';
import type {SkillSummary, SkillProposalSummary} from './skills.ts';
import type {SidebarSectionV1} from './sidebar-sections.ts';

export type ThreadNavigationRow = Pick<Thread, 'id' | 'title' | 'projectId' | 'projectName' | 'createdAt' | 'updatedAt' | 'status' | 'runId' | 'kind' | 'parentThreadId' | 'presentation'> & Partial<Pick<Thread,'workspaceId'|'modelId'|'thinkingLevel'>> & {threadRevision?: string};
/** Presentation metadata identity, not command or credential authority. */
export function threadNavigationRevision(thread: Pick<Thread,'id'|'updatedAt'> & Partial<Pick<Thread,'projectId'|'workspaceId'|'epoch'|'modelId'|'thinkingLevel'|'kind'|'parentThreadId'>>): string {
  return JSON.stringify([thread.id,thread.projectId??null,thread.workspaceId??null,thread.epoch??null,thread.updatedAt,thread.modelId??null,thread.thinkingLevel??null,thread.kind??null,thread.parentThreadId??null]);
}
export interface ShellPage<T> {sequence: number; total: number; items: T[]; nextCursor: string | null}
export interface NavigationPage extends ShellPage<ThreadNavigationRow> {
  order: 'created-desc';
  stats: {pinned: number; working: number; waiting: number; settled: number; minOrder: number; maxOrder: number};
  /** Present only when the ui.sidebarSectionsV1 flag is on. */
  sections?: SidebarSectionV1[];
}
export type ShellResourceRow = Pick<ResourceGrant, 'id' | 'threadId' | 'kind' | 'label' | 'writable' | 'path'>;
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
const nullableCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable();

export const threadNavigationRowSchema = z.strictObject({
  id: boundedId,
  title: z.string().max(1024),
  projectId: boundedId.optional(),
  projectName: z.string().max(1024).nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  status: z.enum(['ready', 'working', 'awaiting_input', 'stopped', 'interrupted', 'completed', 'failed']),
  runId: boundedId.nullable(),
  kind: z.enum(['main', 'side', 'delegate']).optional(),
  parentThreadId: boundedId.optional(),
  presentation: z.strictObject({
    pinned: z.boolean().optional(), unread: z.boolean().optional(), settled: z.boolean().optional(),
    order: z.number().finite().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).optional(),
    sectionId: boundedId.nullable().optional(), completionAlertsMuted: z.boolean().optional(),
  }).optional(),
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
export const sidebarSectionSchema = z.strictObject({
  id: boundedId, name: z.string().min(1).max(60), order: z.number().finite(),
  createdAt: isoDate, updatedAt: isoDate,
});
export const shellNavigationPageSchema = shellThreadPageSchema.extend({
  order: z.literal('created-desc'),
  stats: z.strictObject({
    pinned: count, working: count, waiting: count, settled: count,
    minOrder: z.number().finite(), maxOrder: z.number().finite(),
  }),
  sections: z.array(sidebarSectionSchema).max(50).optional(),
}).strict();
export const shellResourceRowSchema = z.strictObject({
  id: boundedId,
  threadId: boundedId,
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
  preferences: preferencesSchema.optional(),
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
const runtimeUsageSchema = z.strictObject({
  contextTokens: nullableCount.optional(), contextWindow: nullableCount.optional(), inputTokens: nullableCount.optional(), outputTokens: nullableCount.optional(),
  cost: z.number().finite().nullable().optional(), activity: z.enum(['idle', 'running', 'compacting', 'retrying', 'queued', 'starting', 'generating', 'tool', 'cleanup']).optional(),
  sessionPercent: z.number().finite().nullable().optional(), weeklyPercent: z.number().finite().nullable().optional(),
  contextBreakdown: z.array(z.strictObject({label: z.string().max(200), tokens: count})).max(64).optional(),
});
const learningReviewSchema = z.strictObject({
  sourceThreadId: boundedId, sourceRunId: boundedId, modelId: z.string().max(300), accountId: boundedId.nullable(),
  status: z.enum(['reviewing', 'completed', 'settled', 'cancelled', 'failed', 'limit', 'timeout']),
  startedAt: isoDate, finishedAt: isoDate.optional(), toolCalls: count, inputBytes: count, appliedChanges: count,
  usage: runtimeUsageSchema.optional(), error: z.string().max(4096).optional(), cleanupConfirmed: z.boolean().optional(),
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
    id: boundedId, revision: count, presentation: z.literal(true).optional(), responseSchema: boundedJsonSchemaObject,
  })).max(500),
});
