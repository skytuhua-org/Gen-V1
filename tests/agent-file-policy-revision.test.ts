import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('node-pty', () => ({ spawn: () => { throw new Error('node-pty is unavailable in tests'); } }));
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveAgentFilePolicy } from '../packages/core/agent-file-policy-store.ts';
import { withApprovedProjectContext } from '../packages/core/approved-project-context.ts';
import { FILE_POLICY_DENIED } from '../packages/contracts/agent-file-policy.ts';
import { withPathGuard, withResourceGrant } from '../packages/core/file-access.ts';
import { resolveGrant } from '../packages/core/security.ts';
import type { ResourceGrant, RuntimeAdapter, StartRun, Thread } from '../packages/contracts/index.ts';
import { serviceTestFixture } from './fixtures/server-test-app.ts';
import {testRuntimeAdapter} from './fixtures/synthetic-runtime.ts';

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
const runtime: RuntimeAdapter = testRuntimeAdapter();

async function fixture() {
	const { root, store, service } = serviceTestFixture('harness-file-policy-revision-', { runtime, storePath: root => join(root, 'data'), removeRoot: true, cleanup });
	const project = join(root, 'project');
	mkdirSync(join(project, 'src'), { recursive: true });
	writeFileSync(join(project, 'src', 'app.ts'), 'needle');
	writeFileSync(join(project, 'AGENTS.md'), 'Follow the repo rules.\n');
	return { root, project, store, service };
}

describe('agent file policy revision boundaries', () => {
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
