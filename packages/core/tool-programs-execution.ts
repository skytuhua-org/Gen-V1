import { randomBytes } from 'node:crypto';
import { HarnessError, type Thread } from '../contracts/index.ts';
import type { ToolOwner } from '../contracts/tool-effects.ts';
import { TOOL_RESULT_LIMITS, type ToolResultGrantV1 } from '../contracts/tool-results.ts';
import {
  PROGRAM_INPUT_LIMITS, programInputRefsSchema, toolProgramV1Schema, nestedCallV1Schema, programJournalV1Schema,
  type ToolProgramV1, type NestedCallV1, type ProgramJournalV1, type ProgramLimits,
  type ProgramExecutor, type ProgramToolDelivery,
} from '../contracts/tool-program.ts';
import { digest, type Store } from '../storage/store.ts';
import { authorize, type RegistryEntry } from './tool-authority.ts';
import { toolDefinitionDigest } from './tool-disclosure.ts';
import type { M12FlagKey } from './capability-flags.ts';
import {
  checkedNestedCall, sameProgramOwner, storedExecutionProgram, storedNestedCall, storedNestedCalls, storedPrivateProgram, storedProgramJournal,
  storedToolProgram, toolProgramStoreRow,
} from './tool-programs-state.ts';
import { boundProgramResult, safeError, type ToolProgramResult } from './tool-programs-results.ts';
import type { ToolProgramOptions } from './tool-programs.ts';

export interface PythonRetainedState { retainedGrants: ToolResultGrantV1[] }

export const activeStates = new Set(['PREPARED', 'RUNNING', 'WAITING_TOOL']);
export const forbiddenArguments = new Set(['accountId', 'accountBinding', 'workspaceId', 'projectId', 'threadId', 'runId', 'epoch', 'commandId', 'invocationId']);
export const cancelled = () => new HarnessError('PROGRAM_CANCELLED', 'Program cancelled; dispatched reads retain their receipts');
export const now = () => Date.now();

export function assertProgramBackend(executor: ProgramExecutor, language: ToolProgramV1['language'], limits: ProgramLimits): void {
  const proof = executor.proof;
  const expectedScope = language === 'PYTHON' ? 'INTERPRETER_ADDRESS_SPACE' : 'GUEST_WASM_LINEAR';
  const syntheticContract = proof.memoryScope === 'SYNTHETIC_CONTRACT' && proof.platform === 'synthetic';
  if (proof.language !== language || !proof.tested || !proof.hardMemoryLimit
    || !Number.isSafeInteger(proof.memoryLimitBytes) || proof.memoryLimitBytes <= 0 || proof.memoryLimitBytes > limits.memoryBytes
    || !(proof.memoryScope === expectedScope || syntheticContract) || !/^[a-f0-9]{64}$/.test(proof.runtimeFingerprint)
    || language === 'PYTHON' && proof.isolation !== 'M03_CONFINED_PROCESS')
    throw new HarnessError('UNSUPPORTED_BACKEND', 'A tested backend enforcing the requested isolation and memory ceiling is required');
}
export function programCapabilityFlag(language: ToolProgramV1['language']): M12FlagKey { return language === 'JAVASCRIPT' ? 'tools.jsReadProgramV1' : 'tools.pythonKernelV1'; }

export function ownerThread(owner: ToolOwner): Thread {
  return { id: owner.threadId, runId: owner.runId, epoch: owner.epoch, projectId: owner.projectId ?? undefined,
    workspaceId: owner.workspaceId ?? undefined, accountId: owner.accountBinding, status: 'working', title: '',
    projectName: null, modelId: null, sessionPath: null, createdAt: '', updatedAt: '' };
}
export function parentDefinition(language: ToolProgramV1['language']): RegistryEntry {
  // Host-owned execution metadata, never eligible for nested read disclosure.
  return { id: `program_${language.toLowerCase()}`, version: 1, schemaDigest: digest({ version: 1, language }),
    risk: 'HOST_EXECUTE', replayClass: 'PROCESS_BOUND', allowedRoles: ['run'], executorBinding: 'store', approval: 'none' };
}


export function assertProgramOwnerActive(host: ToolProgramOptions, owner: ToolOwner): void {
    let current: ToolOwner;
    try { current = host.currentOwner(owner.threadId); }
    catch { throw new HarnessError('PROGRAM_OWNER_REVOKED', 'Program owner is no longer active'); }
    if (!sameProgramOwner(owner, current)) throw new HarnessError('PROGRAM_OWNER_REVOKED', 'Program account, workspace or run owner changed');
  }
export function requireOwnedToolProgram(store: Store, programId: string, owner: ToolOwner): ToolProgramV1 {
    const program = storedToolProgram(store, programId);
    if (!program || !sameProgramOwner(program.owner, owner)) throw new HarnessError('PROGRAM_OWNER_REVOKED', 'Program is unavailable for this exact owner');
    return program;
  }
export function emitToolProgramBoundary(host: ToolProgramOptions, point: string, programId: string, key?: string) { host.boundary?.(point, programId, key); }
export function writeToolProgramState(store: Store, program: ToolProgramV1, type: string): void {
    store.internal(type, program.owner.threadId, () => {
      store.put('toolProgram', program.programId, program.owner.threadId, toolProgramV1Schema.parse(program));
      return { programId: program.programId, state: program.state };
    });
  }
export function nestedToolProgramCalls(store: Store, programId: string, owner: ToolOwner): NestedCallV1[] {
  requireOwnedToolProgram(store, programId, owner);
  return storedNestedCalls(store, owner.threadId).filter(call => call.parentProgramId === programId);
}
export function toolProgramSourceRefs(store: Store, programId: string, owner: ToolOwner): string[] { return nestedToolProgramCalls(store, programId, owner).flatMap(call => call.resultRef ? [call.resultRef] : []); }
export function toolProgramResultEnvelope(program: ToolProgramV1, sourceRefs: string[], aggregate?: unknown): ToolProgramResult {
    const result: ToolProgramResult = { programId: program.programId, state: program.state, resultRef: program.resultRef, sourceRefs: [...sourceRefs],
      ...(aggregate === undefined ? {} : { aggregate }), error: program.error,
      usage: { nestedCalls: program.nestedCallCount, elapsedMs: program.elapsedMs, visibleBytes: 0 } };
    return boundProgramResult(result, program.limits.maxOutputBytes, sourceRefs.length);
  }
export async function executeToolProgram(store: Store, host: ToolProgramOptions, isAdmissionStopped: () => boolean, programId: string, owner: ToolOwner, executor: ProgramExecutor, controller: AbortController, replay: boolean, pythonState?: PythonRetainedState, onExecutionStarted?: () => void): Promise<ToolProgramResult> {
    let program = storedExecutionProgram(store, programId, owner);
    // Reject older/corrupted duplicate lists before any write or payload read.
    // They cannot be persisted again under the current strict program schema.
    if (!programInputRefsSchema.safeParse(program.inputRefs).success)
      throw new HarnessError('INPUT_LIMIT', 'Program inputs require at most 64 unique result references');
    const privateProgram = storedPrivateProgram(store, programId, owner);
    let journal = storedProgramJournal(store, programId, owner);
    const originalResultRef = program.resultRef;
    const terminalOriginal = replay && ['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(program.state);
    let replayJournal: ProgramJournalV1 | null = null;
    let issued = 0, delivered = 0, admitted = 0, nestedFailed = false;
    const ready = new Map<string, { resultRef: string; state: 'SUCCEEDED' | 'FAILED' }>();
    const waiting: { resolve(): void; reject(error: unknown): void }[] = [];
    const reads = new Set<Promise<unknown>>();
    const deliveryWaiters = new Map<string, { resolve(value: ProgramToolDelivery): void; reject(error: unknown): void; value?: ProgramToolDelivery; error?: unknown }>();
    let attemptId: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let execution: Promise<unknown> | undefined;
    const current = () => requireOwnedToolProgram(store, programId, owner);
    const check = () => {
      if (controller.signal.aborted) throw controller.signal.reason ?? cancelled();
      assertProgramOwnerActive(host, owner);
      if (!host.enabled(programCapabilityFlag(program.language)) || isAdmissionStopped()) throw new HarnessError('PROGRAM_DISABLED', 'Program admission was disabled');
      if (journal && now() >= journal.deadlineAt) throw new HarnessError('PROGRAM_DEADLINE', 'The original program deadline expired');
    };
    const diverged = (reason: string) => new HarnessError('REPLAY_DIVERGED', reason);
    const release = () => { admitted--; const waiter = waiting.shift(); if (waiter) { admitted++; waiter.resolve(); } };
    const acquire = async () => { check(); if (admitted < program.limits.maxConcurrentCalls) { admitted++; return; } await new Promise<void>((resolve, reject) => waiting.push({ resolve, reject })); check(); };
    const abortPending = () => {
      for (const waiter of waiting.splice(0)) waiter.reject(controller.signal.reason ?? cancelled());
      for (const waiter of deliveryWaiters.values()) waiter.reject(controller.signal.reason ?? cancelled());
      deliveryWaiters.clear();
    };
    controller.signal.addEventListener('abort', abortPending, { once: true });
    const resultValue = async (call: NestedCallV1): Promise<ProgramToolDelivery> => {
      const result = await host.results.read(owner, call.resultRef!, { programId, signal: controller.signal });
      ready.set(call.stableCallKey, { resultRef: call.resultRef!, state: result.status });
      if (result.status === 'FAILED') { nestedFailed = true; throw new HarnessError('NESTED_TOOL_FAILED', result.error!.message, { resultRef: call.resultRef }); }
      return { value: result.value, resultRef: call.resultRef!, clock: journal!.startClock };
    };
    const pumpReplay = () => {
      if (!replayJournal) return;
      const expected = replayJournal.deliveries[delivered];
      if (!expected) return;
      const waiter = deliveryWaiters.get(expected.stableCallKey);
      if (!waiter || !('value' in waiter || 'error' in waiter)) return;
      // Offering a receipt does not deliver it to the VM. The worker first
      // reports its actual issued count through beforeDelivery, after every
      // preceding call frame. Waiting for the expected count here would turn
      // an early-await divergence into a deadlock instead of checking it.
      deliveryWaiters.delete(expected.stableCallKey);
      if (waiter.error) waiter.reject(waiter.error); else waiter.resolve(waiter.value!);
    };
    try {
      check();
      const selected = host.disclosure.snapshot(owner, program.allowedTools);
      if (program.sourceDigest !== digest(privateProgram.source))
        throw diverged('Program source digest differs from the original execution');
      if (program.runtimeFingerprint !== executor.proof.runtimeFingerprint)
        throw diverged('Program runtime fingerprint differs from the original execution');
      if (program.toolRegistryDigest !== selected.registryDigest)
        throw diverged('Program tool registry digest differs from the original execution');
      if (replay && !journal) throw diverged('The original start journal is missing');
      if (journal) {
        const parsed = programJournalV1Schema.safeParse(journal);
        if (!parsed.success) throw diverged('The retained program journal is invalid');
        journal = parsed.data;
        if (journal.programId !== programId)
          throw diverged('Retained journal program identity differs from the program');
        if (journal.sourceDigest !== program.sourceDigest)
          throw diverged('Retained journal source digest differs from the program');
        if (journal.runtimeFingerprint !== program.runtimeFingerprint)
          throw diverged('Retained journal runtime fingerprint differs from the program');
        if (journal.toolRegistryDigest !== program.toolRegistryDigest)
          throw diverged('Retained journal tool registry digest differs from the program');
        if (program.startedAt !== null && program.startedAt !== journal.startClock)
          throw diverged('Retained journal start clock differs from the original program start');
        if (journal.deadlineAt !== journal.startClock + program.limits.deadlineMs)
          throw diverged('Retained journal deadline differs from its start clock and original deadline limit');
        if (program.deadlineAt !== null && program.deadlineAt !== journal.deadlineAt)
          throw diverged('Retained journal deadline differs from the original program deadline');
        if (journal.committedIssuedCount > program.limits.maxCalls || journal.issuedCallKeys.some((key, index) => key !== `call:${index}`))
          throw diverged('The retained issued-call identities are inconsistent');
        const calls = new Map<string, NestedCallV1>();
        for (const key of journal.issuedCallKeys) {
          const invocationId = `${programId}:${key}`;
          let call: NestedCallV1;
          try {
            const row = toolProgramStoreRow(store, 'nestedCall', invocationId);
            if (row === null) throw new Error('missing nested call');
            call = checkedNestedCall(row.value, invocationId, row.threadId);
          } catch {
            throw diverged(`The retained identity for ${key} is invalid`);
          }
          if (call.parentProgramId !== programId || call.invocationId !== `${programId}:${key}` || call.stableCallKey !== key
            || !sameProgramOwner(call.owner, owner) || !program.allowedTools.includes(call.toolName)
            || call.definitionDigest !== privateProgram.definitions[call.toolName])
            throw diverged(`The retained identity for ${key} differs from its program owner or definition`);
          calls.set(key, call);
        }
        const deliveredKeys = new Set<string>();
        let previousCount = 0, previousClock = journal.startClock;
        for (const delivery of journal.deliveries) {
          const call = calls.get(delivery.stableCallKey);
          const index = journal.issuedCallKeys.indexOf(delivery.stableCallKey);
          if (!call || deliveredKeys.has(delivery.stableCallKey) || index >= delivery.issuedCount
            || delivery.issuedCount < previousCount || delivery.issuedCount > journal.committedIssuedCount
            || delivery.clock < previousClock || delivery.clock > journal.deadlineAt
            || call.resultRef !== delivery.resultRef || call.state !== delivery.state)
            throw diverged('The retained delivery order, issued counts or source receipts are inconsistent');
          deliveredKeys.add(delivery.stableCallKey);
          previousCount = delivery.issuedCount; previousClock = delivery.clock;
        }
        if (replay) replayJournal = structuredClone(journal);
      }
      if (!journal) {
        const start = now();
        journal = programJournalV1Schema.parse({ version: 1, programId, sourceDigest: program.sourceDigest,
          runtimeFingerprint: program.runtimeFingerprint, toolRegistryDigest: program.toolRegistryDigest,
          startSeed: randomBytes(32).toString('hex'), startClock: start, deadlineAt: start + program.limits.deadlineMs,
          issuedCallKeys: [], committedIssuedCount: 0, deliveries: [] });
      }
      check();
      program = { ...program, state: 'RUNNING', startedAt: journal.startClock, deadlineAt: journal.deadlineAt, error: null };
      store.internal('toolProgram.started', owner.threadId, () => {
        store.put('programJournal', programId, owner.threadId, journal);
        store.put('toolProgram', programId, owner.threadId, program);
        store.put('toolProgramPrivate', programId, owner.threadId, { ...privateProgram, attempts: privateProgram.attempts + 1 });
        return { programId, replay, state: program.state };
      });
      emitToolProgramBoundary(host, 'journal.start_committed', programId);
      const definition = parentDefinition(program.language);
      if (authorize(definition, 'run', owner, { epoch: owner.epoch, runId: owner.runId, accountId: owner.accountBinding, projectId: owner.projectId, workspaceId: owner.workspaceId }).kind !== 'ALLOW')
        throw new HarnessError('TOOL_AUTHORITY_DENIED', 'The program owner is not authorized');
      attemptId = `${programId}:attempt:${privateProgram.attempts + 1}`;
      host.effects.admit({ call: { name: definition.id, args: { invocationId: attemptId, sourceDigest: program.sourceDigest } }, owner, definition, privateArguments: true });
      timer = setTimeout(() => controller.abort(new HarnessError('PROGRAM_DEADLINE', 'The original program deadline expired')), Math.max(1, journal.deadlineAt - now()));
      timer.unref();
      const inputValues: unknown[] = [];
      const pythonGrants = pythonState
        ? new Map(pythonState.retainedGrants.map(grant => [digest(grant), grant]))
        : undefined;
      let inputBytes = 2, inputNodes = 1; // The serialized inputs array itself.
      const inputLimit = () => new HarnessError('INPUT_LIMIT', 'Combined program inputs exceed 4 MiB of JSON, 100000 nodes or depth 64');
      const inspectInput = (value: unknown, depth: number, ancestors: Set<object>): void => {
        if (++inputNodes > PROGRAM_INPUT_LIMITS.maxNodes || depth > PROGRAM_INPUT_LIMITS.maxDepth) throw inputLimit();
        if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return;
        if (!value || typeof value !== 'object' || ancestors.has(value)) throw inputLimit();
        const array = Array.isArray(value);
        if (!array && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw inputLimit();
        const properties = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(properties);
        if (array && keys.length !== properties.length!.value + 1) throw inputLimit();
        ancestors.add(value);
        for (const key of keys) {
          if (typeof key !== 'string') throw inputLimit();
          if (array && key === 'length') continue;
          const descriptor = properties[key]!;
          if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) throw inputLimit();
          inspectInput(descriptor.value, depth + 1, ancestors);
        }
        ancestors.delete(value);
      };
      // Reads are sequential. Retain only the admitted aggregate plus the one
      // currently inspected source (M10 bounds it to 8 MiB / 100000 nodes).
      // Exact serialized accounting handles text escaping without a multiplier.
      for (const ref of program.inputRefs) {
        if (inputNodes >= PROGRAM_INPUT_LIMITS.maxNodes) throw inputLimit();
        const input = await host.results.read(owner, ref, { programId, signal: controller.signal });
        if (input.status === 'FAILED') throw new HarnessError('INPUT_FAILED', 'A failed source handle cannot be used as a successful input');
        if (pythonGrants) for (const grant of input.grants) pythonGrants.set(digest(grant), grant);
        inspectInput(input.value, 1, new Set());
        const serialized = JSON.stringify(input.value);
        if (serialized === undefined) throw inputLimit();
        const nextBytes = inputBytes + (inputValues.length ? 1 : 0) + Buffer.byteLength(serialized);
        if (nextBytes > PROGRAM_INPUT_LIMITS.maxBytes) throw inputLimit();
        inputBytes = nextBytes;
        inputValues.push(input.value);
      }
      check();
      const executeCall = async (call: NestedCallV1, args: Record<string, unknown>) => {
        await acquire();
        try {
          check();
          const definition = host.disclosure.require(owner, call.toolName, call.definitionDigest);
          const grants = await host.results.captureGrants(owner, typeof args.resourceId === 'string' ? [{ resourceId: args.resourceId, ...(typeof args.path === 'string' ? { path: args.path } : {}) }] : [], controller.signal);
          check();
          emitToolProgramBoundary(host, 'call.before_dispatch', programId, call.stableCallKey);
          let storedRef: string | undefined;
          try {
            await host.effects.invoke({ call: { name: call.toolName, args: { ...args, invocationId: call.invocationId } },
              ctx: { threadId: owner.threadId, runId: owner.runId, epoch: owner.epoch }, thread: ownerThread(host.currentOwner(owner.threadId)),
              role: 'run', parentInvocationId: attemptId, privateArguments: true }, async () => {
              check();
              emitToolProgramBoundary(host, 'call.effect_committed', programId, call.stableCallKey);
              store.internal('toolProgram.call.dispatched', owner.threadId, () => {
                store.put('nestedCall', call.invocationId, owner.threadId, { ...call, state: 'DISPATCHED' });
                return { programId, stableCallKey: call.stableCallKey, invocationId: call.invocationId, state: 'DISPATCHED' };
              });
              emitToolProgramBoundary(host, 'call.dispatched', programId, call.stableCallKey);
              let value: unknown, failure: unknown, sourceFailed = false;
              try {
                value = await host.executeRead({ name: definition.id, args }, owner, controller.signal);
                const actual = value && typeof value === 'object' && 'provenance' in value && 'value' in value ? value.value : value;
                if (actual && typeof actual === 'object' && (('isError' in actual && actual.isError === true) || ('error' in actual && actual.error != null && actual.error !== false) || ('ok' in actual && actual.ok === false) || ('success' in actual && actual.success === false) || ('exitCode' in actual && actual.exitCode !== 0) || ('cancelled' in actual && actual.cancelled === true) || ('timedOut' in actual && actual.timedOut === true)))
                  throw new HarnessError('SOURCE_TOOL_FAILED', 'Source tool reported failure', actual);
              } catch (error) { sourceFailed = true; failure = error; }
              emitToolProgramBoundary(host, 'call.read_returned', programId, call.stableCallKey);
              check();
              await host.results.revalidateGrants(owner, grants, controller.signal);
              check();
              const prepared = host.results.prepare(sourceFailed
                ? { owner, programId, invocationId: call.invocationId, status: 'FAILED', error: { code: failure instanceof HarnessError ? failure.code : 'SOURCE_TOOL_FAILED', message: failure instanceof Error ? failure.message : String(failure), ...(failure instanceof HarnessError ? { details: failure.details } : {}) }, grants }
                : { owner, programId, invocationId: call.invocationId, status: 'SUCCEEDED', value: value ?? null, grants });
              store.internal('toolProgram.call.result', owner.threadId, () => {
                storedRef = host.results.put(prepared);
                store.put('nestedCall', call.invocationId, owner.threadId, { ...call, state: sourceFailed ? 'FAILED' : 'SUCCEEDED', resultRef: storedRef,
                  error: sourceFailed ? { code: 'NESTED_TOOL_FAILED', message: 'Nested tool failed; inspect its retained source handle', originalResultRef: storedRef } : null });
                return { programId, stableCallKey: call.stableCallKey, resultRef: storedRef, state: sourceFailed ? 'FAILED' : 'SUCCEEDED' };
              });
              emitToolProgramBoundary(host, 'call.result_committed', programId, call.stableCallKey);
              if (sourceFailed) throw new HarnessError('NESTED_TOOL_FAILED', 'Private nested tool failed', { resultRef: storedRef });
              return { resultRef: storedRef };
            });
          } catch (error) {
            if (!storedRef) throw error;
          }
          const recorded = storedNestedCall(store, call.invocationId)!;
          return await resultValue(recorded);
        } finally { release(); }
      };
      const rejectHostCall = (key: string, error: unknown): never => {
        // A committed failed source still follows the delivery journal into the
        // VM. Admission/protocol failures are host-fatal and cannot be caught by
        // the script or replaced by an executor's generic transport error.
        if (!(error instanceof HarnessError && error.code === 'NESTED_TOOL_FAILED' && ready.get(key)?.state === 'FAILED')
          && !controller.signal.aborted) controller.abort(error);
        throw error;
      };
      const issueCall = async (key: string, name: string, args: Record<string, unknown>): Promise<ProgramToolDelivery> => {
        check();
        if (issued >= program.limits.maxCalls) throw new HarnessError('CALL_LIMIT', 'The nested call budget is exhausted');
        if (key !== `call:${issued}`) throw diverged(`Call order differs: expected call:${issued}, received ${key}`);
        if (!program.allowedTools.includes(name)) throw new HarnessError('TOOL_NOT_VISIBLE', 'The tool was not disclosed and allowed for this program');
        if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(key => forbiddenArguments.has(key)))
          throw new HarnessError('TOOL_ARGUMENTS_DENIED', 'Nested arguments cannot change ownership or invocation identity');
        if (Buffer.byteLength(JSON.stringify(args)) > 64 * 1024) throw new HarnessError('INPUT_LIMIT', 'Nested arguments exceed 64 KiB');
        const definition = host.disclosure.require(owner, name, privateProgram.definitions[name]);
        const commitment = host.effects.privateArgumentCommitment({ name, args });
        let nested: NestedCallV1;
        if (replayJournal && issued < replayJournal.committedIssuedCount) {
          const prior = storedNestedCall(store, `${programId}:${key}`);
          if (!prior || replayJournal.issuedCallKeys[issued] !== key || prior.toolName !== name || prior.argumentsCommitment !== commitment || !sameProgramOwner(prior.owner, owner) || prior.definitionDigest !== toolDefinitionDigest(definition))
            throw diverged(`Call ${key} changed its tool, arguments, owner or definition`);
          nested = nestedCallV1Schema.parse(prior);
        } else {
          if (terminalOriginal) throw diverged('A completed original execution cannot admit an additional call during replay');
          if (replayJournal && delivered < replayJournal.deliveries.length) throw diverged('A new call was issued before the original delivery sequence was reproduced');
          nested = nestedCallV1Schema.parse({ version: 1, parentProgramId: programId, stableCallKey: key, invocationId: `${programId}:${key}`,
            owner, toolName: name, definitionDigest: toolDefinitionDigest(definition), argumentsCommitment: commitment,
            resultRef: null, effectClass: 'READ_RETRYABLE', state: 'PREPARED', error: null });
          journal = { ...journal!, issuedCallKeys: [...journal!.issuedCallKeys, key], committedIssuedCount: journal!.committedIssuedCount + 1 };
          store.internal('toolProgram.call.issued', owner.threadId, () => {
            store.put('nestedCall', nested.invocationId, owner.threadId, nested);
            store.put('programJournal', programId, owner.threadId, programJournalV1Schema.parse(journal));
            store.put('toolProgram', programId, owner.threadId, { ...current(), state: 'WAITING_TOOL', nestedCallCount: journal!.committedIssuedCount });
            return { programId, stableCallKey: key, invocationId: nested.invocationId, issuedCount: journal!.committedIssuedCount };
          });
          emitToolProgramBoundary(host, 'call.identity_committed', programId, key);
        }
        issued++;
        let pending: Promise<ProgramToolDelivery>;
        if (nested.resultRef && ['SUCCEEDED', 'FAILED'].includes(nested.state)) pending = resultValue(nested);
        else if (replayJournal && host.effects.get(nested.invocationId)) pending = Promise.reject(diverged(`Call ${key} has no committed result; its dispatched outcome is unknown`));
        else pending = executeCall(nested, structuredClone(args));
        pending = pending.catch(error => rejectHostCall(key, error));
        reads.add(pending);
        void pending.finally(() => reads.delete(pending)).catch(() => {});
        if (replayJournal && replayJournal.deliveries.some(entry => entry.stableCallKey === key)) {
          const deliveredResult = new Promise<ProgramToolDelivery>((resolve, reject) => {
            const waiter = { resolve, reject } as { resolve(value: ProgramToolDelivery): void; reject(error: unknown): void; value?: ProgramToolDelivery; error?: unknown };
            deliveryWaiters.set(key, waiter);
            void pending.then(value => { waiter.value = value; pumpReplay(); }, error => { waiter.error = error; pumpReplay(); });
          });
          pumpReplay();
          return deliveredResult;
        }
        pumpReplay();
        return pending;
      };
      const call = (key: string, name: string, args: Record<string, unknown>) =>
        issueCall(key, name, args).catch(error => rejectHostCall(key, error));
      const commitDelivery = async (key: string, count: number) => {
        check();
        const entry = ready.get(key);
        if (!entry) throw diverged(`Call ${key} has no committed result to deliver`);
        if (count !== issued || count > journal!.committedIssuedCount) throw diverged(`Issued-call count differs before delivery of ${key}`);
        const expected = replayJournal?.deliveries[delivered];
        if (expected) {
          if (expected.stableCallKey !== key || expected.issuedCount !== count || expected.resultRef !== entry.resultRef || expected.state !== entry.state)
            throw diverged(`Delivery ${delivered} differs in call order, committed count or receipt`);
          delivered++; ready.delete(key); pumpReplay();
          return expected.clock;
        }
        const clock = Math.max(journal!.startClock, journal!.deliveries.at(-1)?.clock ?? 0, now());
        journal = { ...journal!, deliveries: [...journal!.deliveries, { stableCallKey: key, resultRef: entry.resultRef, state: entry.state, issuedCount: count, clock }] };
        store.internal('toolProgram.delivery', owner.threadId, () => {
          store.put('programJournal', programId, owner.threadId, programJournalV1Schema.parse(journal));
          return { programId, stableCallKey: key, resultRef: entry.resultRef, deliveryOrder: journal!.deliveries.length - 1, issuedCount: count };
        });
        delivered++; ready.delete(key);
        emitToolProgramBoundary(host, 'journal.delivery_committed', programId, key);
        return clock;
      };
      const beforeDelivery = (key: string, count: number) => commitDelivery(key, count).catch(error => {
        if (!controller.signal.aborted) controller.abort(error);
        throw error;
      });
      if (pythonGrants) {
        // A nested read can add at most one path witness. Reserve its full
        // budget up front so an over-budget cell never executes Python code.
        const potentialReadGrants = program.allowedTools.length ? program.limits.maxCalls : 0;
        if (pythonGrants.size + potentialReadGrants > TOOL_RESULT_LIMITS.maxGrants)
          throw new HarnessError('KERNEL_GRANT_LIMIT', 'This Python cell would exceed the retained source-grant budget. Reset the kernel or use fewer inputs or reads.');
        if (pythonGrants.size) {
          await host.results.revalidateGrants(owner, [...pythonGrants.values()], controller.signal);
          check();
        }
      }
      // Host-only notification before invoking the backend, including a synchronous start failure.
      onExecutionStarted?.();
      execution = executor.execute({ source: privateProgram.source, inputValues, limits: program.limits,
        startSeed: journal.startSeed, startClock: journal.startClock, signal: controller.signal, call, beforeDelivery });
      const aborted = new Promise<never>((_, reject) => {
        if (controller.signal.aborted) reject(controller.signal.reason);
        else controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
      });
      const output = await Promise.race([execution, aborted]);
      check();
      if (reads.size) throw new HarnessError('PROGRAM_PENDING_CALLS', 'Program returned before its nested reads settled');
      if (replayJournal && (issued < replayJournal.committedIssuedCount || delivered < replayJournal.deliveries.length)) throw diverged('Replay ended before reproducing every committed call and delivery');
      if (nestedFailed || nestedToolProgramCalls(store, programId, owner).some(call => call.state === 'FAILED')) throw new HarnessError('NESTED_TOOL_FAILED', 'The aggregate includes failed source tools; inspect retained source handles');
      if (ready.size) throw new HarnessError('PROGRAM_PENDING_DELIVERIES', 'Program returned without acknowledging all tool deliveries');
      const sourceRefs = toolProgramSourceRefs(store, programId, owner);
      if (Buffer.byteLength(JSON.stringify({ aggregate: output ?? null, sourceRefs })) > program.limits.maxOutputBytes - 1024)
        throw new HarnessError('OUTPUT_LIMIT', 'The explicit aggregate and references exceed the visible output budget');
      // A Python cell may retain any acknowledged input or source in its globals.
      const grants = [...(pythonState?.retainedGrants ?? [])];
      for (const ref of [...program.inputRefs, ...sourceRefs]) grants.push(...(await host.results.read(owner, ref, { programId, signal: controller.signal })).grants);
      const uniqueGrants = [...new Map(grants.map(grant => [digest(grant), grant])).values()];
      const resultRef = await host.results.save({ owner, programId, status: 'SUCCEEDED', value: output ?? null, grants: uniqueGrants }, controller.signal);
      check();
      program = { ...current(), state: 'SUCCEEDED', resultRef, elapsedMs: now() - journal.startClock, error: null };
      writeToolProgramState(store, program, 'toolProgram.succeeded');
      emitToolProgramBoundary(host, 'program.result_committed', programId);
      const result = toolProgramResultEnvelope(program, sourceRefs, output ?? null);
      host.effects.settle(attemptId, { value: { programId, resultRef, usage: result.usage } }, 'SUCCEEDED', resultRef);
      if (pythonState) pythonState.retainedGrants = uniqueGrants;
      return result;
    } catch (error) {
      const cause = controller.signal.aborted ? controller.signal.reason : error;
      const reported = nestedFailed && (!(cause instanceof HarnessError) || cause.code === 'NESTED_TOOL_FAILED')
        ? new HarnessError('NESTED_TOOL_FAILED', 'The program includes failed source tools; inspect retained source handles') : cause;
      if (!controller.signal.aborted) controller.abort(reported);
      const failure = safeError(reported, originalResultRef);
      const state = failure.code === 'PROGRAM_CANCELLED' ? 'CANCELLED' : 'FAILED';
      const startedAt = Number.isSafeInteger(journal?.startClock) ? journal!.startClock : now();
      program = { ...current(), state, error: failure, elapsedMs: Math.max(0, now() - startedAt) };
      writeToolProgramState(store, program, 'toolProgram.failed');
      for (const call of nestedToolProgramCalls(store, programId, owner).filter(call => call.state === 'PREPARED' || call.state === 'DISPATCHED')) {
        const effect = host.effects.get(call.invocationId);
        const terminal = effect ? 'UNKNOWN' : 'CANCELLED';
        store.internal('toolProgram.call.interrupted', owner.threadId, () => {
          store.put('nestedCall', call.invocationId, owner.threadId, { ...call, state: terminal, error: failure });
          return { programId, stableCallKey: call.stableCallKey, state: terminal };
        });
        if (effect) host.effects.settle(call.invocationId, { error: 'Program interrupted; dispatched read outcome is not confirmed' }, 'UNKNOWN_EXTERNAL_OUTCOME');
      }
      if (attemptId) host.effects.settle(attemptId, { value: { programId, error: failure.code }, error: failure.message }, state === 'CANCELLED' ? 'CANCELLED' : 'FAILED');
      return toolProgramResultEnvelope(program, toolProgramSourceRefs(store, programId, owner));
    } finally {
      if (timer) clearTimeout(timer);
      controller.signal.removeEventListener('abort', abortPending);
      // Abort acknowledgement is not process teardown. Retain ownership until
      // the backend and every admitted host read have actually settled.
      if (execution) await execution.catch(() => {});
      await Promise.allSettled([...reads]);
    }
  }
