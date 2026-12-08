import { z } from 'zod';
import { authenticated, command, read } from './api.ts';
import {
  adapterCapabilityV1Schema, branchIntentV1Schema, branchRequestV1Schema, forkCapabilitySchema,
  importPreviewV1Schema, importReceiptV1Schema, importedConversationV1Schema, importedMessageV1Schema,
  sessionBranchV1Schema, sessionCaptureMessageV1Schema, sessionCaptureV1Schema, sourceCutV1Schema,
  type AdapterCapabilityV1, type BranchRequestV1, type ForkCapability, type ImportPreviewV1,
  type ImportReceiptV1, type ImportedConversationV1, type SessionBranchV1, type SessionCaptureV1,
} from '../../../packages/contracts/session-branch.ts';

export interface SessionBranchOverview {
  enabled: { branch: boolean; import: boolean };
  capabilities: {
    inspect: 'SUPPORTED';
    quote: 'SUPPORTED';
    nativeFork: ForkCapability;
    adapters: readonly AdapterCapabilityV1[];
  };
  captures: readonly Omit<SessionCaptureV1, 'messages'>[];
  branch: SessionBranchV1 | null;
  children: readonly Omit<SessionBranchV1, 'quote'>[];
  imports: readonly Omit<ImportedConversationV1, 'messages'>[];
}

export interface CapturePage {
  captureId: string;
  sourceThreadId: string;
  sourceCut: SessionCaptureV1['sourceCut'];
  coverage: SessionCaptureV1['coverage'];
  truncated: number;
  incompleteSource: SessionCaptureV1['incompleteSource'];
  snapshotUpperSequence: number;
  messages: readonly SessionCaptureV1['messages'][number][];
  nextCursor: string | null;
}

export interface ImportedPage {
  conversationId: string;
  importId: string;
  externalId: string;
  sourceProduct: string;
  exportedAt: string;
  attachmentOmissions: number;
  importWarnings: readonly string[];
  messages: readonly ImportedConversationV1['messages'][number][];
  nextCursor: string | null;
}

const invalidResponse = (message: string) => new Error(message);
const checked = <T>(schema: z.ZodType<T>, value: unknown, message: string): T => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw invalidResponse(message);
  return parsed.data;
};

const branchCapabilitiesSchema = z.strictObject({
  inspect: z.literal('SUPPORTED'), quote: z.literal('SUPPORTED'), nativeFork: forkCapabilitySchema,
});
const sessionBranchOverviewSchema = z.strictObject({
  enabled: z.strictObject({ branch: z.boolean(), import: z.boolean() }),
  capabilities: branchCapabilitiesSchema.extend({ adapters: z.array(adapterCapabilityV1Schema) }),
  captures: z.array(sessionCaptureV1Schema.omit({ messages: true })),
  branch: sessionBranchV1Schema.nullable(),
  children: z.array(sessionBranchV1Schema.omit({ quote: true })),
  imports: z.array(importedConversationV1Schema.omit({ messages: true })),
});
const capturePageSchema = z.strictObject({
  captureId: z.string().min(1).max(200),
  sourceThreadId: z.string().min(1).max(200),
  sourceCut: sourceCutV1Schema,
  coverage: sessionCaptureV1Schema.shape.coverage,
  truncated: z.number().int().nonnegative(),
  incompleteSource: sessionCaptureV1Schema.shape.incompleteSource,
  snapshotUpperSequence: z.number().int().nonnegative(),
  messages: z.array(sessionCaptureMessageV1Schema),
  nextCursor: z.string().min(1).max(4096).nullable(),
});
const importedPageSchema = z.strictObject({
  conversationId: z.string().min(1).max(240),
  importId: z.string().min(1).max(200),
  externalId: z.string().min(1).max(200),
  sourceProduct: z.string().min(1).max(200),
  exportedAt: z.string().min(1).max(64),
  attachmentOmissions: z.number().int().nonnegative(),
  importWarnings: z.array(z.string().max(1000)),
  messages: z.array(importedMessageV1Schema),
  nextCursor: z.string().min(1).max(4096).nullable(),
});

const get = <T>(schema: z.ZodType<T>, message: string, path: string, signal?: AbortSignal) =>
  authenticated(() => fetch(path, { credentials: 'same-origin', cache: 'no-store', signal }))
    .then(read<unknown>)
    .then(value => checked(schema, value, message));

export const getSessionBranchOverview = (threadId: string, signal?: AbortSignal) =>
  get(sessionBranchOverviewSchema, 'The session branch overview response was malformed.', `/api/session-branches/${encodeURIComponent(threadId)}`, signal);

export const getCaptureMessages = (captureId: string, cursor?: string, signal?: AbortSignal) =>
  get(capturePageSchema, 'The capture message response was malformed.', `/api/session-branches/captures/${encodeURIComponent(captureId)}/messages${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, signal);

export const getImportedMessages = (conversationId: string, cursor?: string, signal?: AbortSignal) =>
  get(importedPageSchema, 'The imported message response was malformed.', `/api/session-branches/imports/${encodeURIComponent(conversationId)}/messages${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, signal);

export interface BranchCommandResult {
  intent: 'INSPECT' | 'START_NEW_WITH_QUOTE' | 'FORK_CONVERSATION';
  request: BranchRequestV1 | null;
  capture: Pick<SessionCaptureV1, 'captureId' | 'sourceCut' | 'coverage' | 'truncated' | 'incompleteSource' | 'owner'> | null;
  branch: SessionBranchV1 | null;
  thread: { id: string } | null;
  capabilities: { inspect: 'SUPPORTED'; quote: 'SUPPORTED'; nativeFork: ForkCapability };
}

const branchOutcomeSchema = z.strictObject({
  intent: branchIntentV1Schema,
  request: branchRequestV1Schema.nullable(),
  capture: z.strictObject({
    captureId: z.string().min(1).max(200),
    sourceCut: sourceCutV1Schema,
    coverage: sessionCaptureV1Schema.shape.coverage,
    truncated: z.number().int().nonnegative(),
    incompleteSource: sessionCaptureV1Schema.shape.incompleteSource,
    owner: sessionCaptureV1Schema.shape.owner,
  }).nullable(),
  branch: sessionBranchV1Schema.nullable(),
  thread: z.looseObject({ id: z.string().min(1).max(200) }).nullable(),
  capabilities: branchCapabilitiesSchema,
});
const stageOutcomeSchema = z.strictObject({
  staged: z.looseObject({ importId: z.string().min(1).max(200) }).nullable(),
  preview: importPreviewV1Schema,
  deduplicated: importReceiptV1Schema.nullable(),
});
const commitOutcomeSchema = z.strictObject({
  receipt: importReceiptV1Schema,
  conversations: z.array(z.string().min(1).max(240)).max(100),
  deduplicated: z.boolean(),
});
const cancelOutcomeSchema = z.strictObject({
  outcome: z.enum(['STAGED_REMOVED', 'ALREADY_COMMITTED']),
  importId: z.string().min(1).max(200),
  receipt: importReceiptV1Schema.nullable(),
});

const result = <T>(schema: z.ZodType<T>, message: string, receipt: Promise<{ result: unknown }>) =>
  receipt.then(item => checked(schema, item.result, message));

export const inspectPoint = (threadId: string) =>
  result(branchOutcomeSchema, 'The session branch command response was malformed.', command('session.branch', { intent: 'INSPECT' }, threadId));

export const startQuotedTask = (threadId: string, input: { quoteMessageIds: string[]; title?: string; modelId?: string; accountId?: string | null }) =>
  result(branchOutcomeSchema, 'The session branch command response was malformed.', command('session.branch', {
    intent: 'START_NEW_WITH_QUOTE',
    quoteMessageIds: input.quoteMessageIds,
    ...(input.title ? { title: input.title } : {}),
    ...(input.modelId ? { requestedModelBinding: { modelId: input.modelId, accountId: input.accountId ?? null } } : {}),
  }, threadId));

export const forkConversation = (threadId: string, requestedModelBinding?: { modelId: string; accountId: string | null }) =>
  result(branchOutcomeSchema, 'The session branch command response was malformed.', command('session.branch', { intent: 'FORK_CONVERSATION', ...(requestedModelBinding ? { requestedModelBinding } : {}) }, threadId));

export interface StageOutcome { staged: { importId: string } | null; preview: ImportPreviewV1; deduplicated: ImportReceiptV1 | null }
export interface CommitOutcome { receipt: ImportReceiptV1; conversations: string[]; deduplicated: boolean }
export interface CancelOutcome { outcome: 'STAGED_REMOVED' | 'ALREADY_COMMITTED'; importId: string; receipt: ImportReceiptV1 | null }

export const stageImport = (threadId: string, archive: string) =>
  result(stageOutcomeSchema, 'The import staging response was malformed.', command('historyImport.stage', { archive }, threadId));
export const commitImport = (threadId: string, importId: string) =>
  result(commitOutcomeSchema, 'The import commit response was malformed.', command('historyImport.commit', { importId }, threadId));
export const cancelImport = (threadId: string, importId: string) =>
  result(cancelOutcomeSchema, 'The import cancellation response was malformed.', command('historyImport.cancel', { importId }, threadId));
