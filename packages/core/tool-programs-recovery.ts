import type { ToolEffectRecord } from '../contracts/tool-effects.ts';
import type { ToolProgramV1 } from '../contracts/tool-program.ts';
import type { Store } from '../storage/store.ts';
import type { RegistryEntry } from './tool-authority.ts';
import { sameProgramOwner, storedNestedCalls, storedPrivateProgram, storedToolPrograms } from './tool-programs-state.ts';
import { activeStates, parentDefinition } from './tool-programs-execution.ts';
import type { ToolProgramOptions } from './tool-programs.ts';

/** Crash-recovery custody scan. Reconciles durable nested calls and parent
 * attempt effects without ever re-running an executor: a read whose committed
 * result cannot be verified becomes UNKNOWN rather than repeated, and terminal
 * program labels settle only against verified receipts. */
export function recoverToolPrograms(store: Store, host: ToolProgramOptions, activePrograms: ReadonlySet<string>, writeProgram: (program: ToolProgramV1, type: string) => void): void {
  const pending = (effect: ToolEffectRecord) => effect.state === 'PREPARED' || effect.state === 'DISPATCHED';
  // M12 always writes its own effects, independently of the M02 admission
  // flags. Recover only receipts whose complete M12 linkage is retained.
  // This never grants current-owner authority or starts an executor.
  for (const program of storedToolPrograms(store)) {
    if (activePrograms.has(program.programId)) continue;
    const { programId, owner } = program;
    const privateProgram = storedPrivateProgram(store, programId, owner);
    const attempts = Number.isSafeInteger(privateProgram?.attempts) && privateProgram!.attempts > 0 ? privateProgram!.attempts : 0;
    const definition = parentDefinition(program.language), prefix = `${programId}:attempt:`;
    const parents = new Map<string, { effect: ToolEffectRecord; attempt: number }>();
    for (const effect of store.all<ToolEffectRecord>('toolEffect', owner.threadId)) {
      if (!effect.invocationId.startsWith(prefix)) continue;
      const suffix = effect.invocationId.slice(prefix.length), attempt = Number(suffix);
      if (!/^[1-9][0-9]*$/.test(suffix) || !Number.isSafeInteger(attempt) || attempt > attempts ||
        effect.threadId !== owner.threadId || !sameProgramOwner(effect.owner, owner) || effect.parentInvocationId !== null ||
        effect.toolId !== definition.id || effect.definitionDigest !== definition.schemaDigest ||
        effect.privateArgumentCommitment !== host.effects.privateArgumentCommitment({ name: definition.id, args: { sourceDigest: program.sourceDigest } })) continue;
      parents.set(effect.invocationId, { effect, attempt });
    }
    for (const call of storedNestedCalls(store, owner.threadId)) {
      if (call.parentProgramId !== programId || call.invocationId !== `${programId}:${call.stableCallKey}` ||
        !sameProgramOwner(call.owner, owner) || !program.allowedTools.includes(call.toolName) ||
        call.definitionDigest !== privateProgram?.definitions?.[call.toolName]) continue;
      const effect = host.effects.get(call.invocationId);
      let callDefinition: RegistryEntry | undefined;
      try { callDefinition = host.authority.require(call.toolName); } catch { callDefinition = undefined; }
      const bound = effect && effect.threadId === owner.threadId && sameProgramOwner(effect.owner, owner) &&
        effect.invocationId === call.invocationId && effect.toolId === call.toolName &&
        effect.definitionDigest === callDefinition?.schemaDigest && effect.privateArgumentCommitment === call.argumentsCommitment &&
        effect.parentInvocationId !== null && parents.has(effect.parentInvocationId);
      let verified = false;
      if (call.resultRef && (call.state === 'SUCCEEDED' || call.state === 'FAILED')) {
        try {
          verified = host.results.recoveryMetadata(owner, call.resultRef, { programId, invocationId: call.invocationId }).status === call.state;
        } catch { /* Retain the handle, but never infer a result from invalid evidence. */ }
      }
      if (verified) {
        if (effect && bound && pending(effect)) host.effects.settle(call.invocationId,
          { value: { resultRef: call.resultRef }, ...(call.state === 'FAILED' ? { error: 'Private nested tool failed; inspect the retained source handle' } : {}) },
          call.state as 'SUCCEEDED' | 'FAILED', call.resultRef);
        continue;
      }
      // A call identity committed before effect admission is safe to issue
      // only through a later explicit, exact-owner replay. Do not discard it.
      if (call.state === 'PREPARED' && !effect && !call.resultRef) continue;
      if (effect || call.state === 'DISPATCHED' || call.resultRef) {
        if (call.state !== 'UNKNOWN') store.internal('toolProgram.call.recovered', owner.threadId, () => {
          store.put('nestedCall', call.invocationId, owner.threadId, { ...call, state: 'UNKNOWN',
            error: { code: call.resultRef ? 'CALL_RESULT_UNVERIFIED' : 'CALL_INTERRUPTED',
              message: 'No verified committed source result is available; the read was not repeated', originalResultRef: call.resultRef } });
          return { programId, stableCallKey: call.stableCallKey, state: 'UNKNOWN', resultRef: call.resultRef };
        });
        if (effect && bound && pending(effect)) host.effects.settle(call.invocationId,
          { error: 'Program interrupted without a verified committed source result' }, 'UNKNOWN_EXTERNAL_OUTCOME');
      }
    }
    for (const { effect, attempt } of parents.values()) {
      if (!pending(effect)) continue;
      let state: 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'UNKNOWN_EXTERNAL_OUTCOME' = 'UNKNOWN_EXTERNAL_OUTCOME';
      let resultRef: string | null = null;
      if (attempt === attempts && program.state === 'SUCCEEDED' && program.resultRef) {
        try {
          if (host.results.recoveryMetadata(owner, program.resultRef, { programId }).status === 'SUCCEEDED') {
            state = 'SUCCEEDED'; resultRef = program.resultRef;
          }
        } catch { /* A terminal label without its bound receipt is not enough. */ }
      } else if (attempt === attempts && (program.state === 'FAILED' || program.state === 'CANCELLED')) state = program.state;
      host.effects.settle(effect.invocationId,
        state === 'SUCCEEDED' ? { value: { programId, resultRef } }
          : { error: state === 'UNKNOWN_EXTERNAL_OUTCOME' ? 'Program execution ended without a verified terminal receipt' : 'Program execution ended; inspect its retained source handles' },
        state, resultRef);
    }
    if (activeStates.has(program.state)) writeProgram({ ...program, state: 'UNKNOWN',
      error: { code: 'PROGRAM_INTERRUPTED', message: 'Executor state was lost; no script or Python cell was rerun', originalResultRef: program.resultRef } }, 'toolProgram.recovered');
  }
}
