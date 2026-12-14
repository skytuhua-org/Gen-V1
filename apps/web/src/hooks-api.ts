import { z } from 'zod';
import { getJson, mutateJson, postJson } from './api.ts';
import { hookSchema, HOOK_EVENTS, type Hook, type HookRunRecord, type HooksView } from '../../../packages/contracts/hooks.ts';

const hookRunRecordSchema = z.object({
  hookId: z.string(), event: z.enum(HOOK_EVENTS), matchKey: z.string().nullable(),
  startedAt: z.string(), durationMs: z.number(),
  outcome: z.enum(['succeeded', 'blocked', 'failed', 'timed_out', 'spawn_failed', 'cancelled']),
  exitCode: z.number().nullable(), reason: z.string().nullable(), systemMessage: z.string().nullable(),
  stdout: z.string(), stderr: z.string(), truncated: z.boolean(), ignoredFields: z.array(z.string()),
});
const hooksViewSchema = z.object({
  revision: z.number().int().nonnegative(), enabled: z.boolean(),
  hooks: z.array(hookSchema.extend({ lastRun: hookRunRecordSchema.nullable() })),
  coverage: z.object({ covered: z.array(z.string()), notCovered: z.array(z.string()) }),
});

export type HookDraft = Omit<Hook, 'id'> & { id?: string };

export async function loadHooks(): Promise<HooksView> {
  return hooksViewSchema.parse(await getJson('/api/hooks'));
}
export async function saveHook(hook: HookDraft, baseRevision: number): Promise<HooksView> {
  await mutateJson('PUT', '/api/hooks', { hook, baseRevision });
  return loadHooks();
}
export async function removeHook(id: string, baseRevision: number): Promise<void> {
  await mutateJson('DELETE', '/api/hooks', { id, baseRevision });
}
export async function setHooksEnabled(enabled: boolean, baseRevision: number): Promise<void> {
  await mutateJson('PUT', '/api/hooks/enabled', { enabled, baseRevision });
}
export async function testHook(hook: HookDraft): Promise<HookRunRecord> {
  return hookRunRecordSchema.parse(await postJson('/api/hooks/test', { hook }));
}
