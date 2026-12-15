import { spawn, type ChildProcess } from 'node:child_process';
import { dirname } from 'node:path';
import { HarnessError } from '../contracts/index.ts';
import { terminateProcessTree } from '../runtime-pi/process-tree.ts';
import { type DriverContext, type HistoryReceipt, type OfficialDriver } from './internal.ts';
import { secureDirectory, type ManifestState } from './manifest.ts';
import { createHostMcp } from './mcp.ts';
import { assertGoogleLogin, openGeminiAcp, type GeminiUsageContext } from './gemini-shared.ts';
export type { GeminiUsageContext } from './gemini-shared.ts';
export { geminiUsageReporter } from './gemini-shared.ts';

/** Interactive/resumable official Gemini entry. Resumable sessions dispatch to the
 * native headless resume path; everything else opens the ACP interactive driver. */
export async function openGemini(context: GeminiUsageContext, spawnProcess: typeof spawn, modelId?: string, historyOnly = false): Promise<OfficialDriver> {
  await assertGoogleLogin(context.dataDir);
  if (!context.current()) throw new HarnessError('OFFICIAL_RUN_ABORTED', 'Official run authority was revoked.');
  if(context.purpose==='prediction'&&context.manifest.value.sessionId)throw new HarnessError('PREDICTION_SESSION_UNSUPPORTED','Predictions require a fresh conversation.');
  if (context.manifest.value.sessionId && !historyOnly) return (await import('./gemini-headless.ts')).openGeminiHeadless(context, spawnProcess, modelId);
  return openGeminiAcp(context, spawnProcess, modelId, historyOnly);
}

export async function geminiHistory(dataDir: string, manifest: ManifestState, spawnProcess: typeof spawn, owner?: Pick<DriverContext, 'current' | 'ready'>): Promise<HistoryReceipt[]> {
  const native = await import('./gemini-native-history.ts');
  const receipts = await native.readGeminiNativeHistory(dataDir, manifest);
  if (receipts !== null) return receipts;
  let current = true;
  const active = () => current && (owner?.current() ?? true);
  const children = new Set<ChildProcess>();
  let driver: OfficialDriver | undefined;
  const mcp = await createHostMcp({ ctx: { threadId: manifest.value.threadId, runId: 'history', epoch: 0 }, current: active, onTool: async () => { throw new Error('History replay cannot execute host tools.'); }, tools: [] });
  try {
    await secureDirectory(dataDir, dirname(manifest.path));
    driver = await openGemini({ dataDir, taskDir: dirname(manifest.path), manifest, mcp, current: active,
      event() {}, observed: async () => [], inputIds: () => [], own(child) { children.add(child); child.once('exit', () => children.delete(child)); }, ready(value) { driver = value; owner?.ready(value); },
    }, spawnProcess, undefined, true);
    return Object.entries(manifest.value.inputs).filter(([, receipt]) => receipt.observed).map(([uuid, receipt]) => ({ uuid, inputIds: [...receipt.inputIds] }));
  } finally {
    current = false; await mcp.close(); await driver?.close();
    await Promise.all([...children].map(child => terminateProcessTree(child)));
  }
}
