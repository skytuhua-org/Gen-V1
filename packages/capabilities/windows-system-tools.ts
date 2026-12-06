import {win32} from 'node:path';

/** Fixed Windows system-tool resolution. Never resolve these host authority
 * tools through PATH; a caller-controlled PATH entry must not become the host's
 * registry editor, process terminator, or PowerShell runtime. */
export function windowsSystemTool(...parts: readonly string[]): string {
  return win32.join(process.env.SystemRoot ?? String.raw`C:\Windows`, 'System32', ...parts);
}
