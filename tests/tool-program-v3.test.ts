import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, digest } from '../packages/storage/store.ts';
import { ToolAuthority, buildToolRegistry } from '../packages/core/tool-authority.ts';
import { ToolEffectLedger, createToolEffectFlags } from '../packages/core/tool-effects.ts';
import { ToolDisclosure } from '../packages/core/tool-disclosure.ts';
import { PrivateToolResults } from '../packages/core/tool-results.ts';
import { ToolPrograms } from '../packages/core/tool-programs.ts';
import { ToolProgramHost } from '../packages/core/tool-program-host.ts';
import { testEffectAuthenticator } from './fixtures/effect-authenticator.ts';
import { registeredCapabilityFlags } from '../packages/core/capability-flags.ts';
import {
  DEFAULT_PROGRAM_LIMITS, toolProgramV1Schema, nestedCallV1Schema,
  programJournalV1Schema, pythonKernelV1Schema, programLimitsSchema,
} from '../packages/contracts/tool-program.ts';
import type { ProgramExecutionRequest, ProgramExecutor } from '../packages/contracts/tool-program.ts';
import { HarnessError, type ResourceGrant } from '../packages/contracts/index.ts';
import { TOOL_RESULT_LIMITS } from '../packages/contracts/tool-results.ts';
import { PythonKernels } from '../packages/core/python-kernels.ts';

const owner = { threadId: 'thread', runId: 'run', epoch: 1, projectId: 'project', workspaceId: 'workspace', accountBinding: 'account' };
const hash = 'a'.repeat(64);

describe('M12 protocol contracts before executor installation', () => {
  it('bounds every program budget and rejects ambient capability fields', () => {
    expect(DEFAULT_PROGRAM_LIMITS).toEqual({ deadlineMs: 30_000, maxCalls: 64, maxConcurrentCalls: 4, maxOutputBytes: 262_144, memoryBytes: 134_217_728 });
    for (const [key, value] of Object.entries(DEFAULT_PROGRAM_LIMITS)) {
      expect(programLimitsSchema.safeParse({ ...DEFAULT_PROGRAM_LIMITS, [key]: value + 1 }).success).toBe(false);
    }
    expect(programLimitsSchema.safeParse({ ...DEFAULT_PROGRAM_LIMITS, credentials: {} }).success).toBe(false);
  });

  it('requires durable owner, digests and state on programs and calls', () => {
    const program = { version: 1, programId: 'program', owner, language: 'JAVASCRIPT', sourceDigest: hash,
      runtimeFingerprint: hash, toolRegistryDigest: hash, allowedTools: ['repository_read'], inputRefs: [],
      limits: DEFAULT_PROGRAM_LIMITS, state: 'PREPARED', resultRef: null, createdAt: 1, startedAt: null,
      deadlineAt: null, elapsedMs: 0, nestedCallCount: 0, error: null };
    expect(toolProgramV1Schema.parse(program)).toEqual(program);
    expect(toolProgramV1Schema.safeParse({ ...program, owner: { threadId: 'thread' } }).success).toBe(false);
    expect(toolProgramV1Schema.safeParse({ ...program, allowedTools: ['repository_read', 'repository_read'] }).success).toBe(false);
    expect(nestedCallV1Schema.parse({ version: 1, parentProgramId: 'program', stableCallKey: 'call:0',
      invocationId: 'invocation', owner, toolName: 'repository_read', definitionDigest: hash,
      argumentsCommitment: hash, resultRef: null, effectClass: 'READ_RETRYABLE', state: 'PREPARED', error: null })).toBeTruthy();
    expect(nestedCallV1Schema.safeParse({ effectClass: 'NONREPLAYABLE' }).success).toBe(false);
  });

  it('requires deterministic journal start data and an explicit kernel generation', () => {
    expect(programJournalV1Schema.parse({ version: 1, programId: 'program', sourceDigest: hash,
      runtimeFingerprint: hash, toolRegistryDigest: hash, startSeed: hash, startClock: 1000,
      deadlineAt: 31_000, issuedCallKeys: [], committedIssuedCount: 0, deliveries: [] })).toBeTruthy();
    expect(pythonKernelV1Schema.safeParse({ kernelId: 'kernel', owner }).success).toBe(false);
  });
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
function syntheticExecutor(execute: (request: ProgramExecutionRequest) => Promise<unknown>): ProgramExecutor {
  return { proof: { backendId: 'synthetic-protocol-only', language: 'JAVASCRIPT', runtimeFingerprint: hash, platform: 'synthetic', isolation: 'WASM_NO_HOST_IMPORTS', memoryScope: 'SYNTHETIC_CONTRACT', memoryLimitBytes: 134_217_728, wholeExecutorMemoryLimitBytes: null, hardMemoryLimit: true, tested: true, evidenceRef: 'CORE fixture; not platform proof' }, execute, stop: async () => {} };
}
function fixture(executeRead: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>) {
  const dir = mkdtempSync(join(tmpdir(), 'm12-program-')), store = new Store(dir);
  let current = { ...owner };
  const authority = new ToolAuthority(buildToolRegistry());
  const disclosure = new ToolDisclosure(store, authority, { currentOwner: () => current, eligibleTools: ['repository_read', 'repository_log', 'file_replace_prepare'] });
  disclosure.disclose(owner, ['repository_read']);
  const results = new PrivateToolResults(store, { currentOwner: () => current });
  const effects = new ToolEffectLedger(store, authority);
  const programs = new ToolPrograms(store, { authority, disclosure, results, effects, currentOwner: () => current,
    enabled: () => true, executeRead: (call, _owner, signal) => executeRead(call.name, call.args, signal) });
  cleanups.push(async () => { await programs.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { programs, store, results, effects, disclosure, setOwner: (next: typeof owner) => { current = next; } };
}
const prepare = (programs: ToolPrograms, executor: ProgramExecutor, extra = {}) => programs.prepare({ owner, language: 'JAVASCRIPT', source: 'synthetic fixture', allowedTools: ['repository_read'], inputRefs: [], requestedAggregate: 'sum requested rows', ...extra }, executor);

describe('M12 non-replaying synthetic host protocol', () => {
  it('accounts retained result bytes without reparsing stored payload rows', async () => {
    const f = fixture(async () => null);
    await f.results.save({ owner, programId: 'program-payload-scan', status: 'SUCCEEDED', value: 'x'.repeat(256), grants: [] });
    const parse = vi.spyOn(JSON, 'parse');
    await expect(f.results.save({ owner, programId: 'program-payload-scan', status: 'SUCCEEDED', value: 1, grants: [] })).resolves.toMatch(/^result_/);
    expect(parse.mock.calls.some(([text]) => typeof text === 'string' && text.includes('"base64"'))).toBe(false);
  });

  it('registers exactly the three requested default-off flags', () => {
    const flags = registeredCapabilityFlags();
    expect(Object.fromEntries(Object.entries(flags).filter(([key]) => key.startsWith('tools.')))).toMatchObject({
      'tools.jsReadProgramV1': false, 'tools.durableReplayExperimentV1': false, 'tools.pythonKernelV1': false,
    });
  });

  it('carries source grant witnesses into later Python results on the same generation', async () => {
    const f = fixture(async () => null);
    const fileDir = mkdtempSync(join(tmpdir(), 'm12-grants-'));
    cleanups.push(() => rmSync(fileDir, { recursive: true, force: true }));
    const path = join(fileDir, 'fixture.json');
    writeFileSync(path, '1');
    const info = statSync(path, { bigint: true });
    const grant: ResourceGrant = { id: 'fixture-grant', threadId: owner.threadId, path, label: 'Fixture',
      kind: 'file', writable: false, createdAt: '', identity: { dev: String(info.dev), ino: String(info.ino) } };
    f.store.internal('fixture.grant', owner.threadId, () => f.store.put('resource', grant.id, owner.threadId, grant));
    const witnesses = await f.results.captureGrants(owner, [{ resourceId: grant.id }]);
    const inputRef = await f.results.save({ owner, programId: 'fixture-input', status: 'SUCCEEDED', value: 1, grants: witnesses });
    const execute = vi.fn(async () => 1);
    const fixtureExecutor = syntheticExecutor(execute);
    const executor: ProgramExecutor = { ...fixtureExecutor, proof: { ...fixtureExecutor.proof, language: 'PYTHON', isolation: 'M03_CONFINED_PROCESS' } };
    const kernels = new PythonKernels(f.store, f.programs, { currentOwner: () => owner, enabled: () => true });
    cleanups.unshift(() => kernels.close());
    const kernel = await kernels.create({ owner, interpreterDigest: hash, configurationDigest: hash,
      cwdIdentity: 'device:inode', toolRegistryDigest: hash, executionProfileDigest: hash }, () => executor);
    const cell = { source: 'result = 1', allowedTools: [], requestedAggregate: 'Fixture value' };

    const first = await kernels.cell(kernel.kernelId, owner, { ...cell, inputRefs: [inputRef] });
    const next = await kernels.cell(kernel.kernelId, owner, cell);
    expect(first.state).toBe('SUCCEEDED');
    expect(next.state).toBe('SUCCEEDED');
    expect((await f.results.read(owner, next.resultRef!, { programId: next.programId })).grants).toEqual(witnesses);

    const grantCheck = vi.spyOn(f.results, 'revalidateGrants')
      .mockRejectedValueOnce(new HarnessError('RESULT_ACCESS_DENIED', 'Fixture refusal'));
    try {
      const denied = await kernels.cell(kernel.kernelId, owner, cell);
      expect(denied).toMatchObject({ state: 'FAILED', resultRef: null, error: { code: 'RESULT_ACCESS_DENIED' } });
      expect(execute).toHaveBeenCalledTimes(2);
      expect(kernels.get(kernel.kernelId, owner)).toMatchObject({ state: 'RESET_REQUIRED', retainedState: false });
    } finally { grantCheck.mockRestore(); }

    const reset = await kernels.reset(kernel.kernelId, owner);
    expect(reset.generation).toBe(kernel.generation + 1);
    const afterReset = await kernels.cell(kernel.kernelId, owner, cell);
    expect((await f.results.read(owner, afterReset.resultRef!, { programId: afterReset.programId })).grants).toEqual([]);
  });

  it.each(['input', 'nested read', 'default read budget'] as const)('preserves the Python kernel when %s exceeds the retained grant budget before dispatch', async additional => {
    const f = fixture(async () => null);
    const grant: ResourceGrant = { id: 'fixture-directory', threadId: owner.threadId, path: tmpdir(),
      label: 'Synthetic project directory', kind: 'project', writable: false, createdAt: '', identity: { dev: '0', ino: '1' } };
    f.store.internal('fixture.grant', owner.threadId, () => f.store.put('resource', grant.id, owner.threadId, grant));
    const checkPaths = vi.spyOn(f.results, 'revalidateGrants').mockResolvedValue(undefined);
    const witness = (index: number) => ({ resourceId: grant.id, grantDigest: digest(grant), path: 'fixture-'+index });
    const count = additional === 'default read budget' ? TOOL_RESULT_LIMITS.maxGrants - DEFAULT_PROGRAM_LIMITS.maxCalls + 1 : TOOL_RESULT_LIMITS.maxGrants;
    const tracked = Array.from({ length: count }, (_, index) => witness(index));
    const base = await f.results.save({ owner, programId: 'fixture-base', status: 'SUCCEEDED', value: 1, grants: tracked });
    const extra = await f.results.save({ owner, programId: 'fixture-extra', status: 'SUCCEEDED', value: 1, grants: [witness(tracked.length)] });
    let retained = 0;
    const execute = vi.fn(async (request: ProgramExecutionRequest) => {
      if (request.source === 'retained = 42') retained = 42;
      return retained;
    });
    const stop = vi.fn(async () => { retained = 0; });
    const fixtureExecutor = syntheticExecutor(execute);
    const executor: ProgramExecutor = { ...fixtureExecutor, stop, proof: { ...fixtureExecutor.proof, language: 'PYTHON', isolation: 'M03_CONFINED_PROCESS' } };
    const kernels = new PythonKernels(f.store, f.programs, { currentOwner: () => owner, enabled: () => true });
    cleanups.unshift(() => kernels.close());
    const kernel = await kernels.create({ owner, interpreterDigest: hash, configurationDigest: hash,
      cwdIdentity: 'device:inode', toolRegistryDigest: hash, executionProfileDigest: hash }, () => executor);
    const cell = { source: 'retained = 42', allowedTools: [], requestedAggregate: 'Fixture value' };

    try {
      expect((await kernels.cell(kernel.kernelId, owner, { ...cell, inputRefs: [base] })).aggregate).toBe(42);
      expect((await kernels.cell(kernel.kernelId, owner, { ...cell, inputRefs: [base] })).aggregate).toBe(42);
      const additionalDependencies = additional === 'input'
        ? { inputRefs: [extra] }
        : { allowedTools: ['repository_read'], ...(additional === 'nested read' ? { limits: { maxCalls: 1, maxConcurrentCalls: 1 } } : {}) };
      const denied = await kernels.cell(kernel.kernelId, owner, { ...cell, ...additionalDependencies, source: 'result = retained' });
      expect(denied).toMatchObject({ state: 'FAILED', resultRef: null, error: { code: 'KERNEL_GRANT_LIMIT' } });
      expect(execute).toHaveBeenCalledTimes(2);
      expect(kernels.get(kernel.kernelId, owner)).toMatchObject({ generation: kernel.generation, state: 'READY', retainedState: true, activeProgramId: null, error: null });
      expect(stop).not.toHaveBeenCalled();
      const retry = await kernels.cell(kernel.kernelId, owner, { ...cell, source: 'result = retained' });
      expect(retry).toMatchObject({ state: 'SUCCEEDED', aggregate: 42 });
      expect((await f.results.read(owner, retry.resultRef!, { programId: retry.programId })).grants).toEqual(tracked);
      expect(execute).toHaveBeenCalledTimes(3);
    } finally { checkPaths.mockRestore(); }
  });

  it.each(['synchronous start', 'asynchronous execution'] as const)('invalidates the kernel for a grant-limit error from %s', async failure => {
    const f = fixture(async () => null);
    let retained = 0;
    const execute = vi.fn((request: ProgramExecutionRequest) => {
      if (request.source === 'retained = 42') { retained = 42; return Promise.resolve(retained); }
      retained = 99;
      const error = new HarnessError('KERNEL_GRANT_LIMIT', 'Synthetic executor failure, not a host preflight refusal');
      if (failure === 'synchronous start') throw error;
      return Promise.reject(error);
    });
    const stop = vi.fn(async () => { retained = 0; });
    const fixtureExecutor = syntheticExecutor(execute);
    const executor: ProgramExecutor = { ...fixtureExecutor, stop, proof: { ...fixtureExecutor.proof, language: 'PYTHON', isolation: 'M03_CONFINED_PROCESS' } };
    const kernels = new PythonKernels(f.store, f.programs, { currentOwner: () => owner, enabled: () => true });
    cleanups.unshift(() => kernels.close());
    const kernel = await kernels.create({ owner, interpreterDigest: hash, configurationDigest: hash,
      cwdIdentity: 'device:inode', toolRegistryDigest: hash, executionProfileDigest: hash }, () => executor);
    const cell = { source: 'retained = 42', allowedTools: [], requestedAggregate: 'Fixture value' };
    expect((await kernels.cell(kernel.kernelId, owner, cell)).aggregate).toBe(42);
    const failed = await kernels.cell(kernel.kernelId, owner, { ...cell, source: 'retained = 99; fail()' });
    expect(failed).toMatchObject({ state: 'FAILED', error: { code: 'KERNEL_GRANT_LIMIT' } });
    expect(kernels.get(kernel.kernelId, owner)).toMatchObject({ state: 'RESET_REQUIRED', retainedState: false });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(retained).toBe(0);
    await expect(kernels.cell(kernel.kernelId, owner, cell)).rejects.toMatchObject({ code: 'KERNEL_RESET_REQUIRED' });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('persists identity and M02 dispatch before the read and keeps bulk out of snapshots and events', async () => {
    let f: ReturnType<typeof fixture>;
    f = fixture(async () => {
      const nested = f.store.all<{ state: string; invocationId: string }>('nestedCall')[0]!;
      expect(nested.state).toBe('DISPATCHED');
      expect(f.effects.get(nested.invocationId)?.state).toBe('DISPATCHED');
      return { rows: [1, 2, 3], secretBulk: 'private material marker' };
    });
    const executor = syntheticExecutor(async request => {
      const delivery = await request.call('call:0', 'repository_read', {});
      await request.beforeDelivery!('call:0', 1);
      return { total: (delivery.value as { rows: number[] }).rows.reduce((sum, value) => sum + value, 0) };
    });
    const program = await prepare(f.programs, executor);
    const result = await f.programs.run(program.programId, owner, executor);
    expect(result.state).toBe('SUCCEEDED');
    expect(result.aggregate).toEqual({ total: 6 });
    expect(result.sourceRefs).toHaveLength(1);
    const nestedEffect = f.effects.get(`${program.programId}:call:0`)!;
    expect(nestedEffect.parentInvocationId).toBe(`${program.programId}:attempt:1`);
    expect(f.effects.get(nestedEffect.parentInvocationId!)).toMatchObject({ state: 'SUCCEEDED' });
    expect(result.usage.visibleBytes).toBe(Buffer.byteLength(JSON.stringify(result)));
    expect(JSON.stringify(f.store.snapshot())).not.toContain('private material marker');
    expect(JSON.stringify(f.store.eventsAfter(0))).not.toContain('private material marker');
    expect(JSON.stringify(f.store.all('toolEffect'))).not.toContain('private material marker');
    const journal = f.store.get<{ committedIssuedCount: number; deliveries: unknown[] }>('programJournal', program.programId)!;
    expect(journal.committedIssuedCount).toBe(1);
    expect(journal.deliveries).toHaveLength(1);
  });

  it.each(['repository_log', 'file_replace_prepare', 'unregistered'])('denies %s before an executor dispatch', async name => {
    let calls = 0;
    const f = fixture(async () => { calls++; return 1; });
    const executor = syntheticExecutor(async request => (await request.call('call:0', name, {})).value);
    const program = await prepare(f.programs, executor);
    const result = await f.programs.run(program.programId, owner, executor);
    expect(result.state).toBe('FAILED');
    expect(calls).toBe(0);
  });

  it('denies account drift after preparation and before any read', async () => {
    let calls = 0;
    const f = fixture(async () => { calls++; return 1; });
    const executor = syntheticExecutor(async request => (await request.call('call:0', 'repository_read', {})).value);
    const program = await prepare(f.programs, executor);
    f.setOwner({ ...owner, accountBinding: 'another' });
    await expect(f.programs.run(program.programId, owner, executor)).rejects.toMatchObject({ code: 'PROGRAM_OWNER_REVOKED' });
    expect(calls).toBe(0);
  });

  it('bounds admitted concurrency and call count before dispatch', async () => {
    let active = 0, maximum = 0, calls = 0;
    const f = fixture(async () => { active++; calls++; maximum = Math.max(maximum, active); await new Promise(resolve => setTimeout(resolve, 2)); active--; return 1; });
    const executor = syntheticExecutor(async request => {
      const values = await Promise.all(Array.from({ length: 64 }, (_, i) => request.call(`call:${i}`, 'repository_read', { i })));
      for (let i = 0; i < values.length; i++) await request.beforeDelivery!(`call:${i}`, 64);
      await request.call('call:64', 'repository_read', {});
      return 0;
    });
    const program = await prepare(f.programs, executor);
    const result = await f.programs.run(program.programId, owner, executor);
    expect(result.state).toBe('FAILED');
    expect(result.error?.code).toBe('CALL_LIMIT');
    expect(calls).toBe(64);
    expect(maximum).toBe(4);
  });

  it.each([undefined, null, false, 0, new Error('ordinary source error')])('retains a rejected source as failed even when its thrown value is %s', async failure => {
    const f = fixture(async () => { throw failure; });
    const executor = syntheticExecutor(async request => {
      await request.call('call:0', 'repository_read', {}).catch(() => {});
      await request.beforeDelivery!('call:0', 1);
      return { summary: 'a caught rejection is still a source failure' };
    });
    const program = await prepare(f.programs, executor);
    const result = await f.programs.run(program.programId, owner, executor);
    expect(result.state).toBe('FAILED');
    expect(result.aggregate).toBeUndefined();
    expect(f.store.get('nestedCall', `${program.programId}:call:0`)).toMatchObject({ state: 'FAILED' });
    expect(f.effects.get(`${program.programId}:call:0`)).toMatchObject({ state: 'FAILED' });
    expect(result.sourceRefs).toHaveLength(1);
    expect(await f.results.read(owner, result.sourceRefs[0]!, { programId: program.programId })).toMatchObject({ status: 'FAILED' });
  });

  it('preserves a source failure even if a script catches it and returns an aggregate', async () => {
    const f = fixture(async () => { throw new Error('original private source failure'); });
    const executor = syntheticExecutor(async request => { await request.call('call:0', 'repository_read', {}).catch(() => {}); return { summary: 'done' }; });
    const program = await prepare(f.programs, executor);
    const result = await f.programs.run(program.programId, owner, executor);
    expect(result.state).toBe('FAILED');
    expect(result.error?.code).toBe('NESTED_TOOL_FAILED');
    expect(result.sourceRefs).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('original private source failure');
  });

  it('rejects oversized visible aggregates and cancellation fences queued reads', async () => {
    const f = fixture(async () => 1);
    const executor = syntheticExecutor(async () => 'x'.repeat(262_145));
    const program = await prepare(f.programs, executor);
    const result = await f.programs.run(program.programId, owner, executor);
    expect(result.error?.code).toBe('OUTPUT_LIMIT');
    const waiting = syntheticExecutor(request => new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })));
    const pending = await prepare(f.programs, waiting);
    const run = f.programs.run(pending.programId, owner, waiting);
    await f.programs.cancel(pending.programId, owner);
    expect((await run).state).toBe('CANCELLED');
  });

  it('admits only one owned program at a time so parallel tool envelopes cannot multiply the read budget', async () => {
    const f = fixture(async () => 1);
    let started!: () => void;
    const began = new Promise<void>(resolve => { started = resolve; });
    const executor = syntheticExecutor(request => { started(); return new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })); });
    const another = syntheticExecutor(async () => 1);
    const first = await prepare(f.programs, executor), second = await prepare(f.programs, another);
    const run = f.programs.run(first.programId, owner, executor); await began;
    try { await expect(f.programs.run(second.programId, owner, another)).rejects.toMatchObject({ code: 'PROGRAM_BUSY' }); }
    finally { await f.programs.cancel(first.programId, owner); await run; await f.programs.cancel(second.programId, owner); }
  });

  it('bounds failure envelopes and references after exhausting a small visible budget', async () => {
    const f = fixture(async () => 1);
    const executor = syntheticExecutor(async request => {
      for (let index = 0; index < 64; index++) {
        await request.call(`call:${index}`, 'repository_read', { index });
        await request.beforeDelivery!(`call:${index}`, index + 1);
      }
      await request.call('call:64', 'repository_read', {});
      return null;
    });
    const program = await prepare(f.programs, executor, { limits: { maxOutputBytes: 2048 } });
    const result = await f.programs.run(program.programId, owner, executor);
    expect(result).toMatchObject({ state: 'FAILED', error: { code: 'CALL_LIMIT' } });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(2048);
    expect(result.usage.visibleBytes).toBe(Buffer.byteLength(JSON.stringify(result)));
    expect(result.sourceRefs.length + (result.sourceRefsOmitted ?? 0)).toBe(64);
    expect(f.programs.inspect(program.programId, owner).sourceRefs).toHaveLength(64);
  });

  it.each([{ error: 'explicit source failure' }, { ok: false }, { success: false }])('retains explicitly unsuccessful source outcomes as failures: %j', async value => {
    const f = fixture(async () => value);
    const executor = syntheticExecutor(async request => {
      await request.call('call:0', 'repository_read', {}).catch(() => {});
      await request.beforeDelivery!('call:0', 1);
      return 'claimed success';
    });
    const program = await prepare(f.programs, executor);
    const result = await f.programs.run(program.programId, owner, executor);
    expect(result).toMatchObject({ state: 'FAILED', error: { code: 'NESTED_TOOL_FAILED' } });
    expect(result).not.toHaveProperty('aggregate');
    expect(await f.results.read(owner, result.sourceRefs[0]!, { programId: program.programId })).toMatchObject({ status: 'FAILED' });
  });
});


describe('M12 durable stored-state validation', () => {
  it('fails closed before exact dispatch dedupe uses a malformed program request', async () => {
    const f = fixture(async () => 1), executor = syntheticExecutor(async () => 1);
    const effects = new ToolEffectLedger(f.store, new ToolAuthority(buildToolRegistry()), createToolEffectFlags({ 'audit.effectsV1': true, 'security.authorityV1': true }), testEffectAuthenticator());
    const host = new ToolProgramHost(f.store, { authority: new ToolAuthority(buildToolRegistry()), effects, currentOwner: () => owner, retainedOwner: () => {}, executeRead: (_call, _owner, _signal) => Promise.resolve(null) }, { flags: { 'tools.jsReadProgramV1': true }, javascript: executor });
    cleanups.unshift(async () => host.close());
    const call = { name: 'tool_program', args: { commandId: 'malformed-dedupe', source: 'return 1', allowedTools: [], requestedAggregate: 'one' } };
    await host.tool(call, owner);
    const key = digest({ owner, commandId: 'malformed-dedupe' }), row = f.store.get<Record<string, unknown>>('toolProgramRequest', key)!;
    f.store.internal('fixture.bad-program-request', owner.threadId, () => f.store.put('toolProgramRequest', key, owner.threadId, { ...row, state: 'bogus' }));
    await expect(host.tool(call, owner)).rejects.toMatchObject({ code: 'PROGRAM_STORE_INVALID' });
  });

  it('fails closed before replaying a malformed or custody-inconsistent program row', async () => {
    const f = fixture(async () => 1), executor = syntheticExecutor(async () => 1);
    const prepared = await prepare(f.programs, executor);
    const row = f.store.get<Record<string, unknown>>('toolProgram', prepared.programId)!;
    f.store.internal('fixture.bad-program', owner.threadId, () => f.store.put('toolProgram', prepared.programId, owner.threadId, { ...row, state: 'bogus' }));
    await expect(f.programs.run(prepared.programId, owner, executor)).rejects.toMatchObject({ code: 'PROGRAM_STORE_INVALID' });
    f.store.internal('fixture.restore-program', owner.threadId, () => f.store.put('toolProgram', prepared.programId, owner.threadId, row));

    const g = fixture(async () => 1), second = await prepare(g.programs, executor);
    const valid = g.store.get<Record<string, unknown>>('toolProgram', second.programId)!;
    g.store.internal('fixture.bad-program-custody', null, () => g.store.put('toolProgram', second.programId, null, valid));
    expect(() => g.programs.inspect(second.programId, owner)).toThrowError(expect.objectContaining({ code: 'PROGRAM_STORE_INVALID' }));
    g.store.internal('fixture.restore-program', owner.threadId, () => g.store.put('toolProgram', second.programId, owner.threadId, valid));
  });
});
