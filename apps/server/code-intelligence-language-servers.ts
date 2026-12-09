import { execFileSync } from 'node:child_process';
import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { join } from 'node:path';
import { HarnessError } from '../../packages/contracts/index.ts';
import { fileSha256 } from '../../packages/core/security.ts';
import type { LanguageServerDescriptor } from '../../packages/core/code-intelligence.ts';

/** Approved language servers: installed executables only, never downloaded,
 * launched under the project execution profile. An absent server is
 * UNSUPPORTED — never a reason for a regex or unrestricted-shell fallback. */
const APPROVED_SERVERS: Record<string, { executable: string; argv: string[] }> = {
  typescript: { executable: 'typescript-language-server', argv: ['--stdio'] },
  javascript: { executable: 'typescript-language-server', argv: ['--stdio'] },
  python: { executable: 'pyright-langserver', argv: ['--stdio'] },
};

function installedExecutable(name: string): string | null {
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('where', [name], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      const first = out.split(/\r?\n/).find(line => line.trim());
      return first?.trim() || null;
    } catch { return null; }
  }
  for (const directory of (process.env.PATH ?? '').split(':')) {
    if (!directory) continue;
    const candidate = join(directory, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch { /* try the next PATH entry */ }
  }
  return null;
}

export function approvedLanguageServerAvailability(executionAvailable: boolean): Record<string, boolean> {
  return Object.fromEntries(Object.keys(APPROVED_SERVERS).map(language => [language, executionAvailable && installedExecutable(APPROVED_SERVERS[language]!.executable) !== null]));
}

export async function languageServerDescriptor(language: string): Promise<LanguageServerDescriptor> {
  const approved = APPROVED_SERVERS[language];
  if (!approved) throw new HarnessError('UNSUPPORTED', `No approved language server exists for "${language}".`);
  const executable = installedExecutable(approved.executable);
  if (!executable) throw new HarnessError('UNSUPPORTED', `The approved ${language} language server is not installed on this host.`);
  let configDigest: string;
  try { configDigest = await fileSha256(executable); }
  catch { throw new HarnessError('UNSUPPORTED', `The approved ${language} language server binary is unreadable on this host.`); }
  return { language, executable, argv: approved.argv, configDigest };
}
