import {resolve} from 'node:path';
import {HarnessError, type ResourceGrant, type RunContext} from '../contracts/index.ts';
import type {AgentWorkAdmissionV1, AgentWorkRole} from '../contracts/agent-work.ts';
import type {CapabilityFlagKey} from './capability-flags.ts';

export interface CodeWorktreeProof { worktreeId: string; path: string; profileDigest: string; allocationId?: string; backendProofRef?: string }
export interface QaProof { verifierId: string }

export type AgentWorkAdmissionProofTarget = Pick<AgentWorkAdmissionV1, 'workId' | 'childThreadId' | 'approvalId' | 'allocationOperationId' | 'provisionManifest' | 'repositoryGroup'>;

export interface AgentWorkRoleProofs {
  codeWorktree?: (ctx: RunContext, target: AgentWorkAdmissionProofTarget) => Promise<CodeWorktreeProof | null> | CodeWorktreeProof | null;
  qa?: (ctx: RunContext, admission: AgentWorkAdmissionV1) => Promise<QaProof> | QaProof;
}

export type AgentWorkAuthoritySpec = Pick<AgentWorkAdmissionV1, 'role' | 'grantSubset' | 'workId' | 'childThreadId' | 'approvalId' | 'allocationOperationId' | 'provisionManifest' | 'repositoryGroup'>;

/** Tools each role may call. Anything else is denied before any effect. */
const READ_TOOLS = new Set(['repository_files', 'repository_search', 'repository_read', 'repository_status', 'repository_diff', 'repository_log', 'text_import', 'knowledge_publish', 'skills_list', 'skill_view']);
const QA_TOOLS = new Set(['verification.run', 'verification.observe', 'context.read']);
const WORKTREE_TOOLS = new Set(['worktree.read', 'worktree.write', 'worktree.git', 'worktree_read', 'worktree_write', 'worktree_git']);

function toolsForRole(role: AgentWorkRole): ReadonlySet<string> {
  switch (role) {
    case 'PLAN_READ':
    case 'RESEARCH_READ': return READ_TOOLS;
    case 'QA': return QA_TOOLS;
    case 'CODE_WORKTREE': return WORKTREE_TOOLS;
  }
  const exhaustive: never = role;
  throw new HarnessError('AGENT_TOOL_DENIED', `Unknown agent work role ${exhaustive}`);
}

/** Metadata uses the same role allowlists as the coordinator effect gate. */
export function agentWorkToolNames(role: AgentWorkRole): readonly string[] {
  return ['agent_result', 'agent_progress', ...toolsForRole(role)];
}

export function agentWorkToolAllowed(role: AgentWorkRole, name: string): boolean {
  return toolsForRole(role).has(name);
}

/** Path containment for grant paths, normalized for Windows separators and
 * case; a grant outside the proven worktree loses its writable bit. */
function pathWithin(candidate: string, root: string): boolean {
  const norm = (value: string) => resolve(value).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const parent = norm(root), child = norm(candidate);
  return child === parent || child.startsWith(parent + '/');
}

export function agentWorkRoleAvailability(input: {
  role: AgentWorkRole;
  enabled: boolean;
  isEnabled: (key: CapabilityFlagKey) => boolean;
  roleProofs?: AgentWorkRoleProofs;
}): {available: boolean; reason?: string} {
  const {role, enabled, isEnabled, roleProofs} = input;
  if (!enabled) return {available: false, reason: 'agents.workV1 disabled'};
  switch (role) {
    case 'PLAN_READ':
    case 'RESEARCH_READ': return {available: true};
    case 'CODE_WORKTREE':
      if (!isEnabled('workspace.writeDelegateV1')) return {available: false, reason: 'workspace.writeDelegateV1 disabled'};
      if (!roleProofs?.codeWorktree) return {available: false, reason: 'no managed-worktree profile proof'};
      return {available: true};
    case 'QA':
      if (!roleProofs?.qa) return {available: false, reason: 'no verification capability proof'};
      return {available: true};
  }
  const exhaustive: never = role;
  throw new HarnessError('ROLE_UNAVAILABLE', `Unknown agent work role ${exhaustive}`);
}

/** Grants the child may actually hold right now: named parent resources
 * intersected with role policy and, for CODE_WORKTREE, the proven
 * worktree's path bound. Recomputed at every dispatch so revoked or
 * re-scoped parent rights never leak into a child. */
export async function admittedAgentWorkAuthority(input: {
  ctx: RunContext;
  parentGrants: ResourceGrant[];
  spec: AgentWorkAuthoritySpec;
  denyCode: string;
  roleProofs?: AgentWorkRoleProofs;
}): Promise<{grants: ResourceGrant[]; proofMeta: Record<string, unknown>; worktreeProof: CodeWorktreeProof | null}> {
  const {ctx, parentGrants, spec, denyCode, roleProofs} = input;
  const selected = spec.grantSubset.map(id => {
    const grant = parentGrants.find(item => item.id === id);
    if (!grant) throw new HarnessError(denyCode, `Grant ${id} is not a parent-thread resource`);
    return grant;
  });
  const readOnly = spec.role === 'PLAN_READ' || spec.role === 'RESEARCH_READ';
  const proofMeta: Record<string, unknown> = {};
  if (spec.role === 'CODE_WORKTREE' && !spec.approvalId && !spec.allocationOperationId) throw new HarnessError('APPROVAL_REQUIRED', 'CODE_WORKTREE admission requires an exact parent approval');
  const worktreeProof = spec.role === 'CODE_WORKTREE' ? await roleProofs?.codeWorktree?.(ctx, {workId: spec.workId, childThreadId: spec.childThreadId, approvalId: spec.approvalId, allocationOperationId: spec.allocationOperationId, provisionManifest: spec.provisionManifest, repositoryGroup: spec.repositoryGroup}) ?? null : null;
  if (spec.role === 'CODE_WORKTREE' && worktreeProof === null) throw new HarnessError('ROLE_UNAVAILABLE', 'Role CODE_WORKTREE is unavailable: no managed-worktree profile proof');
  if (worktreeProof) proofMeta.worktree = worktreeProof;
  if (spec.role === 'QA') {
    const qaProof = await roleProofs?.qa?.(ctx, spec as AgentWorkAdmissionV1) ?? null;
    if (qaProof === null) throw new HarnessError('ROLE_UNAVAILABLE', 'Role QA is unavailable: no verification capability proof');
    proofMeta.qa = qaProof;
  }
  const allocationBound = worktreeProof?.allocationId !== undefined;
  const grants = selected.map(grant => (readOnly || (worktreeProof !== null && !allocationBound && !pathWithin(grant.path, worktreeProof.path))) ? {...grant, writable: false} : grant);
  return {grants, proofMeta, worktreeProof};
}
