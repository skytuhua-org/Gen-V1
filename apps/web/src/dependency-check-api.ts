import { z } from 'zod';
import { authenticated, command, csrfToken, read } from './api';
import { checkedResponse } from './response-validation';
import type { Operation } from '../../../packages/contracts/index.ts';
import { dependencyScanResultSchema, type DependencyScanResult } from '../../../packages/contracts/dependency-check.ts';

export interface DependencyCapability { available: boolean; sources?: { osv: boolean; github: boolean } }
export type { DependencyFinding, DependencyScanResult } from '../../../packages/contracts/dependency-check.ts';

const operationStatusSchema = z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']);
const dependencyCapabilitySchema = z.strictObject({
  available: z.boolean(),
  sources: z.strictObject({ osv: z.boolean(), github: z.boolean() }).optional(),
});
const dependencyScanStatusSchema = z.strictObject({
  id: z.string().min(1).max(200),
  status: operationStatusSchema,
  error: z.string().max(4096).optional(),
});
const dependencyOperationSchema = z.object({
  id: z.string().min(1).max(200),
  threadId: z.string().min(1).max(200),
  revision: z.number().int().nonnegative(),
  kind: z.string().min(1).max(200),
  description: z.string(),
  args: z.record(z.string(), z.unknown()),
  resourceIds: z.array(z.string()),
  preconditions: z.record(z.string(), z.string()),
  status: operationStatusSchema,
  approved: z.boolean(),
  createdAt: z.string(),
});

const api = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/dependency-check`;
const post = async <T>(url: string, body: unknown): Promise<T> => read<T>(await authenticated(() => fetch(url, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'x-harness-csrf': csrfToken }, body: JSON.stringify(body) })));

export const dependencyCapability = async (projectId: string, threadId: string): Promise<DependencyCapability> =>
  checkedResponse(
    dependencyCapabilitySchema,
    await read<unknown>(await authenticated(() => fetch(`${api(projectId)}/capability?threadId=${encodeURIComponent(threadId)}`, { credentials: 'same-origin', cache: 'no-store' }))),
    'The dependency-check capability response is invalid.',
  );

export const dependencyResult = async (projectId: string, threadId: string, scanId?: string, cursor?: string): Promise<DependencyScanResult | null> => {
  const q = new URLSearchParams({ threadId });
  if (scanId) q.set('scanId', scanId);
  if (cursor) q.set('cursor', cursor);
  const response = await authenticated(() => fetch(`${api(projectId)}/result?${q}`, { credentials: 'same-origin', cache: 'no-store' }));
  // Only 404 represents an absent scan; 403/429/500 must surface as errors through read().
  if (response.status === 404) return null;
  return checkedResponse(
    dependencyScanResultSchema,
    await read<unknown>(response),
    'The dependency-check result response is invalid.',
  );
};

export const dependencyScanPrepare = async (projectId: string, threadId: string, sources: { github?: boolean }): Promise<Operation> =>
  checkedResponse(
    dependencyOperationSchema,
    await post<unknown>(`${api(projectId)}/scan`, { threadId, sources }),
    'The dependency-check scan prepare response is invalid.',
  ) as Operation;

export const dependencyScanRun = (projectId: string, threadId: string, operationId: string) =>
  post<unknown>(`${api(projectId)}/scan/run`, { threadId, operationId });

export const dependencyScanCancel = async (projectId: string, threadId: string, operationId: string): Promise<Operation> =>
  checkedResponse(
    dependencyOperationSchema,
    await post<unknown>(`${api(projectId)}/scan/cancel`, { threadId, operationId }),
    'The dependency-check scan cancel response is invalid.',
  ) as Operation;

export interface DependencyScanStatus { id: string; status: Operation['status']; error?: string }
export const dependencyScanStatus = async (projectId: string, threadId: string, operationId: string): Promise<DependencyScanStatus> =>
  checkedResponse(
    dependencyScanStatusSchema,
    await read<unknown>(await authenticated(() => fetch(`${api(projectId)}/scan/status?threadId=${encodeURIComponent(threadId)}&operationId=${encodeURIComponent(operationId)}`, { credentials: 'same-origin', cache: 'no-store' }))),
    'The dependency-check status response is invalid.',
  );

export const dependencyApprove = (threadId: string, operationId: string, revision: number) =>
  command('operation.approve', { operationId, revision }, threadId);

export const dependencyDecline = (threadId: string, operationId: string, revision: number) =>
  command('operation.reject', { operationId, revision }, threadId);
