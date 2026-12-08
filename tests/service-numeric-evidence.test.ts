import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { agentSummarySchema } from '../packages/contracts/agent-inventory.ts';
import { AgentJobSchema } from '../packages/contracts/planning.ts';
import { publishOperationV1Schema } from '../packages/contracts/workspace-publish.ts';
import { contextResultReadArgs } from '../packages/core/context-result-tool.ts';
import { openContextResultCustody } from '../packages/core/context-result-custody.ts';
import { EnvironmentSettings } from '../packages/core/environment-settings.ts';
import { SplitWorkspaceRepository } from '../packages/core/split-workspace.ts';
import { Store, digest } from '../packages/storage/store.ts';
import { ToolAuthority, buildToolRegistry } from '../packages/core/tool-authority.ts';
import { ToolEffectLedger, createToolEffectFlags } from '../packages/core/tool-effects.ts';
import { ToolProgramHost } from '../packages/core/tool-program-host.ts';
import { programArguments, programResultArguments } from '../packages/core/tool-program-tools.ts';
import { windowsAccessRightsSchema } from '../packages/core/windows-appcontainer-approval-host.ts';
import { PullComparisonSchema, RemoteComparisonSchema } from '../packages/workspace/code-review.ts';
import { testEffectAuthenticator } from './fixtures/effect-authenticator.ts';
import { openToolProgramFixture, syntheticToolProgramExecutor, toolProgramTestOwner as owner } from './fixtures/tool-program-fixture.ts';

const maximum = Number.MAX_SAFE_INTEGER;
const unsafe = maximum + 2; // MAX_SAFE_INTEGER + 1 rounds back to MAX_SAFE_INTEGER.
const sha = 'a'.repeat(64);
const oid = 'b'.repeat(40);
const stamp = '2026-01-01T00:00:00.000Z';
const roots: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 5 })));
});

describe('service numeric evidence boundaries', () => {
  it('requires exactly representable inventory, planning and publish revisions', () => {
    const summary = {
      agentId: 'agent', parentId: null, rootId: 'agent', jobId: null, threadId: null,
      projectId: null, projectName: null, title: 'Agent', status: 'ready', modelId: null,
      currentAction: null, reportedPercent: null, createdAt: stamp, updatedAt: stamp, orderKey: '1',
      revision: maximum, archived: false, readOnly: false, metadata: 'thread',
    };
    expect(agentSummarySchema.safeParse(summary).success).toBe(true);
    expect(agentSummarySchema.safeParse({ ...summary, revision: unsafe }).success).toBe(false);

    const job = {
      id: 'job', commandId: 'command', taskId: 'task', name: 'Job', task: 'Do the task', status: 'completed',
      requirements: [], completedRequirementIds: [], reportedPercent: null,
      evidence: [{ id: 'evidence', revision: maximum }], createdAt: stamp, updatedAt: stamp,
    };
    expect(AgentJobSchema.safeParse(job).success).toBe(true);
    expect(AgentJobSchema.safeParse({ ...job, evidence: [{ id: 'evidence', revision: unsafe }] }).success).toBe(false);

    const operation = {
      id: 'publish-operation', owner: { projectId: 'project', threadId: 'thread' }, createdAt: stamp,
      request: {
        id: 'request', threadId: 'thread', head: oid, revision: sha, selectedPaths: ['file.txt'],
        commitMessage: 'Commit reviewed files', title: 'Reviewed change', body: '', base: 'main',
      },
      steps: {
        commit: { state: 'not-started' }, push: { state: 'not-started' },
        pr: { state: 'not-started' }, link: { state: 'not-started' },
      },
      result: { url: 'https://github.com/owner/repo/pull/1', number: maximum, head: oid, repo: 'owner/repo' },
    };
    expect(publishOperationV1Schema.safeParse(operation).success).toBe(true);
    expect(publishOperationV1Schema.safeParse({ ...operation, result: { ...operation.result, number: unsafe } }).success).toBe(false);
  });

  it('requires exactly representable retained-result and program-result ranges', () => {
    const handle = '00000000-0000-4000-8000-000000000000';
    expect(contextResultReadArgs.safeParse({ handle, offset: maximum, length: 1 }).success).toBe(true);
    expect(contextResultReadArgs.safeParse({ handle, offset: unsafe, length: 1 }).success).toBe(false);
    expect(programResultArguments.safeParse({ programId: 'program', resultRef: 'result', offset: maximum }).success).toBe(true);
    expect(programResultArguments.safeParse({ programId: 'program', resultRef: 'result', offset: unsafe }).success).toBe(false);
  });

  it('requires exactly representable pull-request numeric evidence', () => {
    const comparison = {
      id: 'comparison', number: maximum, title: 'Comparison', url: 'https://github.com/owner/repo/pull/1',
      baseRefOid: oid, headRefOid: oid, baseRefName: 'main', headRefName: 'branch', statusCheckRollup: null,
    };
    expect(PullComparisonSchema.safeParse(comparison).success).toBe(true);
    expect(PullComparisonSchema.safeParse({ ...comparison, number: unsafe }).success).toBe(false);

    const remote = {
      base_commit: { sha: oid }, merge_base_commit: { sha: oid },
      files: [{ sha: oid, filename: 'file.txt', status: 'modified', additions: maximum, deletions: maximum }],
    };
    expect(RemoteComparisonSchema.safeParse(remote).success).toBe(true);
    expect(RemoteComparisonSchema.safeParse({ ...remote, files: [{ ...remote.files[0], additions: unsafe }] }).success).toBe(false);
    expect(RemoteComparisonSchema.safeParse({ ...remote, files: [{ ...remote.files[0], deletions: unsafe }] }).success).toBe(false);
  });

  it('accepts both canonical Windows access-mask encodings but rejects wraparound evidence', () => {
    expect(windowsAccessRightsSchema.safeParse(-0x80000000).success).toBe(true);
    expect(windowsAccessRightsSchema.safeParse(0xffffffff).success).toBe(true);
    expect(windowsAccessRightsSchema.safeParse(-0x80000001).success).toBe(false);
    expect(windowsAccessRightsSchema.safeParse(0x100000000).success).toBe(false);
  });

  it('rejects unsafe durable environment revisions', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-service-numeric-'));
    roots.push(root);
    await mkdir(join(root, 'environment'));
    await writeFile(join(root, 'environment', 'values.json'), JSON.stringify({ version: 1, revision: unsafe, entries: [] }));
    const codec = { protect: async (value: string) => value, unprotect: async (value: string) => value };
    await expect(new EnvironmentSettings(root, codec).read()).rejects.toMatchObject({ code: 'ENVIRONMENT_UNAVAILABLE' });
  });

  it('rejects unsafe environment and split-workspace base revisions at input validation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-service-numeric-'));
    roots.push(root);
    const codec = { protect: async (value: string) => value, unprotect: async (value: string) => value };
    const settings = new EnvironmentSettings(root, codec);
    await expect(settings.save({ scope: 'device', name: 'EXAMPLE_KEY', value: 'value', secret: false, baseRevision: unsafe })).rejects.toBeInstanceOf(ZodError);

    const store = new Store(root);
    cleanups.push(() => store.close());
    const repository = new SplitWorkspaceRepository(store);
    expect(() => repository.command({
      id: 'unsafe-revision', type: 'split-workspace.pane.focus',
      payload: { workspaceId: 'workspace', baseRevision: unsafe, paneId: 'pane-main' },
    })).toThrow(ZodError);
  });

  it('rejects unsafe retained result expiry metadata before writing private bytes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-service-numeric-'));
    roots.push(root);
    const profile = join(root, 'profile');
    const storage = await openContextResultCustody(profile);
    const handle = '00000000-0000-4000-8000-000000000000';
    const record = {
      handle,
      owner: { threadId: 'thread', workspaceId: 'workspace', accountId: null },
      sourceInvocationId: 'invocation', digest: sha, bytes: 1, mediaType: 'text/plain',
      expiresAtMs: unsafe, operation: 'read-result-range' as const,
    };
    await expect(storage.put(handle, Buffer.from('x'), record)).rejects.toThrow();
  });

  it('rejects unsafe durable program usage evidence before replaying a request', async () => {
    const f = openToolProgramFixture(async () => 1, 'gen-service-program-', cleanup => cleanups.push(cleanup));
    const executor = syntheticToolProgramExecutor(async () => 1);
    const effects = new ToolEffectLedger(
      f.store,
      new ToolAuthority(buildToolRegistry()),
      createToolEffectFlags({ 'audit.effectsV1': true, 'security.authorityV1': true }),
      testEffectAuthenticator(),
    );
    const host = new ToolProgramHost(f.store, {
      authority: new ToolAuthority(buildToolRegistry()), effects, currentOwner: () => owner,
      retainedOwner: () => {}, executeRead: (_call, _owner, _signal) => Promise.resolve(null),
    }, { flags: { 'tools.jsReadProgramV1': true }, javascript: executor });
    cleanups.unshift(async () => host.close());

    const input = { commandId: 'replayed-program', source: 'return 1', allowedTools: [], requestedAggregate: 'one' };
    const args = programArguments.parse(input);
    const key = digest({ owner, commandId: input.commandId });
    const commitment = digest({ name: 'tool_program', args });
    const result = {
      programId: 'program', state: 'SUCCEEDED' as const, resultRef: null, sourceRefs: [], aggregate: 1, error: null,
      usage: { nestedCalls: 0, elapsedMs: unsafe, visibleBytes: 1 },
    };
    f.store.internal('fixture.unsafe-program-request', owner.threadId, () => {
      f.store.put('toolProgramRequest', key, owner.threadId, { owner, commitment, state: 'FINISHED', result });
    });
    await expect(host.tool({ name: 'tool_program', args: input }, owner)).rejects.toMatchObject({ code: 'PROGRAM_STORE_INVALID' });
  });
});
