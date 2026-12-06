import { attemptUsageInputV1Schema, type AttemptUsageInputV1 } from '../contracts/token-efficiency.ts';
import type { ActorRole, ToolDefinitionV1, ToolEffectRecord, ToolOwner } from '../contracts/tool-effects.ts';

export interface LoopScope {
  readonly owner: Readonly<ToolOwner>;
  readonly providerId: string;
  readonly modelId: string;
  readonly configDigest: string;
}

/** Live host-owned facts at the point of observation. A null progress witness
 * can support a local diagnostic, but supplies no proof for a recovery proposal. */
export interface LoopState {
  readonly scope: LoopScope;
  readonly verifiedProgress: string | null;
  readonly gate: 'clear' | 'approval_pending' | 'unresolved_effect';
  readonly budget: 'available' | 'unverified' | 'exhausted';
  readonly signal?: AbortSignal;
}

type StableRejection = 'STALE_REVISION' | 'PRECONDITION_FAILED' | 'INVALID_SPEC' | 'INVALID_INPUT';
type LoopDefinition = Pick<ToolDefinitionV1, 'id' | 'schemaDigest' | 'risk' | 'replayClass' | 'executorBinding'>
  & { readonly allowedRoles: readonly ActorRole[] };

export interface ToolLoopFact {
  readonly scope: LoopScope;
  readonly role: ActorRole;
  readonly definition: Readonly<LoopDefinition>;
  readonly effect: Readonly<Pick<ToolEffectRecord, 'owner' | 'invocationId' | 'attemptId' | 'toolId' |
    'definitionDigest' | 'privateArgumentCommitment' | 'state'>>;
  /** Digest of a current separately attested target revision. Result content
   * or a handle alone has no current-source authority. */
  readonly sourceDigest: string | null;
  readonly result:
    | { readonly kind: 'read'; readonly digest: string }
    | { readonly kind: 'rejected'; readonly code: StableRejection }
    | { readonly kind: 'unresolved' };
}

type Recovery = 'REFRESH_SOURCE' | 'CORRECT_INPUT' | 'INSPECT_EXISTING_EVIDENCE' | 'USE_EXISTING_RETRY_POLICY';
type LoopReport =
  | { readonly reason: 'REPEATED_READ'; readonly toolId: string; readonly count: number; readonly recovery: Recovery | null }
  | { readonly reason: 'REPEATED_REJECTION'; readonly toolId: string; readonly code: StableRejection; readonly count: number; readonly recovery: Recovery | null }
  | { readonly reason: 'RECONCILIATION_REQUIRED' | 'PROVIDER_RETRY' | 'PRE_DISPATCH_TRANSIENT'; readonly recovery: Recovery | null };
type Repetition = { readonly witness: string; count: number; proposed: boolean };

const digestPattern = /^[a-f0-9]{64}$/;
const stableRejections = new Set<StableRejection>(['STALE_REVISION', 'PRECONDITION_FAILED', 'INVALID_SPEC', 'INVALID_INPUT']);
const TRACKED_RECEIPT_LIMIT = 256;
const stamp = (value: string) => value.length > 0 && value.length <= 512;

function sameOwner(left: Readonly<ToolOwner>, right: Readonly<ToolOwner>): boolean {
  return Boolean(left.runId) && left.runId === right.runId && left.threadId === right.threadId && left.epoch === right.epoch
    && left.workspaceId === right.workspaceId && left.projectId === right.projectId && left.accountBinding === right.accountBinding;
}

function sameScope(left: LoopScope, right: LoopScope): boolean {
  return sameOwner(left.owner, right.owner) && left.providerId === right.providerId && left.modelId === right.modelId
    && left.configDigest === right.configDigest;
}

function proposalFor(result: Exclude<ToolLoopFact['result'], {kind: 'unresolved'}>): Recovery {
  if (result.kind === 'read') return 'INSPECT_EXISTING_EVIDENCE';
  return result.code === 'STALE_REVISION' || result.code === 'PRECONDITION_FAILED' ? 'REFRESH_SOURCE' : 'CORRECT_INPUT';
}

/** Private diagnostic state for one exact owner. Once the sample is full,
 * stop taking measurements for that owner. No tool, turn or permit is affected. */
export function createTokenEfficiencyLoop(scope: LoopScope, options: { readonly qualifiedCandidate?: boolean } = {}) {
  const ownerScope = structuredClone(scope);
  const qualified = options.qualifiedCandidate === true;
  const seen = new Set<string>();
  const repetitions = new Map<string, Repetition>();
  let progress: string | null = null;
  const currentOwner = (current: LoopState) => !current.signal?.aborted && sameScope(ownerScope, current.scope);
  const mayPropose = (current: LoopState) => qualified && current.gate === 'clear' && current.budget === 'available';
  const syncProgress = (current: LoopState) => {
    const verified = current.verifiedProgress && digestPattern.test(current.verifiedProgress) ? current.verifiedProgress : null;
    if (progress !== verified) repetitions.clear();
    progress = verified;
    return verified;
  };
  const remember = (key: string) => {
    if (seen.has(key) || seen.size >= TRACKED_RECEIPT_LIMIT) return false;
    seen.add(key);
    return true;
  };

  return {
    observeTool(fact: ToolLoopFact, current: LoopState): LoopReport | null {
      const { definition, effect, result } = fact;
      if (!currentOwner(current) || !sameScope(ownerScope, fact.scope) || !sameOwner(ownerScope.owner, effect.owner)
        || fact.role !== 'run' || !definition.allowedRoles.includes('run')
        || definition.id !== effect.toolId || definition.schemaDigest !== effect.definitionDigest
        || !stamp(effect.toolId) || !stamp(effect.definitionDigest) || !stamp(effect.privateArgumentCommitment)
        || !stamp(effect.invocationId) || !Number.isSafeInteger(effect.attemptId) || effect.attemptId < 1) return null;

      const receiptKey = JSON.stringify(['tool', effect.invocationId, effect.attemptId]);
      if (result.kind === 'unresolved') {
        if (effect.state !== 'UNKNOWN_EXTERNAL_OUTCOME' || !remember(receiptKey)) return null;
        syncProgress(current);
        return { reason: 'RECONCILIATION_REQUIRED', recovery: null };
      }
      if (result.kind === 'read' ? effect.state !== 'SUCCEEDED' || definition.risk !== 'READ'
        || definition.replayClass !== 'READ_RETRYABLE' || definition.executorBinding !== 'read' || !digestPattern.test(result.digest)
        : effect.state !== 'FAILED' || !stableRejections.has(result.code)) return null;
      if (!remember(receiptKey)) return null;
      const verified = syncProgress(current);

      const target = JSON.stringify([effect.toolId, effect.definitionDigest, effect.privateArgumentCommitment]);
      if (!fact.sourceDigest || !digestPattern.test(fact.sourceDigest)) {
        repetitions.delete(target);
        return null;
      }
      const witness = JSON.stringify([fact.sourceDigest, result.kind, result.kind === 'read' ? result.digest : result.code]);
      const previous = repetitions.get(target);
      if (!previous || previous.witness !== witness) {
        repetitions.set(target, { witness, count: 1, proposed: false });
        return null;
      }
      previous.count++;
      const recovery = verified && mayPropose(current) && !previous.proposed ? proposalFor(result) : null;
      if (recovery) previous.proposed = true;
      return result.kind === 'read'
        ? { reason: 'REPEATED_READ', toolId: effect.toolId, count: previous.count, recovery }
        : { reason: 'REPEATED_REJECTION', toolId: effect.toolId, code: result.code, count: previous.count, recovery };
    },

    /** The caller attests predispatch eligibility from an existing retry policy.
     * A missing ACK or a failed runtime outcome cannot supply that proof. */
    observeAttempt(candidate: AttemptUsageInputV1, current: LoopState, existingRetryAllowed = false): LoopReport | null {
      if (!currentOwner(current)) return null;
      const parsed = attemptUsageInputV1Schema.safeParse(candidate);
      if (!parsed.success) return null;
      const receipt = parsed.data;
      const { owner, binding } = receipt;
      if (receipt.taskKey !== ownerScope.owner.threadId || owner.threadId !== ownerScope.owner.threadId
        || owner.runId !== ownerScope.owner.runId || owner.epoch !== ownerScope.owner.epoch
        || binding.providerId !== ownerScope.providerId || binding.modelId !== ownerScope.modelId
        || binding.accountId !== ownerScope.owner.accountBinding || binding.configDigest !== ownerScope.configDigest
        || receipt.source === 'sdk_session_aggregate') return null;
      syncProgress(current);

      let report: LoopReport | null = null;
      if (receipt.dispatch === 'dispatch_uncertain') {
        report = { reason: 'RECONCILIATION_REQUIRED', recovery: null };
      } else if (receipt.attemptScope === 'physical_attempt') {
        if (receipt.dispatch === 'dispatched' && receipt.phase === 'retry') {
          report = { reason: 'PROVIDER_RETRY', recovery: null };
        } else if (receipt.dispatch === 'not_dispatched' && receipt.outcome === 'failed' && existingRetryAllowed === true) {
          report = { reason: 'PRE_DISPATCH_TRANSIENT', recovery: mayPropose(current) ? 'USE_EXISTING_RETRY_POLICY' : null };
        }
      }
      return report && remember(JSON.stringify(['attempt', receipt.attemptId])) ? report : null;
    },
  };
}
