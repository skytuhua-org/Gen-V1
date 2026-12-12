import { z } from 'zod';
import {
  secretScanPreflightRequestSchema,
  secretScanPreflightResponseSchema,
  secretApprovalRequestSchema,
  secretApprovalResponseSchema,
} from '../../../packages/contracts/workspace-secret-scan.ts';
import {postJson} from './api.ts';

export type SecretScanPreflightRequest = z.infer<typeof secretScanPreflightRequestSchema>;
export type SecretScanPreflightResponse = z.infer<typeof secretScanPreflightResponseSchema>;
export type SecretApprovalRequest = z.infer<typeof secretApprovalRequestSchema>;
export type SecretApprovalResponse = z.infer<typeof secretApprovalResponseSchema>;
export type SecretScanFinding = SecretScanPreflightResponse['result']['findings'][number];
export type SecretScanResult = SecretScanPreflightResponse['result'];

// R10: approvals exist only through these authenticated user-driven routes.
// The renderer validates response shapes before trusting them; a same-origin
// bug or hostile payload must not propagate malformed finding rows.

function post<T>(path: string, input: unknown, parse: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
  return postJson<unknown>(path, input, signal).then((value) => parse.parse(value));
}

export function preflightSecretScan(projectId: string, input: SecretScanPreflightRequest, signal?: AbortSignal): Promise<SecretScanPreflightResponse> {
  secretScanPreflightRequestSchema.parse(input);
  return post(`/api/projects/${encodeURIComponent(projectId)}/secret-scan`, input, secretScanPreflightResponseSchema, signal);
}

export function approveSecretScan(projectId: string, input: SecretApprovalRequest, signal?: AbortSignal): Promise<SecretApprovalResponse> {
  secretApprovalRequestSchema.parse(input);
  return post(`/api/projects/${encodeURIComponent(projectId)}/secret-scan/approve`, input, secretApprovalResponseSchema, signal);
}
