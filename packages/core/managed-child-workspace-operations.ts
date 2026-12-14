import { digest } from '../contracts/digest.ts';
import type { ManagedChildAllocationInput } from '../contracts/managed-child-workspace.ts';

/** Host-side construction of the exact user-reviewed managed-child allocation
 * payload. Contracts carry only the schemas/types; the commitment computation
 * lives here so the contracts layer stays a pure schema leaf. Byte-for-byte
 * semantics are unchanged from the pre-move implementation: the same canonical
 * digest input produces the same approval commitment. */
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
