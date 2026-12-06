import type { ApiErrorCode } from '../contracts/errors.ts';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { HarnessError, normalizeThreadTitle, type Message, type Thread } from '../contracts/index.ts';
import {
  SESSION_CAPTURE_LIMITS,
  adapterCapabilityV1Schema,
  branchModelBindingV1Schema,
  branchRequestV1Schema,
  historicalCursorV1Schema,
  sessionBranchV1Schema,
  sessionCaptureV1Schema,
  importedConversationV1Schema,
  type AdapterCapabilityV1,
  type BranchIntent,
  type BranchModelBindingV1,
  type BranchRequestV1,
  type HistoricalCursorV1,
  type SessionBranchV1,
  type SessionCaptureMessageV1,
  type SessionCaptureV1,
  type SourceCutV1,
} from '../contracts/session-branch.ts';
import { digest, type Store } from '../storage/store.ts';
import type { ImportedConversationV1 } from '../contracts/session-branch.ts';

/** M14 session branching. Source history stays immutable: Inspect copies a
 * bounded frozen view, START_NEW_WITH_QUOTE creates an ordinary new task with
 * fresh authorization, and FORK_CONVERSATION is refused until an adapter
 * proves a tested native fork API. None of these paths replays tool calls,
 * restores approvals or changes files. */

const error = (code: ApiErrorCode, message: string, details?: unknown) => new HarnessError(code, message, details);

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
function storedSessionCapture(store: Store, captureId: string): SessionCaptureV1 | null {
  const row = historyValue(store, 'sessionCapture', captureId);
  return row === null ? null : checkedSessionCapture(row.value, captureId, row.threadId);
}
function storedSessionCaptures(store: Store, threadId: string): SessionCaptureV1[] {
  return historyRows(store, 'sessionCapture', threadId).map(({id, threadId: storedThreadId, value}) => checkedSessionCapture(value, id, storedThreadId));
}
function checkedSessionBranch(value: unknown, branchId: string, threadId: string | null): SessionBranchV1 {
  const branch = checkedHistoryState(sessionBranchV1Schema, value);
  if (branch.branchId !== branchId || branch.childThreadId !== threadId || branch.parentThreadId === branch.childThreadId
    || branch.quote.messageIds.length !== branch.quote.excerpts.length
    || !branch.quote.excerpts.every((excerpt, index) => excerpt.id === branch.quote.messageIds[index])) invalidHistoryState();
  return branch;
}
function storedSessionBranches(store: Store, threadId?: string): SessionBranchV1[] {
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
function storedChildSessionBranches(store: Store, parentThreadId: string): SessionBranchV1[] {
  return (store.db.prepare("SELECT id, thread_id AS threadId, body FROM entities WHERE kind='sessionBranch' ORDER BY rowid").all() as {id: string; threadId: string | null; body: string}[]).flatMap(row => {
    let value: unknown;
    try { value = JSON.parse(row.body); } catch { return []; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    if ((value as {parentThreadId?: unknown}).parentThreadId !== parentThreadId) return [];
    return [checkedSessionBranch(value, row.id, row.threadId)];
  });
}
function storedImportedConversation(store: Store, conversationId: string): ImportedConversationV1 | null {
  const row = historyValue(store, 'importedConversation', conversationId);
  return row === null ? null : checkedImportedConversationRow(row.value, conversationId, row.threadId);
}
function storedImportedConversations(store: Store, threadId: string): ImportedConversationV1[] {
  return historyRows(store, 'importedConversation', threadId).map(row => checkedImportedConversationRow(row.value, row.id, row.threadId));
}

/* ------------------------------------------------------------------ */
/* Adapter capability matrix (M14-S01), tested against the actual       */
/* runtimes: hermes sessions are owner-bound (sessionOwner refuses a    */
/* foreign threadId and forking by copying session files is prohibited  */
/* by the spec), pi exposes only agent.start/agent.followUp, and the    */
/* official-* adapters are scripted model transports with no fork call. */
/* No adapter exposes a tested fork API, and RuntimeAdapter .history    */
/* returns delivery receipt IDs, never a transcript.                    */
/* ------------------------------------------------------------------ */

export const M14_ADAPTER_CAPABILITIES: readonly AdapterCapabilityV1[] = [
  { adapterId: 'hermes', receiptHistory: true, fixedCutInspect: 'UNSUPPORTED', nativeFork: 'UNSUPPORTED' },
  { adapterId: 'pi', receiptHistory: true, fixedCutInspect: 'UNSUPPORTED', nativeFork: 'UNSUPPORTED' },
  { adapterId: 'official-claude', receiptHistory: true, fixedCutInspect: 'UNSUPPORTED', nativeFork: 'UNSUPPORTED' },
  { adapterId: 'official-gemini', receiptHistory: true, fixedCutInspect: 'UNSUPPORTED', nativeFork: 'UNSUPPORTED' },
  { adapterId: 'official-cursor', receiptHistory: true, fixedCutInspect: 'UNSUPPORTED', nativeFork: 'UNSUPPORTED' },
].map(entry => adapterCapabilityV1Schema.parse(entry));

export function adapterForkCapability(): 'SUPPORTED' | 'UNSUPPORTED' | 'UNPROVEN' {
  return M14_ADAPTER_CAPABILITIES.some(item => item.nativeFork === 'SUPPORTED') ? 'SUPPORTED'
    : M14_ADAPTER_CAPABILITIES.every(item => item.nativeFork === 'UNSUPPORTED') ? 'UNSUPPORTED' : 'UNPROVEN';
}

/* ------------------------------------------------------------------ */
/* Inspect point â€” owner-bound immutable capture (M14-S02, M14-C03).    */
/* ------------------------------------------------------------------ */

const captureRevision = (message: Message) => digest(message);

function sourceCut(store: Store, selected: readonly Message[]): SourceCutV1 {
  return {
    sequence: store.sequence,
    messageCount: selected.length,
    revisionDigest: digest(selected.map(message => `${message.id}:${captureRevision(message)}`)),
  };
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
function storedThread(store: Store, threadId: string): Thread | null {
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
function storedMessage(store: Store, id: string): Message | null {
  const row = stateRow(store, 'message', id);
  return row ? checkedMessage(row.value, id, row.threadId) : null;
}
function storedMessages(store: Store, threadId: string): Message[] {
  return stateRows(store, 'message', threadId).map(row => checkedMessage(row.value, row.id, row.threadId));
}
/** Inside a host transaction: copies a bounded frozen view of the source
 * thread's projected messages. New events can never move this cut. */
function captureThreadHistory(store: Store, thread: Thread): SessionCaptureV1 {
  const all = storedMessages(store, thread.id);
  const selected: Message[] = [];
  let bytes = 0;
  for (let index = all.length - 1; index >= 0 && selected.length < SESSION_CAPTURE_LIMITS.maxMessages; index--) {
    const message = all[index]!;
    const size = Buffer.byteLength(message.content ?? '', 'utf8');
    if (bytes + size > SESSION_CAPTURE_LIMITS.maxContentBytes) break;
    bytes += size;
    selected.unshift(message);
  }
  const cut = sourceCut(store, selected);
  const truncated = all.length - selected.length;
  const incompleteSource: SessionCaptureV1['incompleteSource'] = ['NATIVE_TRANSCRIPT_UNAVAILABLE', 'ATTACHMENTS_NOT_CAPTURED'];
  if (truncated > 0) incompleteSource.unshift('TRUNCATED_HISTORY');
  return sessionCaptureV1Schema.parse({
    version: 1,
    captureId: randomUUID(),
    sourceThreadId: thread.id,
    owner: {
      threadId: thread.id,
      projectId: thread.projectId ?? null,
      accountId: thread.accountId ?? null,
      kind: thread.sideParentId || thread.kind === 'side' ? 'side' : 'main',
      sideParentId: thread.sideParentId ?? null,
    },
    sourceCut: cut,
    coverage: truncated > 0 ? 'TRUNCATED' : 'COMPLETE',
    truncated,
    incompleteSource,
    messages: selected.map<SessionCaptureMessageV1>(message => ({
      id: message.id, role: message.role, createdAt: message.createdAt, runId: message.runId ?? null,
      revision: captureRevision(message), content: message.content ?? '',
    })),
    createdAt: new Date().toISOString(),
  });
}

/* ------------------------------------------------------------------ */
/* session.branch command body (inside Store.command).                  */
/* ------------------------------------------------------------------ */

export interface BranchCommandDeps { accountExists?: (accountId: string) => boolean }

export interface BranchOutcome {
  intent: BranchIntent;
  request: BranchRequestV1 | null;
  capture: Pick<SessionCaptureV1, 'captureId' | 'sourceCut' | 'coverage' | 'truncated' | 'incompleteSource' | 'owner'> | null;
  branch: SessionBranchV1 | null;
  thread: Thread | null;
  capabilities: { inspect: 'SUPPORTED'; quote: 'SUPPORTED'; nativeFork: 'SUPPORTED' | 'UNSUPPORTED' | 'UNPROVEN' };
}

const bounded = (value: unknown, max: number): string => {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value, 'utf8') > max)
    throw error('INVALID_INPUT', 'A bounded nonempty string is required');
  return value;
};

function parseIntent(value: unknown): BranchIntent {
  if (value !== 'INSPECT' && value !== 'START_NEW_WITH_QUOTE' && value !== 'FORK_CONVERSATION')
    throw error('INVALID_INPUT', 'Unknown session.branch intent');
  return value;
}

function parseBinding(value: unknown): BranchModelBindingV1 | null {
  if (value === undefined || value === null) return null;
  return branchModelBindingV1Schema.parse(value);
}

/** Runs inside Store.command on the source thread. */
export function applySessionBranch(store: Store, source: Thread, payload: Record<string, unknown>, deps: BranchCommandDeps = {}): BranchOutcome {
  const intent = parseIntent(payload.intent);
  const capabilities: BranchOutcome['capabilities'] = { inspect: 'SUPPORTED', quote: 'SUPPORTED', nativeFork: adapterForkCapability() };
  if (source.kind === 'delegate') throw error('CAPABILITY_DENIED', 'Delegated transcripts cannot be branched.');

  if (intent === 'INSPECT') {
    const capture = captureThreadHistory(store, source);
    const request = branchRequestV1Schema.parse({
      version: 1,
      sourceThreadId: source.id,
      sourceCut: capture.sourceCut,
      nativeCheckpointRef: null,
      requestedModelBinding: null,
      intent,
    });
    store.put('sessionCapture', capture.captureId, source.id, capture);
    const { captureId, sourceCut: cut, coverage, truncated, incompleteSource, owner } = capture;
    return { intent, request, capture: { captureId, sourceCut: cut, coverage, truncated, incompleteSource, owner }, branch: null, thread: null, capabilities };
  }

  if (intent === 'FORK_CONVERSATION') {
    // A native fork needs a tested adapter fork API plus platform proof;
    // testing found none (see M14_ADAPTER_CAPABILITIES). An account
    // mismatch or revoked source would also refuse a live fork â€” surface
    // that reason when it applies.
    const requested = parseBinding(payload.requestedModelBinding);
    const nativeCheckpointRef = payload.nativeCheckpointRef === undefined ? null
      : payload.nativeCheckpointRef === null ? null : bounded(payload.nativeCheckpointRef, 512);
    branchRequestV1Schema.parse({
      version: 1,
      sourceThreadId: source.id,
      sourceCut: sourceCut(store, storedMessages(store, source.id)),
      nativeCheckpointRef,
      requestedModelBinding: requested,
      intent,
    });
    if (requested?.accountId && source.accountId && requested.accountId !== source.accountId)
      throw error('FORK_UNSUPPORTED', 'Native fork refused: the requested account does not match the source binding.');
    throw error('FORK_UNSUPPORTED', 'Native conversation fork is not supported: no tested Gen-V1 adapter fork API exists. Use Inspect point or Start new task with quoted context instead.');
  }

  // START_NEW_WITH_QUOTE â€” a distinct, explicitly labeled new task. Source
  // history stays immutable; new live work uses new identity and fresh grants.
  const messageIds = payload.quoteMessageIds;
  if (!Array.isArray(messageIds) || !messageIds.length || messageIds.length > 8 || messageIds.some(id => typeof id !== 'string' || !id))
    throw error('INVALID_INPUT', 'Select between 1 and 8 source messages to quote.');
  const binding = parseBinding(payload.requestedModelBinding);
  if (binding?.accountId && deps.accountExists && !deps.accountExists(binding.accountId))
    throw error('INVALID_INPUT', 'The requested account is unavailable.');
  const nativeCheckpointRef = payload.nativeCheckpointRef === undefined ? null
    : payload.nativeCheckpointRef === null ? null : bounded(payload.nativeCheckpointRef, 512);
  const excerpts = messageIds.map(id => {
    const message = storedMessage(store, String(id));
    if (!message || message.threadId !== source.id)
      throw error('INVALID_INPUT', `Message "${String(id).slice(0, 80)}" is not part of the source conversation.`);
    return { id: message.id, role: message.role, excerpt: (message.content ?? '').slice(0, 2000) };
  });
  const sourceMessages = storedMessages(store, source.id);
  const title = payload.title === undefined ? 'New task (quoted context)' : normalizeThreadTitle(bounded(payload.title, 140));
  const now = new Date().toISOString();
  const child: Thread = {
    id: randomUUID(), kind: 'main', title, createdAt: now, updatedAt: now,
    status: 'ready', epoch: 0, runId: null, modelId: binding?.modelId ?? null,
    accountId: binding?.accountId ?? null, sessionPath: null,
    projectName: source.projectId ? (source.projectName ?? null) : null,
    ...(source.projectId ? { projectId: source.projectId } : {}),
  };
  const cut = sourceCut(store, sourceMessages);
  const branch = sessionBranchV1Schema.parse({
    version: 1,
    branchId: randomUUID(),
    intent,
    parentThreadId: source.id,
    childThreadId: child.id,
    sourceCut: cut,
    quote: { messageIds: messageIds.map(String), excerpts },
    requestedModelBinding: binding,
    nativeCheckpointRef,
    forkCapability: adapterForkCapability(),
    createdAt: now,
  });
  store.put('thread', child.id, child.id, child);
  store.put('sessionBranch', branch.branchId, child.id, branch);
  return { intent, request: null, capture: null, branch, thread: child, capabilities };
}

/* ------------------------------------------------------------------ */
/* Owner-fenced readers for captures, lineage and archives.            */
/* ------------------------------------------------------------------ */

interface PageInput { cursor?: string | null; limit?: number }

const denied = () => error('CAPABILITY_DENIED', 'The historical record is unavailable for this owner.');
const invalidCursor = () => error('INVALID_CURSOR', 'The cursor is invalid for this historical record.');

export class SessionBranchReadModels {
  private readonly secret = randomBytes(32);
  constructor(private readonly store: Store) {}

  private encode(cursor: HistoricalCursorV1): string {
    const parsed = historicalCursorV1Schema.parse(cursor);
    const payload = Buffer.from(JSON.stringify(parsed), 'utf8').toString('base64url');
    return payload + '.' + createHmac('sha256', this.secret).update(payload).digest('base64url');
  }

  private decode(token: string, expected: Omit<HistoricalCursorV1, 'position'>): number {
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !/^[\w-]{43}$/.test(parts[1] ?? '')) throw invalidCursor();
    const supplied = Buffer.from(parts[1]!, 'base64url');
    const expectedSignature = createHmac('sha256', this.secret).update(parts[0]!).digest();
    if (supplied.toString('base64url') !== parts[1] || supplied.length !== expectedSignature.length || !timingSafeEqual(supplied, expectedSignature)) throw invalidCursor();
    let parsed: unknown;
    try { parsed = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8')); } catch { throw invalidCursor(); }
    const cursor = historicalCursorV1Schema.safeParse(parsed);
    if (!cursor.success) throw invalidCursor();
    const {position, ...identity} = cursor.data;
    if (digest(identity) !== digest(expected)) throw invalidCursor();
    return position;
  }

  private cursorIdentity(capture: SessionCaptureV1): Omit<HistoricalCursorV1, 'position'> {
    return {
      schemaVersion: 1,
      owner: capture.owner,
      sourceSession: capture.sourceThreadId,
      snapshotUpperSequence: capture.sourceCut.sequence,
      filters: { recordKind: 'capture', recordId: capture.captureId },
    };
  }

  private importCursorIdentity(record: ImportedConversationV1): Omit<HistoricalCursorV1, 'position'> {
    return {
      schemaVersion: 1,
      owner: { threadId: record.owner.threadId, projectId: record.owner.projectId, accountId: null },
      sourceSession: record.externalId,
      snapshotUpperSequence: record.commitSequence,
      filters: { recordKind: 'import', recordId: record.conversationId },
    };
  }

  private sourceThread(capture: SessionCaptureV1): Thread {
    const thread = storedThread(this.store, capture.sourceThreadId);
    // Re-fence the captured owner: deletion, account revocation or a project
    // reassignment leaves the pointer unresolved â€” never substitute evidence.
    if (!thread || thread.kind === 'delegate') throw denied();
    if ((thread.projectId ?? null) !== capture.owner.projectId || (thread.accountId ?? null) !== capture.owner.accountId) throw denied();
    if ((thread.sideParentId ?? null) !== capture.owner.sideParentId) throw denied();
    if (capture.owner.accountId && !this.store.get('account', capture.owner.accountId)) throw denied();
    return thread;
  }

  private capture(captureId: string): SessionCaptureV1 {
    const capture = storedSessionCapture(this.store, captureId);
    if (!capture || capture.version !== 1) throw denied();
    this.sourceThread(capture);
    return capture;
  }

  overview(threadId: string) {
    const thread = storedThread(this.store, threadId);
    if (!thread || thread.kind === 'delegate') throw denied();
    const captures = storedSessionCaptures(this.store, threadId)
      .filter(capture => capture.sourceThreadId === threadId)
      .map(({ messages: _messages, ...summary }) => summary);
    const branch = storedSessionBranches(this.store, threadId).find(item => item.childThreadId === threadId) ?? null;
    const children = storedChildSessionBranches(this.store, threadId)
      .map(({ quote: _quote, ...summary }) => summary);
    const imports = storedImportedConversations(this.store, threadId).filter(record => record.owner.projectId === (thread.projectId ?? null))
      .map(({ messages: _messages, ...summary }) => summary);
    return {
      capabilities: { inspect: 'SUPPORTED', quote: 'SUPPORTED', nativeFork: adapterForkCapability(), adapters: M14_ADAPTER_CAPABILITIES },
      captures, branch, children, imports,
    };
  }

  captureMessages(captureId: string, input: PageInput = {}) {
    const capture = this.capture(captureId);
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
    const identity = this.cursorIdentity(capture);
    const before = input.cursor ? this.decode(input.cursor, identity) : capture.messages.length;
    if (before < 0 || before > capture.messages.length) throw invalidCursor();
    const start = Math.max(0, before - limit);
    const page = capture.messages.slice(start, before);
    return {
      captureId,
      sourceThreadId: capture.sourceThreadId,
      sourceCut: capture.sourceCut,
      coverage: capture.coverage,
      truncated: capture.truncated,
      incompleteSource: capture.incompleteSource,
      snapshotUpperSequence: capture.sourceCut.sequence,
      messages: page,
      nextCursor: start > 0 ? this.encode({ ...identity, position: start }) : null,
    };
  }

  private importOwner(record: ImportedConversationV1): void {
    const thread = storedThread(this.store, record.owner.threadId);
    if (!thread || (thread.projectId ?? null) !== record.owner.projectId) throw denied();
  }

  importedMessages(conversationId: string, input: PageInput = {}) {
    const record = storedImportedConversation(this.store, conversationId);
    if (!record || record.version !== 1) throw denied();
    this.importOwner(record);
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
    const identity = this.importCursorIdentity(record);
    const before = input.cursor ? this.decode(input.cursor, identity) : record.messages.length;
    if (before < 0 || before > record.messages.length) throw invalidCursor();
    const start = Math.max(0, before - limit);
    return {
      conversationId,
      importId: record.importId,
      externalId: record.externalId,
      sourceProduct: record.sourceProduct,
      exportedAt: record.exportedAt,
      attachmentOmissions: record.attachmentOmissions,
      importWarnings: record.importWarnings ?? [],
      messages: record.messages.slice(start, before),
      nextCursor: start > 0 ? this.encode({ ...identity, position: start }) : null,
    };
  }
}
