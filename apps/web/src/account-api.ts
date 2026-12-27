import { accountAuthStatusSchema, type AccountAuthTarget } from '../../../packages/contracts/authentication';
import { z } from 'zod';
import type {ModelInfo,Snapshot} from '../../../packages/contracts';
import {isConnectionProviderId} from '../../../packages/contracts/connections';
import {command, postJson, getJson} from './api';
import {splitModelKey} from './model-key';

export type AccountAuthChanged = (target: AccountAuthTarget, reason: 'completed' | 'signed-out', flowId?: string) => Promise<void>;
type AccountCatalogChanged = (target: AccountAuthTarget, reason: 'completed' | 'signed-out' | 'reconciled', flowId?: string) => Promise<void>;
const authListeners = new Set<AccountCatalogChanged>();
export const onAccountCatalogChanged = (listener: AccountCatalogChanged) => {authListeners.add(listener);return () => {authListeners.delete(listener);};};
export const notifyAccountCatalogChanged: AccountCatalogChanged = async (target, reason, flowId) => {await Promise.all([...authListeners].map(listener=>listener(target,reason,flowId)));};
export const notifyAccountAuthChanged: AccountAuthChanged = notifyAccountCatalogChanged;
export const mergeAccountModels=(current:ModelInfo[],next:ModelInfo[],target?:AccountAuthTarget)=>target?[...current.filter(model=>model.provider!==target.providerId||(model.accountId??null)!==target.accountId),...next]:next;

const checked = <T,>(schema: z.ZodType<T>, value: unknown, message: string): T => { const parsed = schema.safeParse(value); if (!parsed.success) throw new Error(message); return parsed.data; };
const checkAuth = (value: unknown) => checked(accountAuthStatusSchema, value, 'The account status response is invalid.');
export const getAccountAuth = (target: AccountAuthTarget, signal?: AbortSignal) => getJson<unknown>('/api/account-auth?' + new URLSearchParams({ providerId: target.providerId, accountId: target.accountId ?? '' }), signal).then(checkAuth);
export const signOutAccount = (target: AccountAuthTarget) => postJson<unknown>('/api/account-auth/signout', target).then(checkAuth);
/** New chats start with the last picked model, on the account it was picked from. */
export async function saveDefaultModel(key: string, settings: Pick<Snapshot['settings'], 'selectedAccounts'>): Promise<void> {
  const { modelId, accountId } = splitModelKey(key), providerId = modelId.split('/')[0];
  if (isConnectionProviderId(providerId) && (settings.selectedAccounts?.[providerId] ?? null) !== accountId) await command('account.select', { providerId, accountId });
  await command('settings.update', { modelId });
}
