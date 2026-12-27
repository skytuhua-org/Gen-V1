import { spawn, type ChildProcess } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { HarnessError } from '../contracts/index.ts';
import type { AccountIdentity } from '../contracts/authentication.ts';
import { terminateProcessTree } from '../runtime-pi/process-tree.ts';
import { asyncQueue, bounded } from './internal.ts';
import { officialRuntimeCommand, officialRuntimeEnvironment, officialRuntimeHome } from './environment.ts';
import { discoverLocalOpenAiModels } from './local-openai.ts';
import { secureDirectory } from './manifest.ts';
import { assertClaudeSubscription, type ClaudeSdk } from './claude.ts';
import { bindOfficialIdentity, claudeIdentity, forgetOfficialIdentity } from './account-identity.ts';

/** Query initialization only: the prompt stream remains empty and no tools exist. */
export async function claudeAccountStatus(dataDir: string, sdk?: ClaudeSdk, signal?: AbortSignal): Promise<AccountIdentity> {
  signal?.throwIfAborted();
  sdk ??= await import('@anthropic-ai/claude-agent-sdk');
  const home = await secureDirectory(dataDir, officialRuntimeHome(dataDir, 'claude-code'));
  const children: ChildProcess[] = [], input = asyncQueue<SDKUserMessage>();
  let query: ReturnType<ClaudeSdk['query']> | undefined;
  try {
  signal?.throwIfAborted();
  query = sdk.query({ prompt: input, options: {
    cwd: home, env: officialRuntimeEnvironment(dataDir, 'claude-code'), pathToClaudeCodeExecutable: officialRuntimeCommand('claude-code').file,
    tools: [], mcpServers: {}, settingSources: [], strictMcpConfig: true, skills: [], plugins: [], agents: {}, persistSession: false,
    spawnClaudeCodeProcess(options) { const child = spawn(options.command, options.args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' }); children.push(child); child.on('error', () => {}); child.stdin?.on('error', () => {}); child.stdout?.on('error', () => {}); child.stderr?.on('error', () => {}); child.stderr?.resume(); return child as ReturnType<NonNullable<import('@anthropic-ai/claude-agent-sdk').Options['spawnClaudeCodeProcess']>>; },
  } });
    const account = await bounded(query.accountInfo(), 15_000, 'Claude account check timed out.', signal); signal?.throwIfAborted(); assertClaudeSubscription(account);
    const identity = claudeIdentity(account); await bindOfficialIdentity(dataDir, 'claude-code', identity); return identity;
  } finally {
    input.close();
    try { if (query) { await bounded(query.interrupt().catch(() => {}), 1000, 'Claude account check close grace elapsed.').catch(() => {}); query.close(); } }
    finally {
      const results = await Promise.allSettled(children.map(child => terminateProcessTree(child)));
      if (results.some(result => result.status === 'rejected')) throw new HarnessError('RUNTIME_TEARDOWN_FAILED', 'The Claude account check did not close completely.');
    }
  }
}

/** Claude Code removes its own saved sign-in from this account's private folder. */
export async function claudeSignOut(dataDir: string): Promise<void> {
  const home = await secureDirectory(dataDir, officialRuntimeHome(dataDir, 'claude-code'));
  const child = spawn(officialRuntimeCommand('claude-code').file, ['auth', 'logout'], { cwd: home, env: officialRuntimeEnvironment(dataDir, 'claude-code'), stdio: 'ignore', windowsHide: true });
  const code = await bounded(new Promise<number | null>((accept, reject) => { child.once('error', reject); child.once('exit', accept); }), 15_000, 'Claude sign-out timed out.').finally(() => { if (child.exitCode === null) child.kill(); });
  if (code !== 0) throw new HarnessError('ACCOUNT_SIGNOUT_FAILED', 'Claude could not sign out.');
  await forgetOfficialIdentity(dataDir, 'claude-code');
}

/** Gemini CLI has no sign-out command, so its sign-in files leave this account's private folder. */
export async function geminiSignOut(dataDir: string): Promise<void> {
  const folder = await secureDirectory(dataDir, join(officialRuntimeHome(dataDir, 'gemini-cli'), '.gemini'));
  for (const name of ['oauth_creds.json', 'gemini-credentials.json', 'google_accounts.json']) await rm(join(folder, name), { force: true });
}

/** A local server has no sign-in: it is ready when it offers a model. */
export const localServerReady = async (): Promise<boolean> => (await discoverLocalOpenAiModels()).length > 0;
