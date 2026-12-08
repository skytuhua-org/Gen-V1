import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../packages/storage/store.ts';
import { ToolAuthority, buildToolRegistry } from '../../packages/core/tool-authority.ts';
import { ToolEffectLedger } from '../../packages/core/tool-effects.ts';
import { ToolDisclosure } from '../../packages/core/tool-disclosure.ts';
import { PrivateToolResults } from '../../packages/core/tool-results.ts';
import { ToolPrograms } from '../../packages/core/tool-programs.ts';
import type { ProgramExecutionRequest, ProgramExecutor } from '../../packages/contracts/tool-program.ts';

export const toolProgramTestOwner = { threadId: 'thread', runId: 'run', epoch: 1, projectId: 'project', workspaceId: 'workspace', accountBinding: 'account' };
export const toolProgramTestHash = 'a'.repeat(64);

export function syntheticToolProgramExecutor(execute: (request: ProgramExecutionRequest) => Promise<unknown>): ProgramExecutor {
  return { proof: { backendId: 'synthetic-protocol-only', language: 'JAVASCRIPT', runtimeFingerprint: toolProgramTestHash, platform: 'synthetic', isolation: 'WASM_NO_HOST_IMPORTS', memoryScope: 'SYNTHETIC_CONTRACT', memoryLimitBytes: 134_217_728, wholeExecutorMemoryLimitBytes: null, hardMemoryLimit: true, tested: true, evidenceRef: 'CORE fixture; not platform proof' }, execute, stop: async () => {} };
}

export function openToolProgramFixture(
  executeRead: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>,
  prefix: string,
  addCleanup: (cleanup: () => Promise<void> | void) => void,
) {
  const dir = mkdtempSync(join(tmpdir(), prefix)), store = new Store(dir);
  let current = { ...toolProgramTestOwner };
  const authority = new ToolAuthority(buildToolRegistry());
  const disclosure = new ToolDisclosure(store, authority, { currentOwner: () => current, eligibleTools: ['repository_read', 'repository_log', 'file_replace_prepare'] });
  disclosure.disclose(toolProgramTestOwner, ['repository_read']);
  const results = new PrivateToolResults(store, { currentOwner: () => current });
  const effects = new ToolEffectLedger(store, authority);
  const programs = new ToolPrograms(store, { authority, disclosure, results, effects, currentOwner: () => current,
    enabled: () => true, executeRead: (call, _owner, signal) => executeRead(call.name, call.args, signal) });
  addCleanup(async () => { await programs.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { programs, store, results, effects, disclosure, setOwner: (next: typeof toolProgramTestOwner) => { current = next; } };
}

export const prepareToolProgram = (programs: ToolPrograms, executor: ProgramExecutor, extra = {}) => programs.prepare({ owner: toolProgramTestOwner, language: 'JAVASCRIPT', source: 'synthetic fixture', allowedTools: ['repository_read'], inputRefs: [], requestedAggregate: 'sum requested rows', ...extra }, executor);
