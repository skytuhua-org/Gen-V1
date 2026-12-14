import { z } from 'zod';
import { HarnessError } from '../contracts/index.ts';
import { Sha256Hex } from '../contracts/hashing.ts';
import type { ToolOwner } from '../contracts/tool-effects.ts';
import {
  toolProgramV1Schema, nestedCallV1Schema, programJournalV1Schema,
  type ToolProgramV1, type NestedCallV1, type ProgramJournalV1,
} from '../contracts/tool-program.ts';
import { digest, type Store } from '../storage/store.ts';
import { checkedDurableState, durableStateRow, durableStateRows } from '../storage/durable-rows.ts';

const digestHexSchema = Sha256Hex;
const privateProgramSchema = z.strictObject({
  source: z.string().min(1).refine(value => Buffer.byteLength(value, 'utf8') <= 128 * 1024),
  requestedAggregate: z.string().min(1).refine(value => Buffer.byteLength(value, 'utf8') <= 2048),
  definitions: z.record(z.string().min(1).max(200), digestHexSchema).refine(value => Object.keys(value).length <= 64),
  attempts: z.number().int().nonnegative(),
});
export type PrivateProgram = z.infer<typeof privateProgramSchema>;

function invalidProgramState(): never { throw new HarnessError('PROGRAM_STORE_INVALID', 'Durable tool-program state is invalid.'); }
function checkedProgramState<T>(schema: z.ZodType<T>, value: unknown): T {
  return checkedDurableState(schema, value, invalidProgramState);
}

export function toolProgramStoreRow(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  return durableStateRow(store, kind, id, invalidProgramState);
}
export function toolProgramStoreRows(store: Store, kind: string, threadId?: string): { id: string; threadId: string | null; value: unknown }[] {
  return durableStateRows(store, kind, invalidProgramState, {threadId});
}

function checkedToolProgram(value: unknown, programId: string, threadId: string | null): ToolProgramV1 {
  const program = checkedProgramState(toolProgramV1Schema, value);
  if (program.programId !== programId || program.owner.threadId !== threadId) invalidProgramState();
  return program;
}
export function storedToolProgram(store: Store, programId: string): ToolProgramV1 | null {
  const row = toolProgramStoreRow(store, 'toolProgram', programId);
  return row === null ? null : checkedToolProgram(row.value, programId, row.threadId);
}
export function storedToolPrograms(store: Store, threadId?: string): ToolProgramV1[] {
  return toolProgramStoreRows(store, 'toolProgram', threadId).map(({ id, threadId: storedThreadId, value }) => checkedToolProgram(value, id, storedThreadId));
}
export function storedPrivateProgram(store: Store, programId: string, owner: ToolOwner): PrivateProgram {
  const row = toolProgramStoreRow(store, 'toolProgramPrivate', programId);
  if (row === null || row.threadId !== owner.threadId) invalidProgramState();
  return checkedProgramState(privateProgramSchema, row.value);
}
export function storedProgramJournal(store: Store, programId: string, owner: ToolOwner): ProgramJournalV1 | null {
  const row = toolProgramStoreRow(store, 'programJournal', programId);
  if (row === null) return null;
  const journal = checkedProgramState(programJournalV1Schema, row.value);
  if (row.threadId !== owner.threadId) invalidProgramState();
  return journal;
}

export function checkedNestedCall(value: unknown, invocationId: string, threadId: string | null): NestedCallV1 {
  const call = checkedProgramState(nestedCallV1Schema, value);
  if (call.invocationId !== invocationId || call.owner.threadId !== threadId) invalidProgramState();
  return call;
}
export function storedNestedCall(store: Store, invocationId: string): NestedCallV1 | null {
  const row = toolProgramStoreRow(store, 'nestedCall', invocationId);
  return row === null ? null : checkedNestedCall(row.value, invocationId, row.threadId);
}
export function storedNestedCalls(store: Store, threadId?: string): NestedCallV1[] {
  return toolProgramStoreRows(store, 'nestedCall', threadId).map(({ id, threadId: storedThreadId, value }) => checkedNestedCall(value, id, storedThreadId));
}

export const sameProgramOwner = (left: ToolOwner, right: ToolOwner) => digest(left) === digest(right);

const executionProgramSchema = toolProgramV1Schema.extend({ inputRefs: z.array(z.string().min(1).max(160)).max(128) });
export function storedExecutionProgram(store: Store, programId: string, owner: ToolOwner): ToolProgramV1 {
  const row = toolProgramStoreRow(store, 'toolProgram', programId);
  if (row === null || row.threadId !== owner.threadId) throw new HarnessError('PROGRAM_NOT_FOUND', 'The program is unavailable to this owner');
  const program = checkedProgramState(executionProgramSchema, row.value) as ToolProgramV1;
  if (program.programId !== programId || !sameProgramOwner(program.owner, owner)) throw new HarnessError('PROGRAM_NOT_FOUND', 'The program is unavailable to this owner');
  return program;
}
