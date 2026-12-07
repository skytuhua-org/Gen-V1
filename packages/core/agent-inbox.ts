import {z} from 'zod';
import {Store} from '../storage/store.ts';
import {HarnessError, type Thread} from '../contracts/index.ts';
import {
  AGENT_WORK_LIMITS,
  AgentInputV1Schema,
  AgentMessageV1Schema,
  type AgentInputKind,
  type AgentInputV1,
  type AgentMessageV1,
  type AgentWorkOwner,
} from '../contracts/agent-work.ts';

export interface AgentInputSpec {
  inputId: string;
  taskId: string;
  targetOwner: AgentWorkOwner;
  kind: AgentInputKind;
  text: string;
  dedupeKey: string;
  sourceRefs?: {id: string; revision: number}[];
}

export interface AgentMessageSpec {
  messageId: string;
  taskId: string;
  recipientOwner: AgentWorkOwner;
  topic: string;
  text?: string;
  artifactRef?: {id: string; revision: number};
  replyTo?: string;
  expiresAt?: string;
}

const utf8 = (value: string) => new TextEncoder().encode(value).byteLength;
const INPUT_KIND = 'agentInputV1';
const TEXT_KIND = 'agentInputText';
const MESSAGE_KIND = 'agentMessageV1';
const inputTextSchema = z.strictObject({id: z.string().min(1), text: z.string().refine(value => utf8(value) <= AGENT_WORK_LIMITS.inputTextBytes)});
function invalidInboxState(): never { throw new HarnessError('AGENT_INBOX_STORE_INVALID', 'Durable agent inbox state is invalid.'); }
function checkedInboxState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidInboxState();
  return parsed.data;
}
function parseInboxJson(body: string): unknown {
  try { return JSON.parse(body); }
  catch { invalidInboxState(); }
}
function inboxRows(store: Store, kind: string): {id: string; threadId: string | null; value: unknown}[] {
  return (store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind) as {id: string; threadId: string | null; body: string}[])
    .map(row => ({id: row.id, threadId: row.threadId, value: parseInboxJson(row.body)}));
}
function inboxValue(store: Store, kind: string, id: string): {threadId: string | null; value: unknown} | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as {threadId: string | null; body: string} | undefined;
  return row === undefined ? null : {threadId: row.threadId, value: parseInboxJson(row.body)};
}
function checkedInput(value: unknown, inputId: string, threadId: string | null): AgentInputV1 {
  const input = checkedInboxState(AgentInputV1Schema, value);
  if (input.inputId !== inputId || input.textRef.id !== inputId || input.taskId !== threadId) invalidInboxState();
  return input;
}
function checkedMessage(value: unknown, messageId: string, threadId: string | null): AgentMessageV1 {
  const message = checkedInboxState(AgentMessageV1Schema, value);
  if (message.messageId !== messageId || message.taskId !== threadId) invalidInboxState();
  return message;
}
function checkedInputTextPresent(store: Store, input: AgentInputV1): void {
  if (input.delivery !== 'REJECTED' && storedInputText(store, input.inputId, input.taskId) === null) invalidInboxState();
}
function storedInputRecord(store: Store, inputId: string): AgentInputV1 | null {
  const row = inboxValue(store, INPUT_KIND, inputId);
  if (row === null) return null;
  return checkedInput(row.value, inputId, row.threadId);
}
function storedInput(store: Store, inputId: string): AgentInputV1 | null {
  const input = storedInputRecord(store, inputId);
  if (input) checkedInputTextPresent(store, input);
  return input;
}
function storedInputs(store: Store): AgentInputV1[] {
  return inboxRows(store, INPUT_KIND).map(({id, threadId, value}) => {
    const input = checkedInput(value, id, threadId);
    checkedInputTextPresent(store, input);
    return input;
  });
}
function storedInputText(store: Store, inputId: string, taskId?: string): {id: string; text: string} | null {
  const row = inboxValue(store, TEXT_KIND, inputId);
  if (row === null) return null;
  const text = checkedInboxState(inputTextSchema, row.value);
  if (text.id !== inputId || (taskId !== undefined && row.threadId !== taskId)) invalidInboxState();
  return text;
}
const inboxThreadSchema = z.looseObject({id: z.string().min(1), kind: z.enum(['main', 'side', 'delegate']).optional(), parentThreadId: z.string().optional()});
function storedInboxThread(store: Store, threadId: string): Thread | null {
  const row = inboxValue(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedInboxState(inboxThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || (row.threadId !== null && row.threadId !== threadId)) invalidInboxState();
  return thread;
}
function storedMessage(store: Store, messageId: string): AgentMessageV1 | null {
  const row = inboxValue(store, MESSAGE_KIND, messageId);
  return row === null ? null : checkedMessage(row.value, messageId, row.threadId);
}
function storedMessages(store: Store, taskId: string, now: string): AgentMessageV1[] {
  return (store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(MESSAGE_KIND) as {id: string; threadId: string | null; body: string}[]).flatMap(row => {
    let value: unknown;
    try { value = JSON.parse(row.body); }
    catch {
      if (row.threadId === taskId) invalidInboxState();
      return [];
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      if (row.threadId === taskId) invalidInboxState();
      return [];
    }
    const candidate = value as {taskId?: unknown; expiresAt?: unknown; receipt?: unknown};
    // SQL custody is the first narrowing boundary, but a valid body claiming
    // this mailbox under foreign/missing custody is contradictory evidence and
    // must still enter strict validation rather than disappearing.
    if (row.threadId !== taskId && candidate.taskId !== taskId) return [];
    if (candidate.taskId === taskId && candidate.expiresAt !== null && typeof candidate.expiresAt === 'string' && candidate.expiresAt <= now) return [];
    const receipt = candidate.receipt;
    if (candidate.taskId === taskId && receipt && typeof receipt === 'object' && !Array.isArray(receipt)) {
      const status = (receipt as {status?: unknown}).status;
      if (status === 'EXPIRED' || status === 'REJECTED') return [];
    }
    return [checkedMessage(value, row.id, row.threadId)];
  });
}
function recoveryInputs(store: Store): AgentInputV1[] {
  return (store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(INPUT_KIND) as {id: string; threadId: string | null; body: string}[]).flatMap(row => {
    let value: unknown;
    try { value = JSON.parse(row.body); }
    catch { return []; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    const delivery = (value as {delivery?: unknown}).delivery;
    if (delivery !== 'ACCEPTED' && delivery !== 'ENTERED_RUNTIME') return [];
    return [checkedInput(value, row.id, row.threadId)];
  });
}

/** Ordered, durable agent input. Acceptance is a queue position, never a
 * delivery claim: only adapter acknowledgements move an input to
 * ENTERED_RUNTIME and HANDLED, and ambiguity resolves from the native
 * receipt rather than a blind replay. */
export class AgentInbox {
  constructor(private readonly hooks: {store: Store}) {}

  liveSteerRequired(spec: Pick<AgentInputSpec, 'kind'>, adapter: {liveSteer: boolean}): boolean {
    return spec.kind === 'STEER' && !adapter.liveSteer;
  }

  admit(spec: AgentInputSpec, adapter: {liveSteer: boolean}): AgentInputV1 {
    const store = this.hooks.store;
    const existing = storedInputs(store);
    // One input identity survives retries: an identical resubmission replays.
    for (const record of existing) {
      if (record.dedupeKey !== spec.dedupeKey || record.taskId !== spec.taskId) continue;
      const storedText = storedInputText(store, record.inputId, record.taskId)?.text;
      if (record.inputId === spec.inputId && storedText === spec.text && record.kind === spec.kind
        && record.targetOwner.threadId === spec.targetOwner.threadId) return record;
      if (storedText === spec.text && record.kind === spec.kind && record.targetOwner.threadId === spec.targetOwner.threadId) return record;
      return this.reject(spec, `Dedupe key ${spec.dedupeKey} already bound to different content`);
    }
    if (existing.some(record => record.inputId === spec.inputId)) return this.reject(spec, `Input ${spec.inputId} already exists`);
    if (utf8(spec.text) > AGENT_WORK_LIMITS.inputTextBytes) return this.reject(spec, `Input text must fit within ${AGENT_WORK_LIMITS.inputTextBytes} bytes`);
    if (this.queue(spec.targetOwner.threadId).length >= AGENT_WORK_LIMITS.queuedInputsPerTarget)
      return this.reject(spec, `Input queue for ${spec.targetOwner.threadId} is full (${AGENT_WORK_LIMITS.queuedInputsPerTarget})`);
    this.liveSteerRequired(spec, adapter); // steer with no live steer queues after current; never relabels.
    const now = new Date().toISOString();
    const record: AgentInputV1 = AgentInputV1Schema.parse({
      version: 1,
      inputId: spec.inputId,
      taskId: spec.taskId,
      targetOwner: spec.targetOwner,
      kind: spec.kind,
      textRef: {id: spec.inputId, revision: 1},
      sourceRefs: spec.sourceRefs ?? [],
      createdSeq: store.sequence,
      order: existing.filter(item => item.targetOwner.threadId === spec.targetOwner.threadId).length,
      delivery: 'ACCEPTED',
      dedupeKey: spec.dedupeKey,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    });
    store.internal('agentInput.admit', spec.taskId, () => {
      store.put(INPUT_KIND, record.inputId, spec.taskId, record);
      store.put(TEXT_KIND, record.inputId, spec.taskId, {id: record.inputId, text: spec.text});
    });
    return record;
  }

  private reject(spec: AgentInputSpec, error: string): AgentInputV1 {
    const now = new Date().toISOString();
    const record: AgentInputV1 = AgentInputV1Schema.parse({
      version: 1,
      inputId: spec.inputId,
      taskId: spec.taskId,
      targetOwner: spec.targetOwner,
      kind: spec.kind,
      textRef: {id: spec.inputId, revision: 1},
      sourceRefs: [],
      createdSeq: this.hooks.store.sequence,
      order: 0,
      delivery: 'REJECTED',
      dedupeKey: spec.dedupeKey,
      revision: 1,
      createdAt: now,
      updatedAt: now,
      error: error.slice(0, 1024),
    });
    // A rejection describes this resubmission only. It must never replace an
    // input identity that already holds a queued or delivered record, or the
    // rejected retry would silently delete the caller's pending input.
    if (!storedInput(this.hooks.store, record.inputId)) this.hooks.store.internal('agentInput.reject', spec.taskId, () => this.hooks.store.put(INPUT_KIND, record.inputId, spec.taskId, record));
    return record;
  }

  private transition(inputId: string, from: AgentInputV1['delivery'][], to: AgentInputV1['delivery'], type: string, error?: string, validateText = true): AgentInputV1 {
    const record = validateText ? storedInput(this.hooks.store, inputId) : storedInputRecord(this.hooks.store, inputId);
    if (!record) throw new HarnessError('INVALID_AGENT_INPUT', `Unknown input ${inputId}`);
    if (record.delivery === to) return record;
    if (!from.includes(record.delivery)) throw new HarnessError('INVALID_AGENT_INPUT', `Input ${inputId} is ${record.delivery}, not ${from.join('|')}`);
    const next: AgentInputV1 = {...record, delivery: to, revision: record.revision + 1, updatedAt: new Date().toISOString(), ...(error ? {error} : {})};
    this.hooks.store.internal(type, record.taskId, () => this.hooks.store.put(INPUT_KIND, inputId, record.taskId, next));
    return next;
  }

  /** Adapter acknowledged entry into the runtime. */
  markEntered(inputId: string): AgentInputV1 { return this.transition(inputId, ['ACCEPTED'], 'ENTERED_RUNTIME', 'agentInput.entered'); }
  /** Adapter acknowledged handling. A native processing receipt for a
   * still-ACCEPTED input proves both entry and handling in one observation. */
  markHandled(inputId: string): AgentInputV1 { return this.transition(inputId, ['ACCEPTED', 'ENTERED_RUNTIME'], 'HANDLED', 'agentInput.handled'); }
  /** Dispatch outcome is ambiguous: hold UNKNOWN until the native receipt. */
  markUnknown(inputId: string): AgentInputV1 { return this.transition(inputId, ['ACCEPTED', 'ENTERED_RUNTIME'], 'UNKNOWN', 'agentInput.unknown'); }

  reconcileUnknown(inputId: string, nativeReceipt: 'entered' | 'notDelivered'): AgentInputV1 {
    const record = storedInput(this.hooks.store, inputId);
    if (!record) throw new HarnessError('INVALID_AGENT_INPUT', `Unknown input ${inputId}`);
    if (record.delivery !== 'UNKNOWN') return record;
    return this.transition(inputId, ['UNKNOWN'], nativeReceipt === 'entered' ? 'ENTERED_RUNTIME' : 'ACCEPTED', 'agentInput.reconciled');
  }


  /** Queue-only edit. The input identity and dedupe key survive unchanged;
   * the text reference revision and record revision advance together. */
  edit(targetThreadId: string, inputId: string, text: string, expectedRevision: number): AgentInputV1 {
    const record = storedInput(this.hooks.store, inputId);
    if (!record || record.targetOwner.threadId !== targetThreadId) throw new HarnessError('INVALID_AGENT_INPUT', `Unknown input ${inputId}`);
    if (record.revision !== expectedRevision) throw new HarnessError('INVALID_AGENT_INPUT', `Input ${inputId} is at revision ${record.revision}, not ${expectedRevision}`);
    if (record.delivery !== 'ACCEPTED') throw new HarnessError('INVALID_AGENT_INPUT', `Input ${inputId} is ${record.delivery}, not editable`);
    if (utf8(text) > AGENT_WORK_LIMITS.inputTextBytes) throw new HarnessError('INVALID_AGENT_INPUT', `Input text must fit within ${AGENT_WORK_LIMITS.inputTextBytes} bytes`);
    const next: AgentInputV1 = {...record, textRef: {id: record.textRef.id, revision: record.textRef.revision + 1}, revision: record.revision + 1, updatedAt: new Date().toISOString()};
    this.hooks.store.internal('agentInput.edit', record.taskId, () => {
      const current = storedInput(this.hooks.store, inputId);
      if (!current || current.revision !== expectedRevision || current.delivery !== 'ACCEPTED') throw new HarnessError('INVALID_AGENT_INPUT', `Input ${inputId} changed before edit`);
      this.hooks.store.put(INPUT_KIND, inputId, record.taskId, next);
      this.hooks.store.put(TEXT_KIND, inputId, record.taskId, {id: inputId, text});
    });
    return next;
  }

  /** A permanently undeliverable queued input is rejected with an explicit
   * reason; this is distinct from UNKNOWN ambiguity. */
  rejectQueued(inputId: string, error: string): AgentInputV1 {
    return this.transition(inputId, ['ACCEPTED'], 'REJECTED', 'agentInput.rejected', error);
  }

  cancel(targetThreadId: string, inputId: string): void {
    const record = storedInput(this.hooks.store, inputId);
    if (!record || record.targetOwner.threadId !== targetThreadId) throw new HarnessError('INVALID_AGENT_INPUT', `Unknown input ${inputId}`);
    this.transition(inputId, ['ACCEPTED'], 'REJECTED', 'agentInput.cancelled', 'Cancelled while queued');
  }

  /** Reorder queued inputs; entries that already entered runtime keep order. */
  reorder(targetThreadId: string, orderedIds: string[]): void {
    const taskId = storedInputs(this.hooks.store).find(record => record.targetOwner.threadId === targetThreadId)?.taskId ?? null;
    this.hooks.store.internal('agentInput.reorder', taskId, () => {
      // Re-verify inside the write transaction so a concurrent adapter receipt
      // cannot make a pre-entry mutation land after entry.
      const queued = storedInputs(this.hooks.store)
        .filter(record => record.targetOwner.threadId === targetThreadId && record.delivery === 'ACCEPTED')
        .sort((a, b) => a.order - b.order);
      const wanted = new Set(orderedIds);
      if (orderedIds.length !== queued.length || !queued.every(record => wanted.has(record.inputId)))
        throw new HarnessError('INVALID_AGENT_INPUT', 'Reorder must cover exactly the queued inputs in order');
      // Replaying the same order is a no-op so command retries do not advance
      // revisions or falsify a user mutation after a crash-before-receipt.
      if (queued.every((record, order) => record.inputId === orderedIds[order])) return;
      orderedIds.forEach((inputId, order) => {
        const record = storedInput(this.hooks.store, inputId)!;
        if (record.order !== order) this.hooks.store.put(INPUT_KIND, inputId, record.taskId, {...record, order, revision: record.revision + 1, updatedAt: new Date().toISOString()});
      });
    });
  }

  queue(targetThreadId: string): AgentInputV1[] {
    return storedInputs(this.hooks.store)
      .filter(record => record.targetOwner.threadId === targetThreadId && record.delivery === 'ACCEPTED')
      .sort((a, b) => a.order - b.order);
  }

  inspect(inputId: string): AgentInputV1 | null { return storedInput(this.hooks.store, inputId) ?? null; }
  text(inputId: string): string | null {
    const input = storedInput(this.hooks.store, inputId);
    if (!input && storedInputText(this.hooks.store, inputId) !== null) invalidInboxState();
    return storedInputText(this.hooks.store, inputId, input?.taskId)?.text ?? null;
  }

  /** Restart: undispatched inputs fail, dispatched-but-unacked go UNKNOWN. */
  recover(): void {
    for (const record of recoveryInputs(this.hooks.store)) {
      if (record.delivery === 'ACCEPTED') this.transition(record.inputId, ['ACCEPTED'], 'REJECTED', 'agentInput.recovered', 'Input was never dispatched', false);
      else if (record.delivery === 'ENTERED_RUNTIME') this.transition(record.inputId, ['ENTERED_RUNTIME'], 'UNKNOWN', 'agentInput.recovered', 'Delivery was unacknowledged at restart', false);
    }
  }

  /* ---------------- bounded task message board ---------------- */

  private ownerRegistered(taskId: string, owner: AgentWorkOwner): boolean {
    const thread = storedInboxThread(this.hooks.store, owner.threadId);
    if (!thread) return false;
    if (owner.threadId === taskId) return true;
    return thread.kind === 'delegate' && thread.parentThreadId === taskId;
  }

  postMessage(sender: AgentWorkOwner, spec: AgentMessageSpec): AgentMessageV1 {
    const store = this.hooks.store;
    if (!this.ownerRegistered(spec.taskId, sender)) throw new HarnessError('INVALID_AGENT_MESSAGE', `Message sender ${sender.threadId} is not a registered owner of task ${spec.taskId}`);
    if (!this.ownerRegistered(spec.taskId, spec.recipientOwner)) throw new HarnessError('INVALID_AGENT_MESSAGE', `Message recipient ${spec.recipientOwner.threadId} is not a registered owner of task ${spec.taskId}`);
    if (spec.replyTo && !storedMessage(store, spec.replyTo)) throw new HarnessError('INVALID_AGENT_MESSAGE', `replyTo ${spec.replyTo} does not reference a posted message`);
    const now = new Date().toISOString();
    const record = AgentMessageV1Schema.parse({
      version: 1,
      messageId: spec.messageId,
      taskId: spec.taskId,
      senderOwner: sender,
      recipientOwner: spec.recipientOwner,
      topic: spec.topic,
      text: spec.text ?? null,
      artifactRef: spec.artifactRef ?? null,
      replyTo: spec.replyTo ?? null,
      expiresAt: spec.expiresAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      receipt: {status: 'POSTED', at: now},
      createdSeq: store.sequence,
      createdAt: now,
    });
    // Mailboxes are data, not control: posting never creates grants or runs commands.
    // The cap bounds active messages, exactly as messages() reports them: an
    // expired message no longer holds a board slot.
    const active = storedMessages(store, spec.taskId, now).filter(message => message.taskId === spec.taskId
      && message.expiresAt > now
      && (message.receipt.status === 'POSTED' || message.receipt.status === 'DELIVERED'));
    if (active.length >= AGENT_WORK_LIMITS.activeMessagesPerTask) throw new HarnessError('INVALID_AGENT_MESSAGE', `Task ${spec.taskId} already has ${AGENT_WORK_LIMITS.activeMessagesPerTask} active messages`);
    store.internal('agentMessage.post', spec.taskId, () => store.put(MESSAGE_KIND, record.messageId, spec.taskId, record));
    return record;
  }

  deliverMessage(messageId: string): AgentMessageV1 {
    const record = storedMessage(this.hooks.store, messageId);
    if (!record) throw new HarnessError('INVALID_AGENT_MESSAGE', `Unknown message ${messageId}`);
    if (record.receipt.status !== 'POSTED') return record;
    const next: AgentMessageV1 = {...record, receipt: {status: 'DELIVERED', at: new Date().toISOString()}};
    this.hooks.store.internal('agentMessage.delivered', record.taskId, () => this.hooks.store.put(MESSAGE_KIND, messageId, record.taskId, next));
    return next;
  }

  /** Active (not expired) messages for the task, oldest first. */
  messages(taskId: string): AgentMessageV1[] {
    const now = new Date().toISOString();
    return storedMessages(this.hooks.store, taskId, now)
      .filter(message => message.taskId === taskId && message.expiresAt > now
        && (message.receipt.status === 'POSTED' || message.receipt.status === 'DELIVERED'))
      .sort((a, b) => a.createdSeq - b.createdSeq);
  }
}
