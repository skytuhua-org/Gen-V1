import { afterEach, expect, it } from 'vitest';
import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostCommand } from '../packages/contracts/index.ts';
import { Store } from '../packages/storage/store.ts';
import { WorkspaceActionOutcomes } from '../packages/workspace/action-outcomes.ts';
import type { GitHubTools } from '../packages/workspace/github.ts';
import { TerminalHost } from '../packages/workspace/terminal.ts';
import { ProjectTools } from '../packages/workspace/tools.ts';
import {
  scanWorkspaceProjectScripts,
  scanWorkspaceTerminalSessions,
  storedWorkspaceBinding,
  storedWorkspaceGitFamily,
  storedWorkspaceProjectScript,
  storedWorkspaceScriptIntent,
  storedWorkspaceTerminalSession,
} from '../packages/workspace/workspace-custody-state.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function storeFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'gen-workspace-custody-'));
  const store = new Store(join(dir, 'profile'));
  cleanup.push(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { dir, store };
}

async function projectFixture(store: Store, dir: string) {
  const projectPath = join(await realpath(dir), 'project');
  await mkdir(projectPath, { recursive: true });
  const identity = await lstat(projectPath, { bigint: true });
  store.internal('fixture.project', null, () => {
    store.put('workspaceProject', 'project-a', null, {
      id: 'project-a', name: 'Fixture', rootPath: projectPath, authority: { kind: 'local' }, createdAt: '2026-01-01T00:00:00Z',
    });
    store.put('workspaceProjectRoot', 'project-a', null, {
      path: projectPath, identity: { dev: String(identity.dev), ino: String(identity.ino) },
    });
    store.put('thread', 'thread-a', 'thread-a', { id: 'thread-a', projectId: 'project-a', kind: 'main', epoch: 1 });
  });
  return projectPath;
}

it('fails closed when project, thread, script, or Git-family durable custody is malformed', async () => {
  const { dir, store } = await storeFixture();
  await projectFixture(store, dir);
  const tools = new ProjectTools(store);
  await expect(tools.binding('project-a', 'thread-a')).resolves.toMatchObject({ project: { id: 'project-a' } });

  store.internal('fixture.thread-legacy-custody', null, () => {
    store.put('thread', 'thread-a', null, { id: 'thread-a', projectId: 'project-a', kind: 'main', epoch: 1 });
  });
  await expect(tools.binding('project-a', 'thread-a')).resolves.toMatchObject({ project: { id: 'project-a' } });
  store.internal('fixture.thread-miscustody', null, () => {
    store.put('thread', 'thread-a', 'other-thread', { id: 'thread-a', projectId: 'project-a', kind: 'main', epoch: 1 });
  });
  await expect(tools.binding('project-a', 'thread-a')).rejects.toMatchObject({ code: 'WORKSPACE_CUSTODY_STORE_INVALID' });

  store.internal('fixture.binding-legacy-custody', null, () => {
    store.put('thread', 'thread-a', 'thread-a', { id: 'thread-a', projectId: 'project-a', kind: 'main', epoch: 1 });
    store.put('workspaceBinding', 'binding-a', null, { id: 'binding-a', threadId: 'thread-a', projectId: 'project-a', path: 'C:/binding' });
  });
  expect(storedWorkspaceBinding(store, 'binding-a')).toMatchObject({ id: 'binding-a', threadId: 'thread-a' });
  store.internal('fixture.binding-miscustody', null, () => {
    store.put('workspaceBinding', 'binding-a', 'other-thread', { id: 'binding-a', threadId: 'thread-a', projectId: 'project-a', path: 'C:/binding' });
  });
  expect(() => storedWorkspaceBinding(store, 'binding-a')).toThrowError('Durable workspace custody state is invalid.');

  store.internal('fixture.scripts', null, () => {
    store.remove('workspaceBinding', 'binding-a');
    store.put('thread', 'thread-a', 'thread-a', { id: 'thread-a', projectId: 'project-a', kind: 'main', epoch: 1 });
    store.put('projectScript', 'script-a', null, { id: 'script-a', name: 'Fixture', projectId: 'project-a', command: 'echo ok' });
  });
  expect(storedWorkspaceProjectScript(store, 'script-a')).toMatchObject({ command: 'echo ok' });
  store.internal('fixture.script-custody', 'thread-a', () => {
    store.put('projectScript', 'script-a', 'thread-a', { id: 'script-a', name: 'Fixture', projectId: 'project-a', command: 'echo ok' });
  });
  expect(() => storedWorkspaceProjectScript(store, 'script-a')).toThrowError('Durable workspace custody state is invalid.');
  expect(() => scanWorkspaceProjectScripts(store)).toThrowError('Durable workspace custody state is invalid.');

  store.internal('fixture.family', null, () => {
    store.remove('projectScript', 'script-a');
    store.put('workspaceGitFamily', 'project-a', null, { projectId: 'project-a', commonDirectory: 'C:/family' });
  });
  expect(() => storedWorkspaceGitFamily(store, 'project-a')).toThrowError('Durable workspace custody state is invalid.');
});

it('recovers unfinished terminals without stripping thread custody and rejects malformed terminal rows', async () => {
  const { store } = await storeFixture();
  store.internal('fixture.terminal-legacy-null-custody', null, () => {
    store.put('terminalSession', 'terminal-a', null, {
      id: 'terminal-a', projectId: 'project-a', threadId: 'thread-a', exited: false, exitCode: null,
    });
  });
  const host = new TerminalHost({ store } as unknown as ProjectTools);
  await host.dispose();
  const recovered = storedWorkspaceTerminalSession(store, 'terminal-a');
  expect(recovered).toMatchObject({ exited: true, exitCode: null, reason: 'Host restarted; the previous terminal is no longer attached.' });
  expect(scanWorkspaceTerminalSessions(store)).toEqual([expect.objectContaining({ id: 'terminal-a', threadId: 'thread-a' })]);
  expect((store.db.prepare('SELECT thread_id AS threadId FROM entities WHERE kind=? AND id=?').get('terminalSession', 'terminal-a') as { threadId: string | null }).threadId).toBe('thread-a');

  store.internal('fixture.terminal-corrupt', 'thread-a', () => {
    store.put('terminalSession', 'terminal-a', 'thread-a', { id: 'terminal-a', projectId: 'project-a', threadId: 'thread-a', exited: false });
  });
  expect(() => new TerminalHost({ store } as unknown as ProjectTools)).toThrowError('Durable workspace custody state is invalid.');
  expect(store.get('terminalSession', 'terminal-a')).toMatchObject({ exited: false });

  store.internal('fixture.terminal-miscustody', null, () => {
    store.put('terminalSession', 'terminal-a', 'other-thread', { id: 'terminal-a', projectId: 'project-a', threadId: 'thread-a', exited: false, exitCode: null });
  });
  expect(() => scanWorkspaceTerminalSessions(store)).toThrowError('Durable workspace custody state is invalid.');
});

it('rejects malformed or miscustodied script intents instead of trusting positive evidence', async () => {
  const { store } = await storeFixture();
  const intent = { owner: 'owner', terminalId: 'terminal-a', state: 'pending' as const };
  store.internal('fixture.intent', 'thread-a', () => store.put('projectScriptIntent', 'operation-a', 'thread-a', intent));
  expect(storedWorkspaceScriptIntent(store, 'operation-a', 'thread-a')).toMatchObject(intent);
  expect(() => storedWorkspaceScriptIntent(store, 'operation-a', undefined)).toThrowError('Durable workspace custody state is invalid.');

  store.internal('fixture.intent-custody', null, () => store.put('projectScriptIntent', 'operation-a', null, intent));
  expect(() => storedWorkspaceScriptIntent(store, 'operation-a', 'thread-a')).toThrowError('Durable workspace custody state is invalid.');

  store.internal('fixture.intent-corrupt', 'thread-a', () => store.put('projectScriptIntent', 'operation-a', 'thread-a', { ...intent, state: 'not-applied' }));
  expect(() => storedWorkspaceScriptIntent(store, 'operation-a', 'thread-a')).toThrowError('Durable workspace custody state is invalid.');
});

it('rejects malformed or miscustodied workspace action intents before outcome recovery', async () => {
  const { store } = await storeFixture();
  const outcomes = new WorkspaceActionOutcomes({ store } as unknown as ProjectTools, {} as GitHubTools);
  const read = (command: HostCommand) => (outcomes as unknown as { read(command: HostCommand): unknown }).read(command);
  const command: HostCommand = { id: 'operation-a', type: 'project.stage', threadId: 'thread-a', payload: {} };
  store.internal('fixture.action-intent', 'thread-a', () => store.put('workspaceActionOutcome', 'operation-a', 'thread-a', {
    version: 1, command, ownerFence: 'fence', status: 'prepared',
  }));
  expect(read(command)).toMatchObject({ status: 'prepared' });

  store.internal('fixture.action-custody', null, () => store.put('workspaceActionOutcome', 'operation-a', null, {
    version: 1, command, ownerFence: 'fence', status: 'prepared',
  }));
  expect(() => read(command)).toThrowError('Durable workspace custody state is invalid.');

  store.internal('fixture.action-corrupt', 'thread-a', () => store.put('workspaceActionOutcome', 'operation-a', 'thread-a', {
    version: 1, command, ownerFence: 'fence', status: 'confirmed', result: [],
  }));
  expect(() => read(command)).not.toThrow();
  store.internal('fixture.action-malformed', 'thread-a', () => store.put('workspaceActionOutcome', 'operation-a', 'thread-a', {
    version: 1, command, ownerFence: 'fence', status: 'started', result: null, unexpected: [],
  }));
  expect(read(command)).toMatchObject({ status: 'started' });
  store.internal('fixture.action-bad-status', 'thread-a', () => store.put('workspaceActionOutcome', 'operation-a', 'thread-a', {
    version: 1, command, ownerFence: 'fence', status: 'uncertain',
  }));
  expect(() => read(command)).toThrowError('Durable workspace custody state is invalid.');
});
