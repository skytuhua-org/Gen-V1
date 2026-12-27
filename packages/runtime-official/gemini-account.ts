import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { officialRuntimeHome } from './environment.ts';

/** Gemini CLI has no sign-out command, so its sign-in files leave this account's private folder. */
export async function geminiSignOut(dataDir: string): Promise<void> {
  for (const name of ['oauth_creds.json', 'gemini-credentials.json', 'google_accounts.json']) await rm(join(officialRuntimeHome(dataDir, 'gemini-cli'), '.gemini', name), { force: true });
}
