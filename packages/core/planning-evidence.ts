import { z } from 'zod';
import { HarnessError, type Message, type RuntimeUsage } from '../contracts/index.ts';
import type { Store } from '../storage/store.ts';
import { checkedDurableState, durableStateRow } from '../storage/durable-rows.ts';

function invalidPlanningEvidence(): never {
  throw new HarnessError('PLANNING_STORE_INVALID', 'Durable planning evidence is invalid.');
}

const nullableNumber = z.number().finite().nullable();
const runtimeUsageEvidenceSchema = z.looseObject({
  contextTokens: nullableNumber, contextWindow: nullableNumber, inputTokens: nullableNumber, outputTokens: nullableNumber,
  cacheReadTokens: nullableNumber.optional(), cacheWriteTokens: nullableNumber.optional(), cost: nullableNumber,
  activity: z.enum(['idle', 'running', 'compacting', 'retrying', 'queued', 'starting', 'generating', 'tool', 'cleanup']),
  sessionPercent: nullableNumber, weeklyPercent: nullableNumber,
});

export function storedPlanningUsage(store: Store, threadId: string): RuntimeUsage | null {
  const row = durableStateRow(store, 'usage', threadId, invalidPlanningEvidence);
  if (!row) return null;
  const envelope = checkedDurableState(z.looseObject({ value: runtimeUsageEvidenceSchema }), row.value, invalidPlanningEvidence) as { value: RuntimeUsage };
  if (row.threadId !== threadId) invalidPlanningEvidence();
  return envelope.value;
}

const planningMessageSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), role: z.enum(['user', 'assistant', 'activity']), content: z.string(), createdAt: z.string(), runId: z.string().nullable(),
});

export function storedPlanningMessage(store: Store, id: string): Message | null {
  const row = durableStateRow(store, 'message', id, invalidPlanningEvidence);
  if (!row) return null;
  const message = checkedDurableState(planningMessageSchema, row.value, invalidPlanningEvidence) as unknown as Message;
  if (message.id !== id || row.threadId !== message.threadId) invalidPlanningEvidence();
  return message;
}

export function archivedPlanningThread(store: Store, threadId: string): boolean {
  const row = durableStateRow(store, 'archivedThread', threadId, invalidPlanningEvidence);
  if (!row) return false;
  const marker = row.value;
  if (!marker) return false;
  const legacyThreadMarker = typeof marker === 'object' && !Array.isArray(marker) && (marker as { id?: unknown }).id === threadId;
  if ((marker !== true && !legacyThreadMarker) || (row.threadId !== null && row.threadId !== threadId)) invalidPlanningEvidence();
  return true;
}
