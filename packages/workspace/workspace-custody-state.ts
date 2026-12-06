import { z } from 'zod';
import { HarnessError, type Thread } from '../contracts/index.ts';
import type { ProjectSummary } from '../contracts/workspace.ts';
import type { Store } from '../storage/store.ts';
import type { WorkspaceBinding } from './tools.ts';
import type { PrivateGitFamily } from './git-storage.ts';

/** Validate the durable workspace ownership rows that authorize high-privilege
 * project, Git, terminal and script operations. Only interpreted fields are
 * constrained; uninterpreted forward-compatible metadata may pass through. */
function invalidWorkspaceCustodyState(): never {
  throw new HarnessError('WORKSPACE_CUSTODY_STORE_INVALID', 'Durable workspace custody state is invalid.');
}
function custodyJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidWorkspaceCustodyState(); }
}
function row(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  if (store.db === undefined) {
    const value = (store as unknown as { get?: (kind: string, id: string) => unknown }).get?.(kind, id);
    return value == null ? null : { threadId: (value as { threadId?: string }).threadId ?? null, value };
  }
  const found = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  return found === undefined ? null : { threadId: found.threadId, value: custodyJson(found.body) };
}
function storedWorkspaceCustodyRows(store: Store, kind: string): { id: string; threadId: string | null; value: unknown }[] {
  if (store.db === undefined) {
    return (((store as unknown as { all?: (kind: string) => unknown[] }).all?.(kind) ?? []) as { id?: string; threadId?: string }[])
      .map(value => ({ id: value.id ?? '', threadId: value.threadId ?? null, value }));
  }
  return (store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY id').all(kind) as { id: string; threadId: string | null; body: string }[])
    .map(found => ({ id: found.id, threadId: found.threadId, value: custodyJson(found.body) }));
}
export function checkedWorkspaceCustodyState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidWorkspaceCustodyState();
  return parsed.data;
}
export function storedWorkspaceCustodyValue(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  return row(store, kind, id);
}
export function invalidWorkspaceCustody(): never {
  return invalidWorkspaceCustodyState();
}

const identitySchema = z.looseObject({ dev: z.string(), ino: z.string() });
const projectSchema = z.looseObject({
  id: z.string().min(1), name: z.string().optional(), rootPath: z.string().optional(), createdAt: z.string().optional(),
  authority: z.looseObject({ kind: z.string().min(1) }),
});
export function storedWorkspaceProject(store: Store, projectId: string): ProjectSummary | null {
  const found = row(store, 'workspaceProject', projectId);
  if (!found) return null;
  const project = checkedWorkspaceCustodyState(projectSchema, found.value) as unknown as ProjectSummary;
  if (project.id !== projectId || found.threadId !== null) invalidWorkspaceCustodyState();
  return project;
}

const custodyThreadSchema = z.looseObject({
  id: z.string().min(1), projectId: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(), accountId: z.string().nullable().optional(),
  kind: z.enum(['main', 'side', 'delegate']).optional(), sideParentId: z.string().nullable().optional(),
  runId: z.string().nullable().optional(), sessionPath: z.string().nullable().optional(), epoch: z.number().int().nonnegative().optional(),
  status: z.string().optional(), title: z.string().optional(), parentThreadId: z.string().optional(),
});
export function storedWorkspaceCustodyThread(store: Store, threadId: string): Thread | null {
  const found = row(store, 'thread', threadId);
  if (!found) return null;
  const thread = checkedWorkspaceCustodyState(custodyThreadSchema, found.value) as unknown as Thread;
  // Null SQL custody is retained as legacy thread storage; a mismatched
  // non-null custody owner is corruption and must not contribute authority.
  if (thread.id !== threadId || (found.threadId !== null && found.threadId !== threadId)) invalidWorkspaceCustodyState();
  return thread;
}
export function scanWorkspaceCustodyThreads(store: Store): { id: string; thread: Thread }[] {
  return storedWorkspaceCustodyRows(store, 'thread').map(found => {
    const thread = checkedWorkspaceCustodyState(custodyThreadSchema, found.value) as unknown as Thread;
    if (thread.id !== found.id || (found.threadId !== null && found.threadId !== thread.id)) invalidWorkspaceCustodyState();
    return { id: found.id, thread };
  });
}

const bindingSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), projectId: z.string().min(1), path: z.string().min(1),
  familyId: z.string().optional(), branch: z.string().optional(), gitDirectory: z.string().optional(), commonDirectory: z.string().optional(),
  identity: identitySchema.optional(), gitDirectoryIdentity: identitySchema.optional(), commonDirectoryIdentity: identitySchema.optional(),
});
export function storedWorkspaceBinding(store: Store, bindingId: string): WorkspaceBinding | null {
  const found = row(store, 'workspaceBinding', bindingId);
  if (!found) return null;
  const binding = checkedWorkspaceCustodyState(bindingSchema, found.value) as unknown as WorkspaceBinding;
  // Null SQL custody is retained as legacy binding storage; a mismatched
  // non-null custody owner is corruption and must not contribute authority.
  if (binding.id !== bindingId || (found.threadId !== null && found.threadId !== binding.threadId)) invalidWorkspaceCustodyState();
  return binding;
}
export function scanWorkspaceBindings(store: Store): { id: string; threadId: string | null; binding: WorkspaceBinding }[] {
  return storedWorkspaceCustodyRows(store, 'workspaceBinding').map(found => {
    const binding = checkedWorkspaceCustodyState(bindingSchema, found.value) as unknown as WorkspaceBinding;
    if (binding.id !== found.id || (found.threadId !== null && found.threadId !== binding.threadId)) invalidWorkspaceCustodyState();
    return { id: found.id, threadId: found.threadId, binding };
  });
}

const rootSchema = z.looseObject({ path: z.string().min(1), identity: identitySchema });
export function storedWorkspaceProjectRoot(store: Store, projectId: string): { path: string; identity: { dev: string; ino: string } } | null {
  const found = row(store, 'workspaceProjectRoot', projectId);
  if (!found) return null;
  const root = checkedWorkspaceCustodyState(rootSchema, found.value) as { path: string; identity: { dev: string; ino: string } };
  if (found.threadId !== null) invalidWorkspaceCustodyState();
  return root;
}

const familySchema = z.looseObject({
  projectId: z.string().min(1), commonDirectory: z.string().min(1), commonDirectoryIdentity: identitySchema,
  origin: z.string().optional(), recoveryAttempt: z.number().int().nonnegative().optional(),
});
export function storedWorkspaceGitFamily(store: Store, projectId: string): PrivateGitFamily | null {
  const found = row(store, 'workspaceGitFamily', projectId);
  if (!found) return null;
  const family = checkedWorkspaceCustodyState(familySchema, found.value) as unknown as PrivateGitFamily;
  if (family.projectId !== projectId || found.threadId !== null) invalidWorkspaceCustodyState();
  return family;
}

const scriptSchema = z.looseObject({ id: z.string().min(1).optional(), name: z.string().optional(), projectId: z.string().min(1), command: z.string() });
export function storedWorkspaceProjectScript(store: Store, scriptId: string): { id?: string; name?: string; projectId: string; command: string } | null {
  const found = row(store, 'projectScript', scriptId);
  if (!found) return null;
  const script = checkedWorkspaceCustodyState(scriptSchema, found.value);
  if (found.threadId !== null || (script.id !== undefined && script.id !== scriptId)) invalidWorkspaceCustodyState();
  return script;
}
export function scanWorkspaceProjectScripts(store: Store): { id: string; script: { id?: string; name?: string; projectId: string; command: string } }[] {
  return storedWorkspaceCustodyRows(store, 'projectScript').map(found => {
    const script = checkedWorkspaceCustodyState(scriptSchema, found.value);
    if (found.threadId !== null || (script.id !== undefined && script.id !== found.id)) invalidWorkspaceCustodyState();
    return { id: found.id, script };
  });
}

const scriptIntentSchema = z.looseObject({
  owner: z.string().min(1), terminalId: z.string().min(1), state: z.enum(['pending', 'accepted', 'not-applied']), code: z.enum(['CAPABILITY_DENIED', 'HOST_CLOSING', 'NOT_FOUND', 'PROJECT_NOT_CONNECTED', 'TERMINAL_CAPACITY', 'TERMINAL_ENDED', 'TERMINAL_START_FAILED']).optional(),
});
export function storedWorkspaceScriptIntent(store: Store, operationId: string, threadId: string | undefined): { owner: string; terminalId: string; state: 'pending' | 'accepted' | 'not-applied'; code?: 'CAPABILITY_DENIED' | 'HOST_CLOSING' | 'NOT_FOUND' | 'PROJECT_NOT_CONNECTED' | 'TERMINAL_CAPACITY' | 'TERMINAL_ENDED' | 'TERMINAL_START_FAILED' } | null {
  const found = row(store, 'projectScriptIntent', operationId);
  if (!found) return null;
  const intent = checkedWorkspaceCustodyState(scriptIntentSchema, found.value) as { owner: string; terminalId: string; state: 'pending' | 'accepted' | 'not-applied'; code?: 'CAPABILITY_DENIED' | 'HOST_CLOSING' | 'NOT_FOUND' | 'PROJECT_NOT_CONNECTED' | 'TERMINAL_CAPACITY' | 'TERMINAL_ENDED' | 'TERMINAL_START_FAILED' };
  if (found.threadId !== (threadId ?? null) || (intent.state === 'not-applied') !== (intent.code !== undefined)) invalidWorkspaceCustodyState();
  return intent;
}

const terminalSessionSchema = z.looseObject({
  id: z.string().min(1), projectId: z.string().min(1), threadId: z.string().optional(),
  exited: z.boolean(), exitCode: z.number().nullable(), name: z.string().nullable().optional(), nameRevision: z.number().int().nonnegative().optional(),
});
export type WorkspaceTerminalSessionState = { id: string; projectId: string; threadId?: string; exited: boolean; exitCode: number | null; name?: string | null; nameRevision?: number };
function checkedWorkspaceTerminalSession(value: unknown, id: string, custodyThreadId: string | null): WorkspaceTerminalSessionState {
  const session = checkedWorkspaceCustodyState(terminalSessionSchema, value) as WorkspaceTerminalSessionState;
  // Null SQL custody is retained as legacy terminal storage because older
  // restart recovery rewrote thread terminals under null ownership. A
  // mismatched non-null owner remains corruption and must fail closed.
  if (session.id !== id || (custodyThreadId !== null && custodyThreadId !== (session.threadId ?? null))) invalidWorkspaceCustodyState();
  return session;
}
export function storedWorkspaceTerminalSession(store: Store, terminalId: string): WorkspaceTerminalSessionState | null {
  const found = row(store, 'terminalSession', terminalId);
  if (!found) return null;
  return checkedWorkspaceTerminalSession(found.value, terminalId, found.threadId);
}
export function scanWorkspaceTerminalSessions(store: Store): { id: string; threadId: string | null; session: WorkspaceTerminalSessionState }[] {
  return storedWorkspaceCustodyRows(store, 'terminalSession').map(found => {
    const session = checkedWorkspaceTerminalSession(found.value, found.id, found.threadId);
    return { id: found.id, threadId: found.threadId ?? session.threadId ?? null, session };
  });
}
