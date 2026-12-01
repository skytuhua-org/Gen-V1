import { z } from 'zod';
import { digest } from '../storage/store.ts';
import { toolOwnerSchema, type ToolOwner } from './tool-effects.ts';

/** M08 managed child workspace allocation. This record is the typed boundary
 * between an exact parent approval, the current platform/profile proof and a
 * distinct application-managed worktree. It never implies that a Git worktree
 * alone is OS confinement. */
const id = z.string().min(1).max(200).regex(/^[\w:.-]+$/);
const iso = z.string().datetime();
const hex64 = z.string().regex(/^[a-f0-9]{64}$/i);

export const managedChildWorkspaceBindingV1Schema = z.strictObject({
  version: z.literal(1),
  allocationId: id,
  workId: id,
  parentThreadId: id,
  childThreadId: id,
  projectId: id,
  workspaceId: id,
  branch: z.string().min(1).max(240),
  path: z.string().min(1).max(4096),
  owner: toolOwnerSchema,
  approvalId: z.string().min(1).max(256),
  approvalCommitment: hex64,
  backendProofRef: z.string().min(1).max(256),
  profileDigest: hex64,
  state: z.enum(['ALLOCATED', 'TEARDOWN_CONFIRMED', 'RELEASED']),
  createdAt: iso,
  updatedAt: iso,
  revision: z.number().int().positive(),
});
export type ManagedChildWorkspaceBindingV1 = z.infer<typeof managedChildWorkspaceBindingV1Schema>;

export interface ManagedChildAllocationInput {
  workId: string;
  parentThreadId: string;
  childThreadId: string;
  projectId: string;
  owner: ToolOwner;
  approvalId: string;
  backendProofRef: string;
  profileDigest: string;
}

export function managedChildApprovalCommitment(input: Omit<ManagedChildAllocationInput, 'approvalId'>): string {
  return digest({
    kind: 'workspace.managedChild.allocate.v1',
    workId: input.workId,
    parentThreadId: input.parentThreadId,
    childThreadId: input.childThreadId,
    projectId: input.projectId,
    owner: input.owner,
    backendProofRef: input.backendProofRef,
    profileDigest: input.profileDigest,
  });
}
