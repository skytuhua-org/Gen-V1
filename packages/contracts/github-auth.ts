import { z } from 'zod';

export const GITHUB_DEVICE_URL = 'https://github.com/login/device';
const login = z.string().regex(/^[A-Za-z0-9-]{1,100}$/);

export const githubDeviceFlowResponseSchema = z.strictObject({
  id: z.string().uuid(),
  userCode: z.string().min(1).max(40),
  url: z.literal(GITHUB_DEVICE_URL),
  expiresAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  interval: z.number().int().min(1000).max(60_000),
});
export const githubAuthPollResponseSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('pending') }),
  z.strictObject({ status: z.literal('authenticated'), login }),
]);
export const githubAuthCancelResponseSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('cancelled') }),
  z.strictObject({ status: z.literal('authenticated'), login }),
]);
export type GitHubDeviceFlowResponse = z.infer<typeof githubDeviceFlowResponseSchema>;
export type GitHubAuthPollResponse = z.infer<typeof githubAuthPollResponseSchema>;
export type GitHubAuthCancelResponse = z.infer<typeof githubAuthCancelResponseSchema>;
