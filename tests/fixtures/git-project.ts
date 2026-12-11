import { afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../packages/storage/store.ts';
import { ProjectTools } from '../../packages/workspace/tools.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

type GitRepoFixtureOptions = { directory?: string; configureAutoCrlf?: boolean; gitExecutable?: string; quiet?: boolean };
type GitProjectFixtureOptions = GitRepoFixtureOptions & { files?: Record<string, string | Buffer>; commitMessage?: string; remote?: boolean; connectId?: string; beforeClose?: () => void | Promise<void> };

export async function gitRepoFixture(prefix: string, options: GitRepoFixtureOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), prefix)), path = join(root, options.directory ?? 'source');
  await mkdir(path);
  const executable = options.gitExecutable ?? 'git';
  const git = (...args: string[]) => execFileSync(executable, ['-C', path, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  git('init', ...(options.quiet ? ['-q'] : []));
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  if (options.configureAutoCrlf) git('config', 'core.autocrlf', 'false');
  cleanup.push(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  return { root, path, git };
}

export async function prepareGitProjectMainThread(store: Store, tools: ProjectTools, projectId: string) {
  const thread = {
    id: 'main', title: 'Main', projectId, projectName: 'Fixture', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    status: 'ready' as const, epoch: 0, runId: null, modelId: null, sessionPath: null, kind: 'main' as const,
  };
  store.internal('fixture', null, () => store.put('thread', thread.id, thread.id, thread));
  await tools.prepareWorkspace(thread);
  return thread;
}

export async function gitProjectFixture(prefix: string, options: GitProjectFixtureOptions = {}) {
  const { root, path, git } = await gitRepoFixture(prefix, options);
  for (const [name, content] of Object.entries(options.files ?? { 'one.txt': 'one\n' })) await writeFile(join(path, name), content);
  git('add', '.');
  git('commit', options.quiet ? '-qm' : '-m', options.commitMessage ?? 'Initial');
  if (options.remote) git('remote', 'add', 'origin', 'https://github.com/example/fixture.git');
  const executable = options.gitExecutable ?? 'git';
  const store = new Store(join(root, 'data')), tools = new ProjectTools(store, options.gitExecutable ? { git: executable } : undefined);
  cleanup.push(async () => {
    await options.beforeClose?.();
    await tools.dispose();
    store.close();
  });
  const connected = await tools.connect({ id: options.connectId ?? randomUUID(), type: 'workspace.project.connect', payload: { name: 'Fixture', path } });
  const projectId = (connected.result as { projects: { id: string }[] }).projects[0]!.id;
  return { root, path, git, store, tools, projectId };
}
