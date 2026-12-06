import {afterEach, describe, expect, it, vi} from 'vitest';
import {mkdtempSync, mkdirSync, realpathSync, lstatSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../packages/storage/store.ts';
import type {ResourceGrant, RunContext, RuntimeAdapter, RuntimeCallbacks, StartRun, Thread} from '../packages/contracts/index.ts';
import type {AttemptUsageInputV1} from '../packages/contracts/token-efficiency.ts';
import {AgentWorkCoordinator, type AgentWorkChild, type AgentWorkSend} from '../packages/core/agent-work.ts';
import {agentResultJsonSchemaFor} from '../packages/contracts/agent-work.ts';
import {capabilityEnabled, __setCapabilityFlagForTests} from '../packages/core/capability-flags.ts';
import {createHermesService} from '../apps/server/hermes-service.ts';
import * as hermes from '../packages/runtime-hermes/index.ts';
import type {HermesClient} from '../packages/runtime-hermes/client.ts';
import {TaskAttemptEvidenceLog} from '../packages/runtime/request-metrics.ts';

// T02 reproduction for issue #2041: production wires AgentWorkCoordinator
// without a runtimeFactory (createHermesService never passes
// agentWorkRuntimeFactory), so dispatch falls back to a no-op child and
// still records the work RUNNING — a phantom running state with nothing
// behind it. An admission with no runtime must not become RUNNING; the
// failing spec below pins that boundary until T03 lands the repair.
// Positive control: an explicit runtime factory still reaches RUNNING.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  __setCapabilityFlagForTests('agents.workV1', undefined);
  __setCapabilityFlagForTests('context.compilerV1', undefined);
  for (const close of cleanups.splice(0).reverse()) await close();
});

class FakeChild implements AgentWorkChild {
  sent: AgentWorkSend[] = [];
  async send(input: AgentWorkSend) { this.sent.push(input); return {inputId: input.inputId, owner: input.owner, receiptId: `fake:${input.inputId}`, entered: true as const}; }
  async cancel() {}
  async dispose() {}
  supportsLiveSteer = false;
}

const outputSchema = {
  type: 'object',
  required: ['outcome', 'summary', 'evidenceRefs', 'requirementIds'],
  properties: {
    outcome: {enum: ['COMPLETED', 'INCOMPLETE', 'BLOCKED']},
    summary: {type: 'string'},
    evidenceRefs: {type: 'array'},
    requirementIds: {type: 'array'},
  },
};

function fixture(withRuntime: boolean) {
  const base = realpathSync(tmpdir()), directory = mkdtempSync(join(base, 'agent-work-dispatch-')), store = new Store(directory);
  __setCapabilityFlagForTests('agents.workV1', true as never);
  const child = new FakeChild();
  const coordinator = new AgentWorkCoordinator({
    store,
    assertRun: () => {},
    isEnabled: capabilityEnabled,
    resourceResolver: async () => ({handled: true}) as never,
    ...(withRuntime ? {runtimeFactory: () => child} : {}),
  });
  const parentThread: Thread = {id: 'parent-1', title: 'Parent', projectName: 'proj', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), status: 'working', epoch: 1, runId: 'run-1', modelId: 'test/model', sessionPath: null, accountId: 'acct-1', projectId: 'proj-1', workspaceId: 'ws-1'};
  const grant: ResourceGrant = {id: 'grant-0', threadId: parentThread.id, kind: 'project', path: 'C:/work/wt-0', label: 'g0', writable: true, createdAt: new Date().toISOString()};
  const projectRoot = join(directory, 'project'); mkdirSync(projectRoot);
  const projectInfo = lstatSync(projectRoot, {bigint: true}), projectIdentity = {dev: String(projectInfo.dev), ino: String(projectInfo.ino)};
  store.internal('fixture', parentThread.id, () => {
    store.put('thread', parentThread.id, parentThread.id, parentThread);
    store.put('resource', grant.id, parentThread.id, grant);
    store.put('workspaceProject', 'proj-1', null, {id: 'proj-1', name: 'proj', authority: {kind: 'local'}});
    store.put('workspaceProjectRoot', 'proj-1', null, {path: projectRoot, identity: projectIdentity});
    store.put('workspaceBinding', 'ws-1', parentThread.id, {id: 'ws-1', threadId: parentThread.id, projectId: 'proj-1', path: projectRoot, identity: projectIdentity});
  });
  cleanups.push(async () => {await coordinator.dispose(); store.close(); if (realpathSync(directory) !== resolve(directory) || !directory.startsWith(base + sep) || lstatSync(directory).isSymbolicLink()) throw Error('Unsafe fixture cleanup'); rmSync(directory, {recursive: true, force: true});});
  const ctx: RunContext = {threadId: parentThread.id, runId: 'run-1', epoch: 1};
  const admission = () => ({
    commandId: 'admit-' + randomUUID().slice(0, 8), workId: 'work-' + randomUUID().slice(0, 8),
    role: 'PLAN_READ', childThreadId: 'child-' + randomUUID().slice(0, 8), prompt: 'Read and report.',
    expectedOutputSchema: outputSchema, grantSubset: [grant.id], budget: {tokens: 100, ms: 5000},
  });
  return {store, coordinator, child, ctx, admission};
}

describe('AgentWorkV1 dispatch requires a real runtime', () => {
  it.each(['PLAN_READ', 'RESEARCH_READ'] as const)('production %s factory completes through the advertised Hermes result contract', async (role) => {
    const f = fixture(false);
    f.store.internal('fixture.model', f.ctx.threadId, () => {
      const parent = f.store.get<Thread>('thread', f.ctx.threadId)!;
      f.store.put('thread', parent.id, parent.id, {...parent, modelId: 'openai/model', accountId: null});
    });
    const sources: {options: ConstructorParameters<typeof HermesClient>[0]; start?: Record<string, unknown>}[] = [];
    const createRuntime = hermes.createHermesRuntime;
    // Only the external source process is synthetic. Production composition,
    // task runtime, captured tool gate, and coordinator result intake all run.
    vi.spyOn(hermes, 'createHermesRuntime').mockImplementationOnce(options => createRuntime(options, {
      createClient(sourceOptions) {
        const source: typeof sources[number] = {options: sourceOptions}; sources.push(source);
        return {
          async request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
            if (method === 'hello') return {protocolVersion: 1, engineClass: 'run_agent.AIAgent', sourceCommit: 'c627ec84664d43e0b18b95d9d86d8963747d56c7'} as T;
            if (method === 'agent.start') source.start = params;
            return {accepted: true} as T;
          },
          async dispose() {},
        };
      },
    }));
    const native: RuntimeAdapter = {configure() {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {}};
    const service = createHermesService(f.store, native);
    cleanups.push(() => service.dispose());
    const work = await service.agentWork.admit(f.ctx, {...f.admission(), role}, new AbortController().signal);
    const source = sources.find(item => item.start)!;
    const tools = source.start!.hostTools as {name: string; parameters: Record<string, unknown>}[];
    expect(tools.map(tool => tool.name)).toContain('agent_result');
    expect(tools.map(tool => tool.name)).not.toContain('task_finish');
    expect(source.start!.systemPrompt).toContain('agent_result');
    expect(tools.find(tool => tool.name === 'agent_result')?.parameters).toMatchObject({properties: {output: {allOf: [outputSchema, {required: expect.arrayContaining(['outcome', 'summary', 'evidenceRefs', 'requirementIds', ...(role === 'RESEARCH_READ' ? ['citationRefs'] : [])])}]}}, required: ['output']});
    const supplied = {...source.start!.ctx as Record<string, unknown>, phase: 'foreground'};
    await expect(source.options.onHostCall!({id: 'denied', name: 'task_finish', args: {}, ctx: supplied})).rejects.toMatchObject({code: 'HERMES_TOOL_DENIED'});
    const result = await source.options.onHostCall!({id: 'result', name: 'agent_result', args: {output: {outcome: 'COMPLETED', summary: 'Read complete', evidenceRefs: [], requirementIds: ['r1'], ...(role === 'RESEARCH_READ' ? {citationRefs: []} : {})}}, ctx: supplied});
    expect(result).toMatchObject({workId: work.workId, state: 'COMPLETED_REPORTED'});
    source.options.onEvent?.({event: 'settled', ctx: supplied, data: {}});
    expect(f.store.get<{state: string}>('agentWork', work.workId)?.state).toBe('COMPLETED_REPORTED');
    expect(service.agentWork.budgetLedger()).toMatchObject({reservedTokens: 0, completed: 1, failed: 0});
  });

  it('binds production follow-up entry and handling to exact native receipts', async () => {
    __setCapabilityFlagForTests('context.compilerV1', true);
    const f = fixture(false);
    f.store.internal('fixture.model', f.ctx.threadId, () => {
      const parent = f.store.get<Thread>('thread', f.ctx.threadId)!;
      f.store.put('thread', parent.id, parent.id, {...parent, modelId: 'openai/model', accountId: null});
    });
    const sources: {options: ConstructorParameters<typeof HermesClient>[0]; start?: Record<string, unknown>; followUp?: Record<string, unknown>}[] = [];
    const createRuntime = hermes.createHermesRuntime;
    vi.spyOn(hermes, 'createHermesRuntime').mockImplementationOnce(options => createRuntime(options, {
      createClient(sourceOptions) {
        const source: typeof sources[number] = {options: sourceOptions}; sources.push(source);
        return {
          async request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
            if (method === 'hello') return {protocolVersion: 1, engineClass: 'run_agent.AIAgent', sourceCommit: 'c627ec84664d43e0b18b95d9d86d8963747d56c7'} as T;
            if (method === 'agent.start') source.start = params;
            if (method === 'agent.followUp') source.followUp = params;
            return {accepted: true} as T;
          },
          async dispose() {},
        };
      },
    }));
    const native: RuntimeAdapter = {configure() {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {}};
    const service = createHermesService(f.store, native);
    cleanups.push(() => service.dispose());
    const migratedParent = f.store.get<Thread>('thread', f.ctx.threadId)!;
    const projectRoot = mkdtempSync(join(f.store.dataDir, 'project-root-'));
    const rootIdentity = lstatSync(projectRoot, {bigint: true});
    f.store.internal('fixture.projectRoot', f.ctx.threadId, () => {
      f.store.put('workspaceProject', migratedParent.projectId!, null, {id: migratedParent.projectId!, name: 'proj', rootPath: projectRoot, authority: {kind: 'local'}, createdAt: new Date().toISOString()});
      f.store.put('workspaceProjectRoot', migratedParent.projectId!, null, {path: projectRoot, identity: {dev: String(rootIdentity.dev), ino: String(rootIdentity.ino)}});
    });
    const spec = f.admission();
    const work = await service.agentWork.admit(f.ctx, spec, new AbortController().signal);
    const source = sources.find(item => item.start)!;
    await service.command({id: 'command-input-1', type: 'agentWork.input', threadId: f.ctx.threadId, payload: {inputId: 'in-prod', workId: work.workId, kind: 'FOLLOW_UP', text: 'continue after current', dedupeKey: 'dedupe-prod'}});
    await vi.waitFor(() => expect(source.followUp).toMatchObject({inputId: 'in-prod'}));
    await vi.waitFor(() => expect(service.agentWork.inbox.inspect('in-prod')).toMatchObject({delivery: 'ENTERED_RUNTIME'}));
    expect(service.agentWork.inbox.inspect('in-prod')!.delivery).not.toBe('HANDLED');
    const owners = (service as unknown as {inferenceOwners: Map<string, unknown>}).inferenceOwners;
    expect(owners.has(spec.childThreadId)).toBe(true);
    const supplied = {...source.start!.ctx as Record<string, unknown>, phase: 'foreground'};
    source.options.onEvent?.({event: 'settled', ctx: supplied, data: {}});
    await vi.waitFor(() => expect(owners.has(spec.childThreadId)).toBe(false));
    // The broker-level input.processing mapping is exercised in hermes-runtime tests;
    // this production-composition test pins the preceding adapter acknowledgment seam.
  });

  // Desired contract (issue #2041 OBJECTIVE): with no runtimeFactory there is
  // nothing to receive START; the work must never be recorded RUNNING. T03:
  // the coordinator refuses with RUNTIME_FAILURE and leaves a durable FAILED
  // record — honest terminal state, budget reservation released.
  it('rewrites root-local $refs when the output schema is embedded in the advertised tool', async () => {
    const f = fixture(false);
    f.store.internal('fixture.model', f.ctx.threadId, () => {
      const parent = f.store.get<Thread>('thread', f.ctx.threadId)!;
      f.store.put('thread', parent.id, parent.id, {...parent, modelId: 'openai/model', accountId: null});
    });
    const sources: {options: ConstructorParameters<typeof HermesClient>[0]; start?: Record<string, unknown>}[] = [];
    const createRuntime = hermes.createHermesRuntime;
    vi.spyOn(hermes, 'createHermesRuntime').mockImplementationOnce(options => createRuntime(options, {
      createClient(sourceOptions) {
        const source: typeof sources[number] = {options: sourceOptions}; sources.push(source);
        return {
          async request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
            if (method === 'hello') return {protocolVersion: 1, engineClass: 'run_agent.AIAgent', sourceCommit: 'c627ec84664d43e0b18b95d9d86d8963747d56c7'} as T;
            if (method === 'agent.start') source.start = params;
            return {accepted: true} as T;
          },
          async dispose() {},
        };
      },
    }));
    const native: RuntimeAdapter = {configure() {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {}};
    const service = createHermesService(f.store, native);
    cleanups.push(() => service.dispose());
    const refSchema = {type: 'object', properties: {outcome: {$ref: '#/$defs/outcome'}}, $defs: {outcome: {enum: ['COMPLETED']}}};
    await service.agentWork.admit(f.ctx, {...f.admission(), expectedOutputSchema: refSchema}, new AbortController().signal);
    const tools = sources.find(item => item.start)!.start!.hostTools as {name: string; parameters: Record<string, unknown>}[];
    const advertised = JSON.stringify(tools.find(tool => tool.name === 'agent_result')!.parameters);
    // Inside the composed document the ref must point at the embedded copy,
    // never at the outer document root, where it would dangle.
    expect(advertised).toContain('#/properties/output/allOf/0/$defs/outcome');
    expect(advertised).not.toContain('"$ref":"#/$defs/outcome"');
  });

  it('leaves refs inside an $id-scoped output schema untouched', async () => {
    const f = fixture(false);
    f.store.internal('fixture.model', f.ctx.threadId, () => {
      const parent = f.store.get<Thread>('thread', f.ctx.threadId)!;
      f.store.put('thread', parent.id, parent.id, {...parent, modelId: 'openai/model', accountId: null});
    });
    const sources: {options: ConstructorParameters<typeof HermesClient>[0]; start?: Record<string, unknown>}[] = [];
    const createRuntime = hermes.createHermesRuntime;
    vi.spyOn(hermes, 'createHermesRuntime').mockImplementationOnce(options => createRuntime(options, {
      createClient(sourceOptions) {
        const source: typeof sources[number] = {options: sourceOptions}; sources.push(source);
        return {
          async request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
            if (method === 'hello') return {protocolVersion: 1, engineClass: 'run_agent.AIAgent', sourceCommit: 'c627ec84664d43e0b18b95d9d86d8963747d56c7'} as T;
            if (method === 'agent.start') source.start = params;
            return {accepted: true} as T;
          },
          async dispose() {},
        };
      },
    }));
    const native: RuntimeAdapter = {configure() {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {}};
    const service = createHermesService(f.store, native);
    cleanups.push(() => service.dispose());
    const idSchema = {$id: 'https://fixture.test/result', type: 'object', properties: {outcome: {$ref: '#/$defs/outcome'}}, $defs: {outcome: {enum: ['COMPLETED']}}};
    await service.agentWork.admit(f.ctx, {...f.admission(), expectedOutputSchema: idSchema}, new AbortController().signal);
    const tools = sources.find(item => item.start)!.start!.hostTools as {name: string; parameters: Record<string, unknown>}[];
    const advertised = JSON.stringify(tools.find(tool => tool.name === 'agent_result')!.parameters);
    // The $id resource resolves fragments inside itself; rewriting them onto
    // the tool root would point at definitions that do not exist there.
    expect(advertised).toContain('"$ref":"#/$defs/outcome"');
    expect(advertised).not.toContain('#/properties/output/allOf/0/$defs/outcome');
  });

  it('exposes admission as one idempotent parent command and rejects mismatched command identity', async () => {
    const f = fixture(false);
    f.store.internal('fixture.model', f.ctx.threadId, () => {
      const parent = f.store.get<Thread>('thread', f.ctx.threadId)!;
      f.store.put('thread', parent.id, parent.id, {...parent, modelId: 'openai/model', accountId: null});
    });
    let starts = 0;
    const createRuntime = hermes.createHermesRuntime;
    vi.spyOn(hermes, 'createHermesRuntime').mockImplementationOnce(options => createRuntime(options, {
      createClient() {
        return {
          async request<T>(method: string): Promise<T> {
            if (method === 'hello') return {protocolVersion: 1, engineClass: 'run_agent.AIAgent', sourceCommit: 'c627ec84664d43e0b18b95d9d86d8963747d56c7'} as T;
            if (method === 'agent.start') starts += 1;
            return {accepted: true} as T;
          },
          async dispose() {},
        };
      },
    }));
    const native: RuntimeAdapter = {configure() {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {}};
    const service = createHermesService(f.store, native);
    cleanups.push(() => service.dispose());
    const spec = f.admission(), commandId = 'command-admit-1';
    const command = {id: commandId, type: 'agentWork.admit', threadId: f.ctx.threadId, payload: {...spec, commandId, expectedOutputSchema: agentResultJsonSchemaFor('PLAN_READ')}};
    const receipt = await service.command(command);
    expect(receipt.commandId).toBe(commandId);
    expect(starts).toBe(1);
    const stored = f.store.get<{state: string; childOwner: {runId: string | null}; revision: number}>('agentWork', spec.workId)!;
    expect(stored).toMatchObject({state: 'RUNNING', revision: 2});
    expect(stored.childOwner.runId).toBeTruthy();
    expect(await service.command(command)).toEqual(receipt);
    expect(starts).toBe(1);
    await expect(service.command({...command, id: 'command-admit-2'})).rejects.toMatchObject({code: 'INVALID_INPUT'});
    expect(starts).toBe(1);
  });

  it('records and seals child attempt usage through production composition when capture is enabled', async () => {
    const f = fixture(false);
    f.store.internal('fixture.model', f.ctx.threadId, () => {
      const parent = f.store.get<Thread>('thread', f.ctx.threadId)!;
      f.store.put('thread', parent.id, parent.id, {...parent, modelId: 'openai/model'});
    });
    const starts: StartRun[] = [];
    vi.spyOn(hermes, 'createHermesRuntime').mockImplementationOnce(() => ({
      configure() {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {},
      invalidateModels: async () => {}, sourceRequest: async () => {throw Error('unused')}, sourceTool: async () => {throw Error('unused')}, cancelBackground: async () => {}, refreshIntegrations: async () => {}, fork: async () => {throw Error('unused')},
      createTaskRuntime() {
        const adapter: RuntimeAdapter & {callbacks?: RuntimeCallbacks} = {
          configure(value) { this.callbacks = value; },
          models: async () => [],
          start: async input => {
            starts.push(input);
            const receipt: AttemptUsageInputV1 = {
              version: 1, taskKey: input.threadId, requestId: input.runId, attemptId: 'child-attempt', parentAttemptId: null,
              owner: {threadId: input.threadId, runId: input.runId, epoch: input.epoch},
              binding: {providerId: 'openai', modelId: input.modelId, accountId: input.accountId ?? null, configDigest: 'c'.repeat(64)},
              phase: 'child', attemptScope: 'physical_attempt', dispatch: 'dispatched', outcome: 'completed', source: 'provider_response', format: 'openai-responses',
              raw: {input: 100, output: 50, cacheRead: null, cacheWrite: null, reasoning: null, reportedCost: null},
              reportedCurrency: null, pricing: null, estimate: null, measurementRef: 'fixture:child-attempt',
            };
            adapter.callbacks?.onAttemptUsage?.(receipt);
          },
          followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {},
        };
        return adapter;
      },
    } as unknown as ReturnType<typeof hermes.createHermesRuntime>));
    const native: RuntimeAdapter = {configure() {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {}};
    const service = createHermesService(f.store, native, {captureModelAttemptUsage: true});
    cleanups.push(() => service.dispose());
    const work = await service.agentWork.admit(f.ctx, f.admission(), new AbortController().signal);
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    expect(service.agentWork.childUsage(work.workId, work.childOwner.epoch)).toMatchObject({knownTokens: 150, actualTokens: null});
    await service.agentWork.stop(f.ctx, work.workId);
    const usage = service.agentWork.childUsage(work.workId, work.childOwner.epoch);
    expect(usage).toMatchObject({knownTokens: 150, actualTokens: 150, settlement: 'CANCELLED'});
    const report = new TaskAttemptEvidenceLog(f.store).report(f.ctx.threadId);
    expect(report.attempts).toHaveLength(1);
    expect(report.attempts[0]).toMatchObject({phase: 'child', dispatch: 'dispatched', outcome: 'completed'});
  });

  it('an admission without a runtime factory cannot record RUNNING', async () => {
    const f = fixture(false);
    const spec = f.admission();
    await expect(f.coordinator.admit(f.ctx, spec, new AbortController().signal)).rejects.toMatchObject({code: 'RUNTIME_FAILURE'});
    const work = f.store.get<{state: string; failureReason?: string}>('agentWork', spec.workId);
    expect(work?.state).toBe('FAILED');
    expect(work?.failureReason).toBe('RUNTIME_FAILURE');
  });

  // Positive control: an explicit runtime factory still reaches RUNNING.
  it('admits and reaches RUNNING when a real runtime factory is wired', async () => {
    const f = fixture(true);
    const work = await f.coordinator.admit(f.ctx, f.admission(), new AbortController().signal);
    expect(work.state).toBe('RUNNING');
    expect(f.child.sent[0]).toMatchObject({kind: 'START'});
  });
});
