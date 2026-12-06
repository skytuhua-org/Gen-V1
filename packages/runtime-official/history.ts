import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { officialRuntimeEnvironment } from './environment.ts';
import { z } from 'zod';
import { bounded, type HistoryReceipt } from './internal.ts';
import type { ManifestState } from './manifest.ts';
import { terminateProcessTree } from '../runtime-pi/process-tree.ts';
import { HarnessError } from '../contracts/index.ts';
import { TRUSTED_MODULE_PRELOAD_ARGUMENTS } from '../core/trusted-module-resolution.ts';

const historyReceiptSchema = z.strictObject({
  uuid: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
  inputIds: z.array(z.string().min(1)).min(1),
});
const historyTranscriptSchema = z.array(historyReceiptSchema);
function parseHistoryTranscript(text: string): HistoryReceipt[] {
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw new HarnessError('OFFICIAL_HISTORY_INVALID', 'Official Claude history is not valid JSON. Input delivery remains unresolved.'); }
  const parsed = historyTranscriptSchema.safeParse(value);
  if (!parsed.success) throw new HarnessError('OFFICIAL_HISTORY_INVALID', 'Official Claude history has an invalid receipt shape. Input delivery remains unresolved.');
  return parsed.data;
}

/** SDK transcript helpers run in a separate isolated home, never with host process auth state. */
export async function claudeHistory(dataDir: string, manifest: ManifestState, spawnProcess: typeof spawn = spawn): Promise<HistoryReceipt[]> {
  const child = spawnProcess(process.execPath, ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href, ...TRUSTED_MODULE_PRELOAD_ARGUMENTS, fileURLToPath(new URL('./history-command.ts', import.meta.url)), manifest.value.sessionId!, dirname(manifest.path), manifest.value.threadId], {
    cwd: dirname(manifest.path), env: officialRuntimeEnvironment(dataDir, 'claude-code'), stdio: ['ignore', 'pipe', 'ignore'], detached: process.platform !== 'win32', windowsHide: true,
  });
  const maximum = 4 * 1024 * 1024;
  const output: Buffer[] = [];
  let bytes = 0, exceeded = false;
  const finished = new Promise<void>((resolve, reject) => {
    const failed = () => reject(new HarnessError('OFFICIAL_PROCESS_IO_FAILED', 'The native Claude history connection closed unexpectedly. Input delivery remains unresolved.'));
    child.on('error', failed); child.stdout?.on('error', failed);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (exceeded) return;
      bytes += chunk.length;
      if (bytes > maximum) {
        exceeded = true;
        reject(new HarnessError('OFFICIAL_HISTORY_LIMIT', 'Official Claude history exceeds the bounded reader limit. Input delivery remains unresolved.'));
        return;
      }
      output.push(chunk);
    });
    child.once('close', code => code === 0 ? resolve() : reject(new Error('Official Claude Code history could not be read. Inputs with uncertain delivery remain unresolved.')));
  });
  try {
    await bounded(finished, 15_000, 'Official history reader timed out.');
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(output, bytes)); }
    catch { throw new HarnessError('OFFICIAL_HISTORY_ENCODING', 'Official Claude history is not valid UTF-8. Input delivery remains unresolved.'); }
    return parseHistoryTranscript(text);
  } finally { await terminateProcessTree(child); }
}
