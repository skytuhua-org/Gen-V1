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

type GitProjectFixtureOptions = { directory?: string; files?: Record<string, string | Buffer>; commitMessage?: string; remote?: boolean; configureAutoCrlf?: boolean; connectId?: string; gitExecutable?: string; quiet?: boolean; beforeClose?: () => void | Promise<void> };

export async function gitProjectFixture(prefix: string, options: GitProjectFixtureOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), prefix)), path = join(root, options.directory ?? 'source');
  await mkdir(path);
  const executable = options.gitExecutable ?? 'git';
  const git = (...args: string[]) => execFileSync(executable, ['-C', path, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  git('init', ...(options.quiet ? ['-q'] : []));
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  if (options.configureAutoCrlf) git('config', 'core.autocrlf', 'false');
  for (const [name, content] of Object.entries(options.files ?? { 'one.txt': 'one\n' })) await writeFile(join(path, name), content);
  git('add', '.');
  git('commit', options.quiet ? '-qm' : '-m', options.commitMessage ?? 'Initial');
  if (options.remote) git('remote', 'add', 'origin', 'https://github.com/example/fixture.git');
  const store = new Store(join(root, 'data')), tools = new ProjectTools(store, options.gitExecutable ? { git: executable } : undefined);
  cleanup.push(async () => {
    await options.beforeClose?.();
    await tools.dispose();
    store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const connected = await tools.connect({ id: options.connectId ?? randomUUID(), type: 'workspace.project.connect', payload: { name: 'Fixture', path } });
  const projectId = (connected.result as { projects: { id: string }[] }).projects[0]!.id;
  return { root, path, git, store, tools, projectId };
}
