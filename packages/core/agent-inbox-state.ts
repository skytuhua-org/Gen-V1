import {z} from 'zod';
import {Store} from '../storage/store.ts';
import {checkedDurableState,durableStateRow,durableStateRows,durableStateRowsByIds} from '../storage/durable-rows.ts';
import {HarnessError, type Thread} from '../contracts/index.ts';
import {
  AGENT_WORK_LIMITS,
  AgentInputV1Schema,
  AgentMessageV1Schema,
  type AgentInputV1,
  type AgentMessageV1,
} from '../contracts/agent-work.ts';

/* Durable inbox rows decide queue recovery, text custody, message visibility and
 * adapter reconciliation. Validate shape plus exact key/thread custody here so
 * the coordinator never interprets raw SQL rows as delivery authority. */
export const utf8 = (value: string) => new TextEncoder().encode(value).byteLength;
export const INPUT_KIND = 'agentInputV1';
export const TEXT_KIND = 'agentInputText';
export const MESSAGE_KIND = 'agentMessageV1';
const inputTextSchema = z.strictObject({id: z.string().min(1), text: z.string().refine(value => utf8(value) <= AGENT_WORK_LIMITS.inputTextBytes)});
export function invalidInboxState(): never { throw new HarnessError('AGENT_INBOX_STORE_INVALID', 'Durable agent inbox state is invalid.'); }
function checkedInboxState<T>(schema: z.ZodType<T>, value: unknown): T {
  return checkedDurableState(schema, value, invalidInboxState);
}
function inboxRows(store: Store, kind: string): {id: string; threadId: string | null; value: unknown}[] {
  return durableStateRows(store, kind, invalidInboxState);
}
function inboxValue(store: Store, kind: string, id: string): {threadId: string | null; value: unknown} | null {
  return durableStateRow(store, kind, id, invalidInboxState);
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
export function storedInputRecord(store: Store, inputId: string): AgentInputV1 | null {
  const row = inboxValue(store, INPUT_KIND, inputId);
  if (row === null) return null;
  return checkedInput(row.value, inputId, row.threadId);
}
export function storedInput(store: Store, inputId: string): AgentInputV1 | null {
  const input = storedInputRecord(store, inputId);
  if (input) checkedInputTextPresent(store, input);
  return input;
}
export function storedInputs(store: Store): AgentInputV1[] {
  return inboxRows(store, INPUT_KIND).map(({id, threadId, value}) => {
    const input = checkedInput(value, id, threadId);
    checkedInputTextPresent(store, input);
    return input;
  });
}
export function storedInputText(store: Store, inputId: string, taskId?: string): {id: string; text: string} | null {
  const row = inboxValue(store, TEXT_KIND, inputId);
  if (row === null) return null;
  const text = checkedInboxState(inputTextSchema, row.value);
  if (text.id !== inputId || (taskId !== undefined && row.threadId !== taskId)) invalidInboxState();
  return text;
}
export function storedInputTextsByIds(store: Store, inputs: readonly AgentInputV1[]): Map<string, string | null> {
  const result = new Map<string, string | null>();
  if (!inputs.length) return result;
  const rows = durableStateRowsByIds(store, TEXT_KIND, inputs.map(input => input.inputId), invalidInboxState);
  for (const input of inputs) {
    const row = rows.get(input.inputId);
    if (!row) {
      if (input.delivery !== 'REJECTED') invalidInboxState();
      result.set(input.inputId, null);
      continue;
    }
    const text = checkedInboxState(inputTextSchema, row.value);
    if (text.id !== input.inputId || row.threadId !== input.taskId) invalidInboxState();
    result.set(input.inputId, text.text);
  }
  return result;
}
const inboxThreadSchema = z.looseObject({id: z.string().min(1), kind: z.enum(['main', 'side', 'delegate']).optional(), parentThreadId: z.string().optional()});
export function storedInboxThread(store: Store, threadId: string): Thread | null {
  const row = inboxValue(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedInboxState(inboxThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || (row.threadId !== null && row.threadId !== threadId)) invalidInboxState();
  return thread;
}
export function storedMessage(store: Store, messageId: string): AgentMessageV1 | null {
  const row = inboxValue(store, MESSAGE_KIND, messageId);
  return row === null ? null : checkedMessage(row.value, messageId, row.threadId);
}
export function storedMessages(store: Store, taskId: string, now: string): AgentMessageV1[] {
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
export function recoveryInputs(store: Store): AgentInputV1[] {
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
