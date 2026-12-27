import { z } from 'zod';
import { HarnessError } from '../contracts/index.ts';
import type { Store } from '../storage/store.ts';
import { checkedDurableState, durableStateRow } from '../storage/durable-rows.ts';

/** Durable workspace/personal-authority rows are evidence for policy
 * and ownership decisions. Validate interpreted fields and exact custody. */
export function invalidWorkspaceState(): never {
  throw new HarnessError('WORKSPACE_AUTHORITY_STORE_INVALID', 'Durable workspace authority state is invalid.');
}
export function checkedWorkspaceState<T>(schema: z.ZodType<T>, value: unknown): T {
  return checkedDurableState(schema, value, invalidWorkspaceState);
}
export function storedWorkspaceValue(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  return durableStateRow(store, kind, id, invalidWorkspaceState);
}
