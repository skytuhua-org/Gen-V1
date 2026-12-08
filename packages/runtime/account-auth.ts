import { z } from 'zod';
import { HarnessError } from '../contracts/index.ts';
import { isConnectionProviderId, isOfficialRuntimeProviderId } from '../contracts/connections.ts';
import { accountAuthTargetSchema, unavailableIdentity, type AccountAuthStatus, type AccountAuthTarget } from '../contracts/authentication.ts';
import { accountResolver, beginAccountLogin, endAccountLogin, holdAccountLogin, holdAccountUse, liveAccountLease } from '../core/accounts.ts';
import type { Store } from '../storage/store.ts';
import { withAccountProfile } from './account-profile.ts';
import { createLiteralCredentialStore, type LiteralCredentialStore } from '../runtime-pi/credentials.ts';
import { probeKimiEntitlement } from '../runtime-pi/plan-keys.ts';
import { probeCopilotEntitlement, type EntitlementOutcome } from '../runtime-pi/entitlement.ts';
import { taskPaths } from '../runtime-pi/session.ts';
import { loadSdk } from '../runtime-pi/sdk.ts';
import { cursorAccountStatus, cursorLocalSignout } from '../runtime-official/cursor.ts';
import { claudeAccountStatus } from '../runtime-official/claude-account.ts';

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
    return { state: 'authenticated', identity, message: 'Claude supplied authenticated account metadata. Immutable subject identity and safe reconnect staging are unavailable; use a new local account to change users.' };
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
const accountUseEvidenceSchema = z.strictObject({
  id: accountUuidSchema,
  ...leaseEvidenceBase,
  providerId: z.string().refine(isConnectionProviderId),
  accountId: accountUuidSchema.nullable(),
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
function storedAccountUseEvidence(store: Store): z.infer<typeof accountUseEvidenceSchema>[] {
  const rows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all('accountUse') as { id: string; threadId: string | null; body: string }[];
  return rows.map(row => {
    const parsed = accountUseEvidenceSchema.safeParse(parseAccountAuthEvidence(row.body));
    if (row.threadId !== null || !parsed.success || parsed.data.id !== row.id) invalidAccountAuthEvidence();
    return parsed.data;
  });
}
const localSignout = (providerId: AccountAuthTarget['providerId']) => !isOfficialRuntimeProviderId(providerId) || providerId === 'cursor-sdk';
const unconfirmed = (error: unknown) => ['PI_CANCEL_UNCONFIRMED', 'RUNTIME_TEARDOWN_FAILED'].includes(String((error as { code?: unknown })?.code));

export async function readAccountAuth(store: Store, target: AccountAuthTarget, inspect: Probe = probe, signal?: AbortSignal): Promise<AccountAuthStatus> {
  signal?.throwIfAborted();
  const account = resolveTarget(store, target), identity = unavailableIdentity();
  const base = { ...target, localSignout: localSignout(target.providerId), lastCheckedAt: new Date().toISOString() };
  if (storedAccountUseEvidence(store).some(use => use.providerId === target.providerId && use.accountId === target.accountId && use.shutdownUnconfirmed)) return { ...base, state: 'blocked', identity, message: 'Native account cleanup is unconfirmed. This account remains blocked.' };
  const login = storedLoginLeaseEvidence(store, JSON.stringify([target.providerId, target.accountId]));
  if (login?.shutdownUnconfirmed) return { ...base, state: 'blocked', identity, message: 'Native shutdown is unconfirmed. This account remains blocked.' };
  if (liveAccountLease(login)) return { ...base, state: 'signing-in', identity, message: 'A sign-in console owns this account. An expired or closed console does not establish native cleanup.' };
  const resolver = accountResolver(store), lease = resolver.claimUse!(target.providerId, target.accountId); let release = true;
  try {
    const result = await withAccountProfile(store.dataDir, account, root => {signal?.throwIfAborted();return inspect(root, target, signal);});
    signal?.throwIfAborted();
    return { ...base, ...result, lastCheckedAt: new Date().toISOString() };
  }
  catch (error) {
    if (unconfirmed(error)) { release = false; holdAccountUse(store, lease); }
    if (release && signal?.aborted) throw error;
    return { ...base, state: (error as {code?: unknown})?.code === 'ACCOUNT_IDENTITY_MISMATCH' || !release ? 'blocked' : 'unavailable', identity, message: (error as {code?: unknown})?.code === 'ACCOUNT_IDENTITY_MISMATCH' ? 'The authenticated account differs from this private profile. Add a new local account for another user.' : !release ? 'Native account check cleanup is unconfirmed. This account remains blocked.' : 'The native account check could not confirm readiness. Complete native sign-in or retry the check.' };
  } finally { if (release) resolver.releaseUse!(lease); }
}
export async function signOutAccount(store: Store, target: AccountAuthTarget, remove = async (root: string, selected: AccountAuthTarget) => {
  if (selected.providerId === 'cursor-sdk') { await cursorLocalSignout(root); return; }
  const sdk = await loadSdk(), authPath = taskPaths(root, 'login').authPath, credentials = await createLiteralCredentialStore(authPath);
  const runtime = await sdk.ModelRuntime.create({ authPath, credentials, modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
  await runtime.logout(selected.providerId);
}): Promise<AccountAuthStatus> {
  const account = resolveTarget(store, target);
  if (!localSignout(target.providerId)) throw new HarnessError('ACCOUNT_SIGNOUT_UNSUPPORTED', 'This native provider does not expose a supported local sign-out operation. Use its official account controls.');
  const lease = beginAccountLogin(store, target.providerId, target.accountId);
  try { await withAccountProfile(store.dataDir, account, root => remove(root, target)); }
  catch (error) { if (unconfirmed(error)) holdAccountLogin(store, lease); throw new HarnessError(unconfirmed(error) ? 'RUNTIME_TEARDOWN_FAILED' : 'ACCOUNT_SIGNOUT_FAILED', unconfirmed(error) ? 'Local sign-out shutdown could not be confirmed. This account remains blocked.' : 'The provider could not complete local sign-out. Retry after native work has stopped.'); }
  finally { endAccountLogin(store, lease); }
  return { ...target, state: 'signed-out', identity: unavailableIdentity(), localSignout: true, lastCheckedAt: new Date().toISOString(), message: 'Local credentials removed. Remote sessions and provider grants were not revoked.' };
}
