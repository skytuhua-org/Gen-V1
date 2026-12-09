import { z } from 'zod';
import { HarnessError, type Message, type Thread } from '../contracts/index.ts';
import {
  SESSION_CAPTURE_LIMITS,
  importedConversationV1Schema,
  sessionBranchV1Schema,
  sessionCaptureV1Schema,
  type ImportedConversationV1,
  type SessionBranchV1,
  type SessionCaptureV1,
} from '../contracts/session-branch.ts';
import { digest, type Store } from '../storage/store.ts';

const error = (code: string, message: string, details?: unknown) => new HarnessError(code, message, details);

function invalidHistoryState(): never { throw error('HISTORY_STORE_INVALID', 'Durable session history state is invalid.'); }
function checkedHistoryState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidHistoryState();
  return parsed.data;
}
function parseHistoryJson(body: string): unknown {
  try { return JSON.parse(body); }
  catch { invalidHistoryState(); }
}
function historyValue(store: Store, kind: string, id: string): {threadId: string | null; value: unknown} | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as {threadId: string | null; body: string} | undefined;
  return row === undefined ? null : {threadId: row.threadId, value: parseHistoryJson(row.body)};
}
function historyRows(store: Store, kind: string, threadId?: string): {id: string; threadId: string | null; value: unknown}[] {
  const rows = threadId === undefined
    ? store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind)
    : store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all(kind, threadId);
  return (rows as {id: string; threadId: string | null; body: string}[]).map(row => ({id: row.id, threadId: row.threadId, value: parseHistoryJson(row.body)}));
}
function checkedSessionCapture(value: unknown, captureId: string, threadId: string | null): SessionCaptureV1 {
  const capture = checkedHistoryState(sessionCaptureV1Schema, value);
  const revision = digest(capture.messages.map(message => `${message.id}:${message.revision}`));
  if (capture.captureId !== captureId || capture.owner.threadId !== threadId || capture.sourceThreadId !== capture.owner.threadId
    || capture.sourceCut.messageCount !== capture.messages.length || capture.sourceCut.revisionDigest !== revision
    || capture.messages.length > SESSION_CAPTURE_LIMITS.maxMessages
    || capture.messages.reduce((bytes, message) => bytes + Buffer.byteLength(message.content, 'utf8'), 0) > SESSION_CAPTURE_LIMITS.maxContentBytes
    || (capture.truncated > 0) !== (capture.coverage === 'TRUNCATED')) invalidHistoryState();
  return capture;
}
export function storedSessionCapture(store: Store, captureId: string): SessionCaptureV1 | null {
  const row = historyValue(store, 'sessionCapture', captureId);
  return row === null ? null : checkedSessionCapture(row.value, captureId, row.threadId);
}
export function storedSessionCaptures(store: Store, threadId: string): SessionCaptureV1[] {
  return historyRows(store, 'sessionCapture', threadId).map(({id, threadId: storedThreadId, value}) => checkedSessionCapture(value, id, storedThreadId));
}
function checkedSessionBranch(value: unknown, branchId: string, threadId: string | null): SessionBranchV1 {
  const branch = checkedHistoryState(sessionBranchV1Schema, value);
  if (branch.branchId !== branchId || branch.childThreadId !== threadId || branch.parentThreadId === branch.childThreadId
    || branch.quote.messageIds.length !== branch.quote.excerpts.length
    || !branch.quote.excerpts.every((excerpt, index) => excerpt.id === branch.quote.messageIds[index])) invalidHistoryState();
  return branch;
}
export function storedSessionBranches(store: Store, threadId?: string): SessionBranchV1[] {
  return historyRows(store, 'sessionBranch', threadId).map(({id, threadId: storedThreadId, value}) => checkedSessionBranch(value, id, storedThreadId));
}
const legacyImportedConversationSchema = importedConversationV1Schema.extend({ commitSequence: z.number().int().nonnegative().optional() });
function checkedImportedConversationRow(value: unknown, conversationId: string, threadId: string | null): ImportedConversationV1 {
  const legacy = checkedHistoryState(legacyImportedConversationSchema, value);
  const record = { ...legacy, commitSequence: legacy.commitSequence ?? 0 };
  if (record.conversationId !== conversationId || record.owner.threadId !== threadId) invalidHistoryState();
  return record;
}
/** Parent lineage is positive evidence only for rows visibly owned by that
 * parent. Unrelated malformed branches cannot block an intact overview, while
 * rows claiming the requested parent remain strictly validated. */
export function storedChildSessionBranches(store: Store, parentThreadId: string): SessionBranchV1[] {
  return (store.db.prepare("SELECT id, thread_id AS threadId, body FROM entities WHERE kind='sessionBranch' ORDER BY rowid").all() as {id: string; threadId: string | null; body: string}[]).flatMap(row => {
    let value: unknown;
    try { value = JSON.parse(row.body); } catch { return []; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    if ((value as {parentThreadId?: unknown}).parentThreadId !== parentThreadId) return [];
    return [checkedSessionBranch(value, row.id, row.threadId)];
  });
}
export function storedImportedConversation(store: Store, conversationId: string): ImportedConversationV1 | null {
  const row = historyValue(store, 'importedConversation', conversationId);
  return row === null ? null : checkedImportedConversationRow(row.value, conversationId, row.threadId);
}
export function storedImportedConversations(store: Store, threadId: string): ImportedConversationV1[] {
  return historyRows(store, 'importedConversation', threadId).map(row => checkedImportedConversationRow(row.value, row.id, row.threadId));
}

/* Durable rows are authority for immutable history and owner fencing. Validate
 * the fields these reads interpret plus exact row key/custody before use. */
const invalidState = (): never => { throw error('SESSION_BRANCH_STORE_INVALID', 'Durable session branch state is invalid.'); };
function checkedState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidState();
  return parsed.data as T;
}
function parseState(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidState(); }
}
function stateRow(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  return row === undefined ? null : { threadId: row.threadId, value: parseState(row.body) };
}
function stateRows(store: Store, kind: string, threadId?: string): { id: string; threadId: string | null; value: unknown }[] {
  const rows = threadId === undefined
    ? store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind)
    : store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all(kind, threadId);
  return (rows as { id: string; threadId: string | null; body: string }[]).map(row => ({ id: row.id, threadId: row.threadId, value: parseState(row.body) }));
}
const durableThreadSchema = z.looseObject({
  id: z.string().min(1), kind: z.enum(['main', 'side', 'delegate']).optional(),
  projectId: z.string().nullable().optional(), accountId: z.string().nullable().optional(), sideParentId: z.string().nullable().optional(),
});
const durableMessageSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), role: z.enum(['user', 'assistant', 'activity']),
  content: z.string(), createdAt: z.string(), runId: z.string().nullable(),
});
export function storedThread(store: Store, threadId: string): Thread | null {
  const row = stateRow(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedState(durableThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || row.threadId !== threadId) invalidState();
  return thread;
}
function checkedMessage(value: unknown, rowId: string, rowThreadId: string | null): Message {
  const message = checkedState(durableMessageSchema, value) as Message;
  if (message.id !== rowId || message.threadId !== rowThreadId) invalidState();
  return message;
}
export function storedMessage(store: Store, id: string): Message | null {
  const row = stateRow(store, 'message', id);
  return row ? checkedMessage(row.value, id, row.threadId) : null;
}
export function storedMessages(store: Store, threadId: string): Message[] {
  return stateRows(store, 'message', threadId).map(row => checkedMessage(row.value, row.id, row.threadId));
}
