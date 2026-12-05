import { z } from 'zod';

export const agentStatuses = ['ready', 'working', 'awaiting_input', 'stopped', 'interrupted', 'completed', 'failed', 'queued', 'cancelled', 'needs_review'] as const;
export type AgentStatus = typeof agentStatuses[number];
const id = z.string().min(1).max(500);
const cursor = z.string().min(1).max(2048);
const agentReferenceId = z.string().min(1).max(4096);
const sequence = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const agentScopeSchema = z.strictObject({
  projectId: id.nullable().optional(), // Omitted: all projects. Null: unbound personal conversations.
  statuses: z.array(z.enum(agentStatuses)).max(agentStatuses.length).optional(),
  text: z.string().trim().max(200).optional(),
  includeArchived: z.boolean().default(false),
});
export const inventoryQuerySchema = agentScopeSchema.extend({ limit: z.number().int().min(1).max(100).default(40), cursor: cursor.optional() });
export const historyQuerySchema = z.strictObject({ agentId: agentReferenceId, includeArchived: z.boolean().default(false), limit: z.number().int().min(1).max(100).default(40), cursor: cursor.optional() });
export const contentQuerySchema = historyQuerySchema.pick({ agentId: true, includeArchived: true }).extend({ cursor });
export const updatesQuerySchema = agentScopeSchema.extend({
  after: sequence, scopeKey: z.string().min(1).max(64), visibleAgentIds: z.array(agentReferenceId).max(24).default([]),
});
export type AgentScope = z.input<typeof agentScopeSchema>;
export type InventoryQuery = z.input<typeof inventoryQuerySchema>;
export type HistoryQuery = z.input<typeof historyQuerySchema>;
export type ContentQuery = z.input<typeof contentQuerySchema>;
export type UpdatesQuery = z.input<typeof updatesQuerySchema>;

const stamp = z.string().min(1).max(128);
/** Identity and canonical metadata only. Never an execution, account, or resource grant. */
export const agentSummarySchema = z.object({
  agentId: agentReferenceId, parentId: agentReferenceId.nullable(), rootId: agentReferenceId, jobId: id.nullable(), threadId: id.nullable(),
  projectId: id.nullable(), projectName: z.string().max(500).nullable(), title: z.string().max(4096), status: z.enum(agentStatuses),
  modelId: z.string().max(500).nullable(), mode: z.enum(['build', 'plan']).optional(), currentAction: z.string().max(4096).nullable(), reportedPercent: z.number().min(0).max(100).nullable(),
  createdAt: stamp, updatedAt: stamp, orderKey: z.string().max(4096), revision: z.number().int().nonnegative(), archived: z.boolean(),
  readOnly: z.boolean(), metadata: z.enum(['thread', 'canonical_job', 'legacy_job', 'child_link_unavailable']),
});
export type AgentSummary = z.infer<typeof agentSummarySchema>;
const summaryList = (maximum: number) => z.array(agentSummarySchema).max(maximum);
export const inventoryPageSchema = z.object({
  authority: z.literal('personal'), scopeKey: z.string().min(1).max(64), sequence,
  items: summaryList(100), ancestors: summaryList(1000), nextCursor: cursor.nullable(),
});
export type InventoryPage = z.infer<typeof inventoryPageSchema>;
const sliceLength = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const messageSliceSchema = z.object({
  id, threadId: id, role: z.enum(['user', 'assistant', 'activity']), createdAt: stamp,
  runId: id.nullable(), content: z.string(), contentOffset: sliceLength, contentLength: sliceLength, nextContentCursor: cursor.nullable(),
});
export type MessageSlice = z.infer<typeof messageSliceSchema>;
export const historyPageSchema = z.object({
  authority: z.literal('personal'), agentId: agentReferenceId, threadId: id, sequence,
  messages: z.array(messageSliceSchema).max(100), nextCursor: cursor.nullable(),
});
export type HistoryPage = z.infer<typeof historyPageSchema>;
export const inventoryUpdatesSchema = z.object({
  authority: z.literal('personal'), scopeKey: z.string().min(1).max(64), fromSequence: sequence, sequence,
  resync: z.boolean(), upserts: summaryList(1000), removed: z.array(agentReferenceId).max(1000), ancestors: summaryList(1000),
  /** Re-read the bounded history window only for visible conversations whose text changed. */
  transcripts: z.array(z.strictObject({ agentId: agentReferenceId, sequence })).max(1000),
});
export type InventoryUpdates = z.infer<typeof inventoryUpdatesSchema>;
/** Consumers discard obsolete scopes/responses and resync rather than applying a gapped response. */
export function inventoryUpdateDisposition(current: Pick<InventoryPage, 'scopeKey' | 'sequence'>, update: InventoryUpdates): 'apply' | 'stale' | 'resync' {
  if (update.scopeKey !== current.scopeKey || update.sequence < current.sequence || (update.sequence === current.sequence && !update.resync)) return 'stale';
  if (update.resync || update.fromSequence !== current.sequence) return 'resync';
  return 'apply';
}
export interface PersonalAgentInventory {
  readonly authority: 'personal';
  inventory(query: InventoryQuery): InventoryPage;
  history(query: HistoryQuery): HistoryPage;
  content(query: ContentQuery): MessageSlice;
  updates(query: UpdatesQuery): InventoryUpdates;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}
