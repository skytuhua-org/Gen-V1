import { z } from 'zod';
import { digest } from '../storage/store.ts';
import { toolOwnerSchema, type ToolOwner } from './tool-effects.ts';
import { provisionManifestV1Schema, repositoryGroupV1Schema, type ProvisionManifestV1, type RepositoryGroupV1 } from './workspace-checkpoints.ts';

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
  approvalCommitment: z.string().min(1).max(512),
  backendProofRef: z.string().min(1).max(256),
  profileDigest: hex64,
  state: z.enum(['ALLOCATED', 'RETAINED_DIRTY', 'TEARDOWN_CONFIRMED', 'RELEASED']),
  createdAt: iso,
  updatedAt: iso,
  repositoryGroupDigest: hex64.optional(),
  provisioning: z.strictObject({
    manifestId: id,
    copied: z.array(z.string().min(1).max(1024)).max(200),
    entries: z.array(z.strictObject({path: z.string().min(1).max(1024), copied: z.boolean(), error: z.string().max(120).optional()})).max(200),
  }).optional(),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
export type ManagedChildWorkspaceBindingV1 = z.infer<typeof managedChildWorkspaceBindingV1Schema>;

export const managedChildProvisionManifestSchema=provisionManifestV1Schema;
export const managedChildRepositoryGroupSchema=repositoryGroupV1Schema;

export interface ManagedChildAllocationInput {
  workId: string;
  parentThreadId: string;
  childThreadId: string;
  projectId: string;
  owner: ToolOwner;
  approvalId: string;
  backendProofRef: string;
  profileDigest: string;
  /** Exact reviewed non-secret setup manifest copied from the parent worktree
   * into the allocated child before admission. Omitted means no provisioning. */
  provisionManifest?: ProvisionManifestV1;
  /** Exact multi-repository group context when the parent project belongs to
   * one. Allocation still selects exactly input.projectId; siblings are never
   * inferred or granted. */
  repositoryGroup?: RepositoryGroupV1;
}

export const managedChildAllocationOperationKind='workspace.managed-child.allocate';

/** Exact user-reviewed operation payload for one allocation. The operation's
 * ordinary M02 action commitment binds these bytes to the parent owner; the
 * nested allocation commitment makes the target/profile legible and stable. */
export function managedChildAllocationOperationArgs(input:Omit<ManagedChildAllocationInput,'approvalId'>):Record<string,unknown>{
 return{
  version:1,workId:input.workId,parentThreadId:input.parentThreadId,childThreadId:input.childThreadId,projectId:input.projectId,
  ownerDigest:digest(input.owner),backendProofRef:input.backendProofRef,profileDigest:input.profileDigest,
  provisionManifestDigest:input.provisionManifest?digest(input.provisionManifest):null,
  repositoryGroupDigest:input.repositoryGroup?digest(input.repositoryGroup):null,
  allocationCommitment:managedChildApprovalCommitment(input),
 };
}

function managedChildApprovalCommitment(input: Omit<ManagedChildAllocationInput, 'approvalId'>): string {
  return digest({
    kind: 'workspace.managedChild.allocate.v1',
    workId: input.workId,
    parentThreadId: input.parentThreadId,
    childThreadId: input.childThreadId,
    projectId: input.projectId,
    owner: input.owner,
    backendProofRef: input.backendProofRef,
    profileDigest: input.profileDigest,
    provisionManifest: input.provisionManifest ?? null,
    repositoryGroup: input.repositoryGroup ?? null,
  });
}
