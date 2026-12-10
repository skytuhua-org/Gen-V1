import { HarnessError, type Thread } from '../contracts/index.ts';
import type { ToolOwner } from '../contracts/tool-effects.ts';
import type { ProgramExecutor, ProgramLimits, ToolProgramV1 } from '../contracts/tool-program.ts';
import { digest } from '../storage/store.ts';
import type { M12FlagKey } from './capability-flags.ts';
import type { RegistryEntry } from './tool-authority.ts';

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
