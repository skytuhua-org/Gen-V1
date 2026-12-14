import { accountAuthStatusSchema, type AccountAuthTarget } from '../../../packages/contracts/authentication';
import { z } from 'zod';
import type {ModelInfo} from '../../../packages/contracts';
import {postJson, getJson} from './api';

export type AccountAuthChanged = (target: AccountAuthTarget, reason: 'completed' | 'signed-out', flowId?: string) => Promise<void>;
type AccountCatalogChanged = (target: AccountAuthTarget, reason: 'completed' | 'signed-out' | 'reconciled', flowId?: string) => Promise<void>;
const authListeners = new Set<AccountCatalogChanged>();
export const onAccountCatalogChanged = (listener: AccountCatalogChanged) => {authListeners.add(listener);return () => {authListeners.delete(listener);};};
export const notifyAccountCatalogChanged: AccountCatalogChanged = async (target, reason, flowId) => {await Promise.all([...authListeners].map(listener=>listener(target,reason,flowId)));};
export const notifyAccountAuthChanged: AccountAuthChanged = notifyAccountCatalogChanged;
export const mergeAccountModels=(current:ModelInfo[],next:ModelInfo[],target?:AccountAuthTarget)=>target?[...current.filter(model=>model.provider!==target.providerId),...next.filter(model=>model.provider===target.providerId)]:next;

const checked = <T,>(schema: z.ZodType<T>, value: unknown, message: string): T => { const parsed = schema.safeParse(value); if (!parsed.success) throw new Error(message); return parsed.data; };
const cancelPredictionsSchema = z.strictObject({ cancelled: z.boolean() });
const checkAuth = (value: unknown) => checked(accountAuthStatusSchema, value, 'The account status response is invalid.');
export const getAccountAuth = (target: AccountAuthTarget, signal?: AbortSignal) => getJson<unknown>('/api/account-auth?' + new URLSearchParams({ providerId: target.providerId, accountId: target.accountId ?? '' }), signal).then(checkAuth);
export const signOutAccount = (target: AccountAuthTarget) => postJson<unknown>('/api/account-auth/signout', target).then(checkAuth);
export const cancelAccountPredictions = () => postJson<unknown>('/api/composer-prediction/cancel').then(value => checked(cancelPredictionsSchema, value, 'The cancellation response is invalid.'));
