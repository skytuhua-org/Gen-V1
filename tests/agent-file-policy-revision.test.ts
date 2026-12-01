import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('node-pty', () => ({ spawn: () => { throw new Error('node-pty is unavailable in tests'); } }));
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../packages/storage/store.ts';
import { Service } from '../packages/core/service.ts';
import { saveAgentFilePolicy } from '../packages/core/agent-file-policy-store.ts';
import { withApprovedProjectContext } from '../packages/core/approved-project-context.ts';
import { ProjectTools } from '../packages/workspace/tools.ts';
import { ProjectSearch } from '../packages/workspace/project-search.ts';
import { FILE_POLICY_DENIED } from '../packages/contracts/agent-file-policy.ts';
import { withPathGuard, withResourceGrant } from '../packages/core/file-access.ts';
import { resolveGrant } from '../packages/core/security.ts';
import type { ResourceGrant, RuntimeAdapter, StartRun, Thread } from '../packages/contracts/index.ts';

vi.mock('../packages/core/file-access.ts', async original => ({
	...await original<typeof import('../packages/core/file-access.ts')>(),
	withPathGuard: vi.fn<typeof withPathGuard>(async (_paths, signal, action) => { signal.throwIfAborted(); return action([]); }),
	withResourceGrant: vi.fn<typeof withResourceGrant>(async (grant, dataDir, relativePath, write, signal, action) => {
		signal.throwIfAborted();
		return action(await resolveGrant(grant, relativePath, write, dataDir));
	}),
}));

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
const runtime: RuntimeAdapter = { configure() {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };

async function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'harness-file-policy-revision-'));
	const project = join(root, 'project');
	mkdirSync(join(project, 'src'), { recursive: true });
	writeFileSync(join(project, 'src', 'app.ts'), 'needle');
	writeFileSync(join(project, 'AGENTS.md'), 'Follow the repo rules.\n');
	const store = new Store(join(root, 'data'));
	const service = new Service(store, runtime);
	cleanup.push(async () => { await service.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); });
	return { root, project, store, service };
}

describe('agent file policy revision boundaries', () => {
	it.each([
		{ label: 'global', scope: () => 'global' },
		{ label: 'project', scope: (projectId: string) => `project:${projectId}` },
	])('invalidates a retained project-search cursor when $label file policy changes', async ({ scope }) => {
		const { root, store } = await fixture();
		const repo = join(root, 'search-repo');
		mkdirSync(join(repo, 'src'), { recursive: true });
		writeFileSync(join(repo, 'src', 'a.txt'), 'needle');
		writeFileSync(join(repo, 'src', 'b.txt'), 'needle');
		const projects = new ProjectTools(store);
		const receipt = await projects.connect({ id: 'search-revision-connect', type: 'workspace.project.connect', payload: { name: 'Search', path: repo } });
		const projectId = (receipt.result as { projects: { id: string }[] }).projects[0]!.id;
		const search = new ProjectSearch(projects);
		cleanup.push(async () => { search.dispose(); await projects.dispose(); });
		const first = await search.search(projectId, { q: 'needle', limit: 1 });
		expect(first.matches).toHaveLength(1);
		expect(first.nextCursor).toBeTruthy();
		await expect(search.search(projectId, { q: 'needle', limit: 1, cursor: first.nextCursor! })).resolves.toMatchObject({ matches: [expect.objectContaining({ path: 'src/b.txt' })] });
		saveAgentFilePolicy(store, scope(projectId), 0, 'src/**');
		await expect(search.search(projectId, { q: 'needle', limit: 1, cursor: first.nextCursor! })).rejects.toMatchObject({ code: 'INVALID_CURSOR' });
	});

	it('invalidates approved project instructions when file policy changes before dispatch', async () => {
		const { project, store } = await fixture();
		const info = statSync(project, { bigint: true });
		const input: StartRun = { threadId: 'policy-revision-thread', runId: 'run', epoch: 1, modelId: 'test/model', accountId: null, prompt: 'Read the project', inputId: 'input', sessionPath: null, resources: [] };
		const grant: ResourceGrant = { id: 'project-grant', threadId: input.threadId, kind: 'project', path: project, label: 'Project', writable: false, createdAt: '', identity: { dev: String(info.dev), ino: String(info.ino) } };
		input.resources = [grant];
		store.internal('fixture', input.threadId, () => {
			store.put('thread', input.threadId, input.threadId, { id: input.threadId, title: 'Fixture', status: 'working', ...input });
			store.put('resource', grant.id, grant.threadId, grant);
		});
		await expect(withApprovedProjectContext(store, input, new AbortController().signal, async (_context, assertCurrent) => {
			saveAgentFilePolicy(store, 'global', 0, 'AGENTS.md');
			assertCurrent();
		})).rejects.toMatchObject({ code: 'STALE_REQUEST_CONTEXT' });
	});

	it('rechecks file policy before returning a held resource action result', async () => {
		const { project, store, service } = await fixture();
		const thread = (await service.command({ id: 'policy-revision-resource-thread', type: 'thread.create', payload: {} })).result as Thread;
		const grant = (await service.command({ id: 'policy-revision-resource-grant', type: 'resource.grant', threadId: thread.id, payload: { path: project, kind: 'project' } })).result as ResourceGrant;
		const domain = (service as unknown as { context: (threadId: string) => { withResource?: <T>(id: string, path: string | undefined, write: boolean, action: (path: string) => Promise<T>) => Promise<T> } }).context(thread.id);
		await expect(domain.withResource!(grant.id, 'src/app.ts', false, async () => {
			saveAgentFilePolicy(store, 'global', 0, 'src/**');
			return 'held payload';
		})).rejects.toMatchObject({ code: FILE_POLICY_DENIED });
	});
});
