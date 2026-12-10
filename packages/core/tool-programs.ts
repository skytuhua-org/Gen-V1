import { randomUUID } from 'node:crypto';
import { HarnessError, type ToolCall } from '../contracts/index.ts';
import type { ToolOwner } from '../contracts/tool-effects.ts';
import {
  DEFAULT_PROGRAM_LIMITS, programInputRefsSchema, toolProgramV1Schema,
  type ToolProgramV1, type NestedCallV1, type ProgramLimits,
  type ProgramExecutor,
} from '../contracts/tool-program.ts';
import { digest, type Store } from '../storage/store.ts';
import type { ToolAuthority } from './tool-authority.ts';
import { ToolEffectLedger } from './tool-effects.ts';
import { ToolDisclosure, toolDefinitionDigest } from './tool-disclosure.ts';
import { PrivateToolResults } from './tool-results.ts';
import type { M12FlagKey } from './capability-flags.ts';
import {
  sameProgramOwner, storedExecutionProgram, storedToolProgram, storedToolPrograms, type PrivateProgram,
} from './tool-programs-state.ts';
import { activeStates, assertProgramBackend, assertProgramOwnerActive, cancelled, emitToolProgramBoundary, executeToolProgram, nestedToolProgramCalls, now, programCapabilityFlag, requireOwnedToolProgram, toolProgramSourceRefs, writeToolProgramState , type PythonRetainedState } from './tool-programs-execution.ts';
import { recoverToolPrograms } from './tool-programs-recovery.ts';
import { boundProgramResult, safeError, type ToolProgramResult } from './tool-programs-results.ts';
export type { ToolProgramResult } from './tool-programs-results.ts';

export interface ToolProgramOptions {
  authority: ToolAuthority;
  effects: ToolEffectLedger;
  disclosure: ToolDisclosure;
  results: PrivateToolResults;
  currentOwner(threadId: string): ToolOwner;
  enabled(key: M12FlagKey): boolean;
  executeRead(call: ToolCall, owner: ToolOwner, signal: AbortSignal): Promise<unknown>;
  /** Fault injection runs outside transactions except named before-commit points. */
  boundary?(point: string, programId: string, callKey?: string): void;
}
export interface PrepareToolProgram {
  owner: ToolOwner;
  language: 'JAVASCRIPT' | 'PYTHON';
  source: string;
  allowedTools: string[];
  inputRefs?: string[];
  requestedAggregate: string;
  limits?: Partial<ProgramLimits>;
}

/** The SQLite writer and admission controller. Executors receive JSON values and
 * callbacks only. They never get a Store, account, grant record or credential. */
export class ToolPrograms {
  private readonly active = new Map<string, { controller: AbortController; done: Promise<ToolProgramResult> }>();
  private admissionStopped = false;
  constructor(private readonly store: Store, private readonly host: ToolProgramOptions) {}

  async prepare(input: PrepareToolProgram, executor: ProgramExecutor): Promise<ToolProgramV1> {
    if (this.admissionStopped || !this.host.enabled(programCapabilityFlag(input.language))) throw new HarnessError('PROGRAM_DISABLED', 'This program capability is disabled by the host');
    assertProgramOwnerActive(this.host, input.owner);
    if (typeof input.source !== 'string' || Buffer.byteLength(input.source) > 128 * 1024 || !input.source.trim()) throw new HarnessError('INPUT_LIMIT', 'Program source must contain at most 128 KiB');
    if (typeof input.requestedAggregate !== 'string' || !input.requestedAggregate.trim() || Buffer.byteLength(input.requestedAggregate) > 2048)
      throw new HarnessError('INPUT_LIMIT', 'Name the requested aggregate explicitly, within 2048 bytes');
    const inputRefs = programInputRefsSchema.safeParse(input.inputRefs ?? []);
    if (!inputRefs.success) throw new HarnessError('INPUT_LIMIT', 'Program inputs require at most 64 unique result references');
    const selected = this.host.disclosure.snapshot(input.owner, input.allowedTools);
    const program = toolProgramV1Schema.parse({ version: 1, programId: randomUUID(), owner: input.owner,
      language: input.language, sourceDigest: digest(input.source), runtimeFingerprint: executor.proof.runtimeFingerprint,
      toolRegistryDigest: selected.registryDigest, allowedTools: [...input.allowedTools], inputRefs: inputRefs.data,
      limits: { ...DEFAULT_PROGRAM_LIMITS, ...input.limits }, state: 'PREPARED', resultRef: null,
      createdAt: now(), startedAt: null, deadlineAt: null, elapsedMs: 0, nestedCallCount: 0, error: null });
    assertProgramBackend(executor, program.language, program.limits);
    if (program.limits.maxOutputBytes < 2048) throw new HarnessError('UNSUPPORTED_OUTPUT_LIMIT', 'A program result envelope requires at least 2048 visible bytes');
    for (const ref of program.inputRefs) await this.host.results.authorizeInput(input.owner, ref, program.programId);
    assertProgramOwnerActive(this.host, input.owner);
    this.store.internal('toolProgram.prepared', program.owner.threadId, () => {
      this.store.put('toolProgram', program.programId, program.owner.threadId, program);
      this.store.put('toolProgramPrivate', program.programId, program.owner.threadId, {
        source: input.source, requestedAggregate: input.requestedAggregate,
        definitions: Object.fromEntries(program.allowedTools.map(name => [name, toolDefinitionDigest(this.host.authority.require(name))])), attempts: 0,
      } satisfies PrivateProgram);
      return { programId: program.programId, language: program.language, state: program.state };
    });
    emitToolProgramBoundary(this.host, 'program.prepared', program.programId);
    return program;
  }

  async run(programId: string, owner: ToolOwner, executor: ProgramExecutor, options: { replay?: boolean; pythonState?: PythonRetainedState; onExecutionStarted?: () => void } = {}): Promise<ToolProgramResult> {
    assertProgramOwnerActive(this.host, owner);
    const program = storedExecutionProgram(this.store, programId, owner);
    if (this.active.has(programId)) throw new HarnessError('PROGRAM_BUSY', 'The program already has an owned executor');
    if ([...this.active.keys()].some(id => {
      const other = storedToolProgram(this.store, id);
      return other && sameProgramOwner(other.owner, owner);
    })) throw new HarnessError('PROGRAM_BUSY', 'This owner already has an active bounded program');
    if (this.admissionStopped || !this.host.enabled(programCapabilityFlag(program.language))) throw new HarnessError('PROGRAM_DISABLED', 'Program admission is disabled');
    assertProgramBackend(executor, program.language, program.limits);
    if (program.state !== 'PREPARED' && !options.replay) throw new HarnessError('PROGRAM_ALREADY_RUN', 'A program is not automatically rerun');
    if (options.replay && (program.language !== 'JAVASCRIPT' || !this.host.enabled('tools.durableReplayExperimentV1')))
      throw new HarnessError('REPLAY_DISABLED', 'Durable replay is a separate JavaScript experiment; Python cells never replay');
    const controller = new AbortController();
    // Install ownership before execution can yield or a caller can cancel.
    const pythonState = program.language === 'PYTHON' ? options.pythonState : undefined;
    const done = Promise.resolve().then(() => executeToolProgram(this.store, this.host, () => this.admissionStopped, programId, owner, executor, controller, options.replay === true, pythonState, options.onExecutionStarted));
    this.active.set(programId, { controller, done });
    try { return await done; }
    finally { if (this.active.get(programId)?.controller === controller) this.active.delete(programId); }
  }

  /** The final model-visible envelope after host metadata (for example a
   * Python kernel id and generation) is attached. It is re-measured and bounded
   * as one object, so usage.visibleBytes is the exact byte length returned. */
  finalResponse<T extends Record<string, unknown>>(result: ToolProgramResult, owner: ToolOwner, metadata: T): ToolProgramResult & T {
    const program = requireOwnedToolProgram(this.store, result.programId, owner);
    const final = { ...structuredClone(result), ...structuredClone(metadata), usage: { ...result.usage } } as ToolProgramResult & T;
    return boundProgramResult(final, program.limits.maxOutputBytes, result.sourceRefs.length + (result.sourceRefsOmitted ?? 0));
  }
  calls(programId: string, owner: ToolOwner): NestedCallV1[] {
    return nestedToolProgramCalls(this.store, programId, owner);
  }
  inspect(programId: string, owner: ToolOwner) {
    const program = requireOwnedToolProgram(this.store, programId, owner);
    return { program, calls: this.calls(programId, owner), sourceRefs: toolProgramSourceRefs(this.store, programId, owner) };
  }
  list(owner: ToolOwner): ReturnType<ToolPrograms['inspect']>[] {
    return storedToolPrograms(this.store, owner.threadId).filter(program => sameProgramOwner(program.owner, owner)).map(program => this.inspect(program.programId, owner));
  }
  async cancel(programId: string, owner: ToolOwner): Promise<void> {
    requireOwnedToolProgram(this.store, programId, owner);
    const active = this.active.get(programId);
    if (active) { active.controller.abort(cancelled()); await active.done; }
    else { const program = requireOwnedToolProgram(this.store, programId, owner); if (activeStates.has(program.state)) writeToolProgramState(this.store, { ...program, state: 'CANCELLED', error: safeError(cancelled()) }, 'toolProgram.cancelled'); }
  }
  async cancelOwner(owner: ToolOwner): Promise<void> { await Promise.all(this.list(owner).map(({ program }) => this.cancel(program.programId, owner))); }
  recover(): void {
    recoverToolPrograms(this.store, this.host, new Set(this.active.keys()), (program, type) => writeToolProgramState(this.store, program, type));
  }

  async close(): Promise<void> {
    this.admissionStopped = true;
    for (const active of this.active.values()) active.controller.abort(cancelled());
    await Promise.allSettled([...this.active.values()].map(active => active.done));
    this.recover();
  }
}
