import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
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

const EXECUTABLE_PROBE_TIMEOUT_MS = 5_000;
const EXECUTABLE_PROBE_MAX_BYTES = 64 * 1024;
const EXECUTABLE_CACHE_TTL_MS = 30_000;
const EXECUTABLE_CACHE_MAX_ENTRIES = 32;

const executableCache = new Map<string, { value: string | null; expiresAt: number }>();

function lookupWindowsExecutable(name: string): Promise<string | null> {
  return new Promise(resolve => {
    execFile(
      'where',
      [name],
      { encoding: 'utf8', windowsHide: true, timeout: EXECUTABLE_PROBE_TIMEOUT_MS, maxBuffer: EXECUTABLE_PROBE_MAX_BYTES },
      (error, stdout) => {
        if (error) { resolve(null); return; }
        const first = stdout.split(/\r?\n/).find(line => line.trim());
        resolve(first?.trim() || null);
      },
    );
  });
}

async function probeExecutable(name: string): Promise<string | null> {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return null;
  if (process.platform === 'win32') return lookupWindowsExecutable(name);
  for (const directory of (process.env.PATH ?? '').split(':')) {
    if (!directory) continue;
    const candidate = join(directory, name);
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch { /* try the next PATH entry */ }
  }
  return null;
}

async function installedExecutable(name: string): Promise<string | null> {
  const now = Date.now();
  const key = `${process.platform}\0${process.env.PATH ?? ''}\0${name}`;
  const cached = executableCache.get(key);
  if (cached && cached.expiresAt > now) return cached.value;
  if (cached) executableCache.delete(key);
  const value = await probeExecutable(name);
  if (executableCache.size >= EXECUTABLE_CACHE_MAX_ENTRIES) {
    const oldest = executableCache.keys().next().value;
    if (oldest !== undefined) executableCache.delete(oldest);
  }
  executableCache.set(key, { value, expiresAt: now + EXECUTABLE_CACHE_TTL_MS });
  return value;
}

export async function approvedLanguageServerAvailability(executionAvailable: boolean): Promise<Record<string, boolean>> {
  if (!executionAvailable) {
    return Object.fromEntries(Object.keys(APPROVED_SERVERS).map(language => [language, false]));
  }
  const entries = await Promise.all(
    Object.keys(APPROVED_SERVERS).map(async language => [
      language,
      (await installedExecutable(APPROVED_SERVERS[language]!.executable)) !== null,
    ] as const),
  );
  return Object.fromEntries(entries);
}

export async function languageServerDescriptor(language: string): Promise<LanguageServerDescriptor> {
  const approved = APPROVED_SERVERS[language];
  if (!approved) throw new HarnessError('UNSUPPORTED', `No approved language server exists for "${language}".`);
  const executable = await installedExecutable(approved.executable);
  if (!executable) throw new HarnessError('UNSUPPORTED', `The approved ${language} language server is not installed on this host.`);
  let configDigest: string;
  try { configDigest = await fileSha256(executable); }
  catch { throw new HarnessError('UNSUPPORTED', `The approved ${language} language server binary is unreadable on this host.`); }
  return { language, executable, argv: approved.argv, configDigest };
}
