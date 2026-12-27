import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { AgentJobSchema } from '../packages/contracts/planning.ts';
import { contextResultReadArgs } from '../packages/core/context-result-tool.ts';
import { openContextResultCustody } from '../packages/core/context-result-custody.ts';
import { EnvironmentSettings } from '../packages/core/environment-settings.ts';

const maximum = Number.MAX_SAFE_INTEGER;
const unsafe = maximum + 2; // MAX_SAFE_INTEGER + 1 rounds back to MAX_SAFE_INTEGER.
const sha = 'a'.repeat(64);
const stamp = '2026-01-01T00:00:00.000Z';
const roots: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 5 })));
});

describe('service numeric evidence boundaries', () => {
  it('requires exactly representable planning revisions', () => {
    const job = {
      id: 'job', commandId: 'command', taskId: 'task', name: 'Job', task: 'Do the task', status: 'completed',
      requirements: [], completedRequirementIds: [], reportedPercent: null,
      evidence: [{ id: 'evidence', revision: maximum }], createdAt: stamp, updatedAt: stamp,
    };
    expect(AgentJobSchema.safeParse(job).success).toBe(true);
    expect(AgentJobSchema.safeParse({ ...job, evidence: [{ id: 'evidence', revision: unsafe }] }).success).toBe(false);
  });

  it('requires exactly representable retained-result ranges', () => {
    const handle = '00000000-0000-4000-8000-000000000000';
    expect(contextResultReadArgs.safeParse({ handle, offset: maximum, length: 1 }).success).toBe(true);
    expect(contextResultReadArgs.safeParse({ handle, offset: unsafe, length: 1 }).success).toBe(false);
  });

  it('rejects unsafe durable environment revisions', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-service-numeric-'));
    roots.push(root);
    await mkdir(join(root, 'environment'));
    await writeFile(join(root, 'environment', 'values.json'), JSON.stringify({ version: 1, revision: unsafe, entries: [] }));
    const codec = { protect: async (value: string) => value, unprotect: async (value: string) => value };
    await expect(new EnvironmentSettings(root, codec).read()).rejects.toMatchObject({ code: 'ENVIRONMENT_UNAVAILABLE' });
  });

  it('rejects unsafe environment base revisions at input validation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gen-service-numeric-'));
    roots.push(root);
    const codec = { protect: async (value: string) => value, unprotect: async (value: string) => value };
    const settings = new EnvironmentSettings(root, codec);
    await expect(settings.save({ scope: 'device', name: 'EXAMPLE_KEY', value: 'value', secret: false, baseRevision: unsafe })).rejects.toBeInstanceOf(ZodError);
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
});
