import { accountAuthStatusSchema, type AccountAuthTarget } from '../../../packages/contracts/authentication';
import { z } from 'zod';
import type {ModelInfo} from '../../../packages/contracts';
import { authenticated, read, csrfToken } from './api';

export type AccountAuthChanged = (target: AccountAuthTarget, reason: 'completed' | 'signed-out', flowId?: string) => Promise<void>;
type AccountCatalogChanged = (target: AccountAuthTarget, reason: 'completed' | 'signed-out' | 'reconciled', flowId?: string) => Promise<void>;
const authListeners = new Set<AccountCatalogChanged>();
export const onAccountCatalogChanged = (listener: AccountCatalogChanged) => {authListeners.add(listener);return () => {authListeners.delete(listener);};};
export const notifyAccountCatalogChanged: AccountCatalogChanged = async (target, reason, flowId) => {await Promise.all([...authListeners].map(listener=>listener(target,reason,flowId)));};
export const notifyAccountAuthChanged: AccountAuthChanged = notifyAccountCatalogChanged;
export const mergeAccountModels=(current:ModelInfo[],next:ModelInfo[],target?:AccountAuthTarget)=>target?[...current.filter(model=>model.provider!==target.providerId),...next.filter(model=>model.provider===target.providerId)]:next;

const checked = <T,>(schema: z.ZodType<T>, value: unknown, message: string): T => { const parsed = schema.safeParse(value); if (!parsed.success) throw new Error(message); return parsed.data; };
const cancelPredictionsSchema = z.strictObject({ cancelled: z.boolean() });
const readAuth = async (response: Response) => checked(accountAuthStatusSchema, await read<unknown>(response), 'The account status response is invalid.');
export const getAccountAuth = (target: AccountAuthTarget, signal?: AbortSignal) => authenticated(() => fetch('/api/account-auth?' + new URLSearchParams({ providerId: target.providerId, accountId: target.accountId ?? '' }), { credentials: 'same-origin', cache: 'no-store', signal })).then(readAuth);
export const signOutAccount = (target: AccountAuthTarget) => authenticated(() => fetch('/api/account-auth/signout', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'x-harness-csrf': csrfToken }, body: JSON.stringify(target) })).then(readAuth);
export const cancelAccountPredictions = () => authenticated(() => fetch('/api/composer-prediction/cancel', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'x-harness-csrf': csrfToken }, body: '{}' })).then(async response => checked(cancelPredictionsSchema, await read<unknown>(response), 'The cancellation response is invalid.'));
