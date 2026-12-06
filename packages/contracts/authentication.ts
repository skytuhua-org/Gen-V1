import { z } from 'zod';
import { isConnectionProviderId, type ConnectionProviderId } from './connections.ts';
import { isAccountId } from './accounts.ts';

/** Public metadata only. A configured credential does not establish identity or entitlement. */
export interface AccountAuthTarget { providerId: ConnectionProviderId; accountId: string | null }
export interface AccountIdentity {
  availability: 'verified' | 'metadata' | 'unavailable';
  subject: string | null;
  email: string | null;
  organization: string | null;
  subscription: string | null;
}
export interface AccountAuthStatus extends AccountAuthTarget {
  state: 'signed-out' | 'configured' | 'authenticated' | 'rejected' | 'signing-in' | 'blocked' | 'unknown' | 'unavailable';
  identity: AccountIdentity;
  lastCheckedAt: string | null;
  localSignout: boolean;
  message: string;
}
export interface AccountLoginFlow extends AccountAuthTarget {
  id: string;
  state: 'opening' | 'waiting' | 'cancelling' | 'completed' | 'cancelled' | 'failed' | 'blocked';
  startedAt: string;
  updatedAt: string;
  message: string;
}
export const unavailableIdentity = (): AccountIdentity => ({ availability: 'unavailable', subject: null, email: null, organization: null, subscription: null });

const providerIdSchema = z.custom<ConnectionProviderId>(isConnectionProviderId);
const accountIdSchema = z.custom<string>(isAccountId).nullable();
const identityField = z.string().max(320).refine(value => !/[\x00-\x1f\x7f]/.test(value)).nullable();
const boundedMessage = z.string().max(2048);
export const accountAuthTargetSchema = z.strictObject({ providerId: providerIdSchema, accountId: accountIdSchema });
const accountIdentitySchema = z.strictObject({
  availability: z.enum(['verified', 'metadata', 'unavailable']),
  subject: identityField,
  email: identityField,
  organization: identityField,
  subscription: identityField,
});
export const accountAuthStatusSchema = accountAuthTargetSchema.extend({
  state: z.enum(['signed-out', 'configured', 'authenticated', 'rejected', 'signing-in', 'blocked', 'unknown', 'unavailable']),
  identity: accountIdentitySchema,
  lastCheckedAt: z.string().max(64).nullable(),
  localSignout: z.boolean(),
  message: boundedMessage,
}).strict();
export const accountLoginFlowSchema = accountAuthTargetSchema.extend({
  id: z.string().min(1).max(160),
  state: z.enum(['opening', 'waiting', 'cancelling', 'completed', 'cancelled', 'failed', 'blocked']),
  startedAt: z.string().max(64),
  updatedAt: z.string().max(64),
  message: boundedMessage,
}).strict();
