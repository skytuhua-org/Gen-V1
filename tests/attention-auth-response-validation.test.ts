import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { attentionEnvelopeSchema } from '../packages/contracts/attention.ts';
import { githubAuthCancelResponseSchema, githubAuthPollResponseSchema, githubDeviceFlowResponseSchema } from '../packages/contracts/github-auth.ts';

const stamp = '2026-11-20T00:00:00.000Z';
const item = {
  id: 'event-1', threadId: 'thread-1', kind: 'thread-completed', title: 'Done', summary: 'Finished', state: 'completed',
  createdAt: stamp, updatedAt: stamp, read: false, popupDismissed: false, actionable: true,
  notificationKey: 'thread-1:completed', destination: { threadId: 'thread-1' },
};
const envelope = { items: [item], unread: 1, sequence: 7 };
const flow = { id: '123e4567-e89b-42d3-a456-426614174000', userCode: 'ABCD-EFGH', url: 'https://github.com/login/device', expiresAt: 1_800_000_000_000, interval: 5000 };

describe('attention and GitHub auth response validation', () => {
  it('accepts canonical attention and auth responses', () => {
    expect(attentionEnvelopeSchema.safeParse(envelope).success).toBe(true);
    expect(githubDeviceFlowResponseSchema.safeParse(flow).success).toBe(true);
    expect(githubAuthPollResponseSchema.safeParse({status: 'pending'}).success).toBe(true);
    expect(githubAuthPollResponseSchema.safeParse({status: 'authenticated', login: 'octo-cat'}).success).toBe(true);
    expect(githubAuthCancelResponseSchema.safeParse({status: 'cancelled'}).success).toBe(true);
  });

  it.each([
    ['foreign attention evidence', {...envelope, hostState: 'private'}],
    ['foreign item evidence', {...envelope, items: [{...item, secret: 'token'}]}],
    ['an unread count mismatch', {...envelope, unread: 0}],
    ['an oversized attention page', {...envelope, unread: 1001, items: Array.from({length: 1001}, (_, index) => ({...item, id: `event-${index}`}))}],
    ['a negative sequence', {...envelope, sequence: -1}],
  ])('rejects %s', (_name, candidate) => {
    expect(attentionEnvelopeSchema.safeParse(candidate).success).toBe(false);
  });

  it.each([
    ['foreign flow evidence', {...flow, deviceCode: 'secret'}],
    ['a foreign device URL', {...flow, url: 'https://github.example/login/device'}],
    ['an oversized polling interval', {...flow, interval: 60_001}],
    ['foreign pending evidence', {status: 'pending', accessToken: 'secret'}, githubAuthPollResponseSchema],
    ['a cancelled poll state', {status: 'cancelled'}, githubAuthPollResponseSchema],
    ['a pending cancel state', {status: 'pending'}, githubAuthCancelResponseSchema],
    ['an invalid login', {status: 'authenticated', login: 'bad_login'}, githubAuthCancelResponseSchema],
  ])('rejects %s', (_name, candidate, schema: z.ZodTypeAny = githubDeviceFlowResponseSchema) => {
    expect(schema.safeParse(candidate).success).toBe(false);
  });
});
