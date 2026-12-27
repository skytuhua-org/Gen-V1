import { z } from 'zod';
import { HarnessError } from '../contracts/index.ts';
import { accountAuthTargetSchema, unavailableIdentity, type AccountAuthStatus, type AccountAuthTarget } from '../contracts/authentication.ts';
import { accountLeaseHeld, accountResolver, beginAccountLogin, endAccountLogin } from '../core/accounts.ts';
import type { Store } from '../storage/store.ts';
import { withAccountProfile } from './account-profile.ts';
import { createLiteralCredentialStore, type LiteralCredentialStore } from '../runtime-pi/credentials.ts';
import { probeKimiEntitlement } from '../runtime-pi/plan-keys.ts';
import { probeCopilotEntitlement, type EntitlementOutcome } from '../runtime-pi/entitlement.ts';
import { taskPaths } from '../runtime-pi/session.ts';
import { loadSdk } from '../runtime-pi/sdk.ts';
import { cursorAccountStatus, cursorLocalSignout } from '../runtime-official/cursor.ts';
import { claudeAccountStatus, claudeSignOut } from '../runtime-official/claude-account.ts';
import { geminiSignOut } from '../runtime-official/gemini-account.ts';
import { discoverLocalOpenAiModels } from '../runtime-official/local-openai.ts';

export function parseAccountAuthTarget(value: unknown): AccountAuthTarget {
  const parsed = accountAuthTargetSchema.safeParse(value);
  if (!parsed.success) throw new HarnessError('INVALID_INPUT', 'Choose a provider and explicit account target.');
  return parsed.data;
}
function resolveTarget(store: Store, target: AccountAuthTarget) {
  parseAccountAuthTarget(target);
  const account = target.accountId === null ? null : accountResolver(store).get(target.accountId);
  if (target.accountId !== null && !account) throw new HarnessError('ACCOUNT_NOT_FOUND', 'Choose a saved subscription account.');
  if (account && account.providerId !== target.providerId) throw new HarnessError('ACCOUNT_PROVIDER_MISMATCH', 'This account belongs to another provider.');
  return account;
}
type Probe = (root: string, target: AccountAuthTarget, signal?: AbortSignal) => Promise<Pick<AccountAuthStatus, 'state' | 'identity' | 'message'>>;
const probe: Probe = async (root, { providerId }, signal) => {
  signal?.throwIfAborted();
  if (providerId === 'cursor-sdk') {
    const identity = await cursorAccountStatus(root, signal);
    return { state: identity ? 'authenticated' : 'signed-out', identity: identity ?? unavailableIdentity(), message: identity ? 'Cursor authenticated this user. Paid allowance is unavailable.' : 'Sign in through the private Cursor browser flow.' };
  }
  if (providerId === 'claude-code') {
    const identity = await claudeAccountStatus(root, undefined, signal);
    return { state: 'authenticated', identity, message: 'Claude confirmed this sign-in.' };
  }
  if (providerId === 'local-openai') {
    const found = (await discoverLocalOpenAiModels()).length > 0;
    return { state: found ? 'authenticated' : 'unavailable', identity: unavailableIdentity(), message: found ? 'The local server answers.' : 'No local model server answered. Start it with GEN_LOCAL_OPENAI_BASE_URL set, then check again.' };
  }
  if (providerId === 'gemini-cli') return { state: 'unknown', identity: unavailableIdentity(), message: 'The pinned Gemini ACP interface does not expose account identity or a reliable sign-in status. Use its native console.' };
  const stored = await (await createLiteralCredentialStore(taskPaths(root, 'login').authPath)).read(providerId, { signal });
  if (!stored) return { state: 'signed-out', identity: unavailableIdentity(), message: 'No supported local credential is configured. Sign in through the connection console.' };
  const checked = await entitlement(providerId, stored, signal);
  if (!checked) return { state: 'configured', identity: unavailableIdentity(), message: 'A local credential is configured. This SDK does not expose authenticated account identity; credential presence does not prove sign-in or entitlement.' };
  const { label, outcome } = checked;
  if (outcome === 'accepted') return { state: 'authenticated', identity: unavailableIdentity(), message: `${label} accepted this saved credential in an authenticated account check. Account identity, quota and per-model access are unavailable.` };
  if (outcome === 'rejected') return { state: 'rejected', identity: unavailableIdentity(), message: `${label} rejected this saved credential. Sign in again through the connection console. No app-side API billing fallback.` };
  return { state: 'unavailable', identity: unavailableIdentity(), message: `${label} could not confirm this saved credential (deadline, rate limit or provider error). Retry the check. No app-side API billing fallback.` };
};
type StoredCredential = NonNullable<Awaited<ReturnType<LiteralCredentialStore['read']>>>;
/** Bounded authenticated probes where the provider offers one; other saved credentials stay "Saved, not verified". */
async function entitlement(providerId: AccountAuthTarget['providerId'], credential: StoredCredential, signal?: AbortSignal): Promise<{ label: string; outcome: EntitlementOutcome } | undefined> {
  if (providerId === 'kimi-coding' && credential.type === 'api_key' && credential.key) return { label: 'Kimi Code', outcome: await probeKimiEntitlement(credential.key, signal) };
  if (providerId === 'github-copilot' && credential.type === 'oauth') return { label: 'GitHub Copilot', outcome: await probeCopilotEntitlement(credential, signal) };
  return undefined;
}
const accountUuidSchema = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
const leaseEvidenceBase = {
  nonce: accountUuidSchema,
  ownerPid: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  shutdownUnconfirmed: z.boolean().optional(),
};
const loginLeaseEvidenceSchema = z.strictObject({
  id: z.string().min(1).max(300),
  ...leaseEvidenceBase,
  expiresAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
function invalidAccountAuthEvidence(): never {
  throw new HarnessError('ACCOUNT_STORE_INVALID', 'Durable account state is invalid.');
}
function parseAccountAuthEvidence(body: string): unknown {
  try { return JSON.parse(body); }
  catch { invalidAccountAuthEvidence(); }
}
function storedLoginLeaseEvidence(store: Store, targetId: string): z.infer<typeof loginLeaseEvidenceSchema> | null {
  const rows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all('accountLogin') as { id: string; threadId: string | null; body: string }[];
  for (const row of rows) {
    let value: unknown;
    try { value = parseAccountAuthEvidence(row.body); }
    catch (error) {
      if (row.id === targetId) throw error;
      continue;
    }
    const claimsTarget = row.id === targetId || Boolean(value && typeof value === 'object' && !Array.isArray(value) && (value as { id?: unknown }).id === targetId);
    if (!claimsTarget) continue;
    if (row.threadId !== null) invalidAccountAuthEvidence();
    const parsed = loginLeaseEvidenceSchema.safeParse(value);
    if (!parsed.success || parsed.data.id !== row.id) invalidAccountAuthEvidence();
    return parsed.data;
  }
  return null;
}
const localSignout = (providerId: AccountAuthTarget['providerId']) => providerId !== 'local-openai';

export async function readAccountAuth(store: Store, target: AccountAuthTarget, inspect: Probe = probe, signal?: AbortSignal): Promise<AccountAuthStatus> {
  signal?.throwIfAborted();
  const account = resolveTarget(store, target), identity = unavailableIdentity();
  const base = { ...target, localSignout: localSignout(target.providerId), lastCheckedAt: new Date().toISOString() };
  if (accountLeaseHeld(storedLoginLeaseEvidence(store, JSON.stringify([target.providerId, target.accountId])))) return { ...base, state: 'signing-in', identity, message: 'A sign-in window is open for this account.' };
  const resolver = accountResolver(store), lease = resolver.claimUse!(target.providerId, target.accountId);
  try {
    const result = await withAccountProfile(store.dataDir, account, root => {signal?.throwIfAborted();return inspect(root, target, signal);});
    signal?.throwIfAborted();
    return { ...base, ...result, lastCheckedAt: new Date().toISOString() };
  }
  catch (error) {
    if (signal?.aborted) throw error;
    const changed = (error as {code?: unknown})?.code === 'ACCOUNT_IDENTITY_MISMATCH';
    return { ...base, state: changed ? 'rejected' : 'unavailable', identity, message: changed ? 'This folder now holds a different account. Sign in again.' : 'The sign-in could not be checked. Try again, or sign in again.' };
  } finally { resolver.releaseUse!(lease); }
}
export async function signOutAccount(store: Store, target: AccountAuthTarget, remove = async (root: string, selected: AccountAuthTarget) => {
  if (selected.providerId === 'cursor-sdk') { await cursorLocalSignout(root); return; }
  if (selected.providerId === 'claude-code') { await claudeSignOut(root); return; }
  if (selected.providerId === 'gemini-cli') { await geminiSignOut(root); return; }
  const sdk = await loadSdk(), authPath = taskPaths(root, 'login').authPath, credentials = await createLiteralCredentialStore(authPath);
  const runtime = await sdk.ModelRuntime.create({ authPath, credentials, modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
  await runtime.logout(selected.providerId);
}): Promise<AccountAuthStatus> {
  const account = resolveTarget(store, target);
  if (!localSignout(target.providerId)) throw new HarnessError('ACCOUNT_SIGNOUT_UNSUPPORTED', 'A local model server has no sign-in.');
  const lease = beginAccountLogin(store, target.providerId, target.accountId);
  try { await withAccountProfile(store.dataDir, account, root => remove(root, target)); }
  catch { throw new HarnessError('ACCOUNT_SIGNOUT_FAILED', 'Sign-out did not finish. Stop running chats on this account, then try again.'); }
  finally { endAccountLogin(store, lease); }
  return { ...target, state: 'signed-out', identity: unavailableIdentity(), localSignout: true, lastCheckedAt: new Date().toISOString(), message: 'Local credentials removed. Remote sessions and provider grants were not revoked.' };
}
