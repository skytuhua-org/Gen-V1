import { isDeepStrictEqual } from 'node:util';
import { nativeCompactionPlanSchema, type NativeCompactionOwnerV1 } from '../contracts/native-compaction.ts';
import type { ContextResultOwnerV1, ToolResultHandleV1 } from '../contracts/request-context.ts';
import { MAX_TRACKED_RESULTS, RESULT_CAP_BYTES } from './context-results.ts';

export type MaskingRetentionWindow = 5 | 10 | 20;
export type MaskingProtection = 'USER_REQUIREMENT' | 'DECISION' | 'APPROVAL' | 'OPERATION' | 'UNRESOLVED_WORK'
  | 'VERIFICATION_EVIDENCE' | 'ERROR' | 'CONTRADICTORY_SOURCE';

type MaskingBinding = {
  readonly owner: NativeCompactionOwnerV1;
  /** The raw vault binds workspace/project in its own identity representation. */
  readonly custodyOwner: ContextResultOwnerV1;
  readonly sourceDigest: string;
  readonly grantDigest: string;
  readonly activeTailStart: number;
  readonly unresolved: boolean;
};

export interface MaskingObservation {
  readonly callId: string;
  readonly callSequence: number;
  readonly resultId: string;
  readonly resultCallId: string;
  readonly resultSequence: number;
  readonly resultDigest: string;
  /** Exact bytes of the model-facing result content, before any replacement. */
  readonly observedBytes: number;
  readonly state: 'COMPLETED' | 'PENDING' | 'FAILED' | 'CANCELLED';
  readonly kind: 'READ_RETRYABLE' | 'OTHER';
  readonly protections: readonly MaskingProtection[];
  readonly reference: ToolResultHandleV1 | null;
}

export interface MaskingCut {
  readonly binding: MaskingBinding;
  /** Host attestation of the complete native pair inventory in result order. */
  readonly completePairs: boolean;
  readonly observations: readonly MaskingObservation[];
}

/** Supplied by the host only after a current authorized raw-vault read has
 * verified the exact retained record, including its whole digest. Never
 * derive this from the observation body or a model-visible reference. */
export interface MaskingRecoveryEvidence {
  readonly binding: MaskingBinding;
  readonly callId: string;
  readonly resultId: string;
  readonly resultDigest: string;
  readonly reference: ToolResultHandleV1;
}

interface MaskingProposal {
  readonly callId: string;
  readonly callSequence: number;
  readonly resultId: string;
  readonly resultSequence: number;
  readonly resultDigest: string;
  readonly replacement: string;
  readonly originalBytes: number;
  readonly replacementBytes: number;
  readonly savedBytes: number;
}

type HoldReason = 'CANCELLED' | 'STALE_CUT' | 'INVALID_CUT' | 'UNRESOLVED_WORK' | 'INCOMPLETE_PAIRS';
type MaskingReport = {
  readonly apply: 'HOLD_MASK_APPLY';
  readonly retainedObservations: MaskingRetentionWindow;
  readonly proposals: readonly MaskingProposal[];
  readonly totalSavedContentBytes: number;
} & ({ readonly status: 'HOLD'; readonly reason: HoldReason } | { readonly status: 'SHADOW' });

// The same native record bound used by the protected compaction contract.
const MAX_NATIVE_RECORDS = 4096;
// Match the persisted custody key; the retrieval tool's UUID grammar is broader.
const storedHandle = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const isDigest = (value: string): boolean => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const count = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
const identifier = (value: string): boolean => typeof value === 'string' && value.length > 0 && value.length <= 1024;
const states = new Set<MaskingObservation['state']>(['COMPLETED', 'PENDING', 'FAILED', 'CANCELLED']);

function hasSameCustodyScope({ owner, custodyOwner }: MaskingBinding): boolean {
  if (custodyOwner.threadId !== owner.threadId || custodyOwner.accountId !== owner.accountId ||
      !identifier(custodyOwner.workspaceId)) return false;
  let scope: unknown;
  try { scope = JSON.parse(custodyOwner.workspaceId); } catch { return false; }
  if (!Array.isArray(scope) || scope.length !== 2 || !scope.every(value => value === null || identifier(value)) ||
      JSON.stringify(scope) !== custodyOwner.workspaceId) return false;
  // ServiceContextResults.owner stores the raw tuple. Service.requestAuthorityBasis
  // uses a project/thread scope if the thread has no managed workspace ID.
  const [workspaceId, projectId] = scope;
  return owner.workspaceId === (workspaceId ?? (projectId ? `project:${projectId}` : `thread:${owner.threadId}`));
}

function hasCompletePairs(observations: readonly MaskingObservation[]): boolean {
  const callIds = new Set<string>(), resultIds = new Set<string>();
  let callSequence = -1, resultSequence = -1;
  for (const row of observations) {
    const sameGroup = row.callSequence === callSequence;
    if (!identifier(row.callId) || !identifier(row.resultId) || row.resultCallId !== row.callId ||
        callIds.has(row.callId) || resultIds.has(row.resultId) || !isDigest(row.resultDigest) || !states.has(row.state) ||
        !count(row.callSequence) || !count(row.resultSequence) || row.resultSequence >= MAX_NATIVE_RECORDS ||
        (!sameGroup && row.callSequence <= resultSequence) ||
        row.resultSequence !== (sameGroup ? resultSequence : row.callSequence) + 1) return false;
    callIds.add(row.callId);
    resultIds.add(row.resultId);
    callSequence = row.callSequence;
    resultSequence = row.resultSequence;
  }
  return true;
}

function recoveredReference(row: MaskingObservation, evidence: MaskingRecoveryEvidence | null | undefined,
  binding: MaskingBinding, now: number): ToolResultHandleV1 | null {
  if (!row.reference || !evidence || row.callId !== evidence.callId || row.resultDigest !== evidence.resultDigest ||
      !isDeepStrictEqual(evidence.binding, binding) || !isDeepStrictEqual(evidence.reference, row.reference)) return null;
  const { reference } = evidence;
  if (!isDeepStrictEqual(reference.owner, binding.custodyOwner) || !identifier(reference.sourceInvocationId) ||
      !isDigest(reference.digest) || !count(reference.bytes) || reference.bytes < 1 || reference.bytes > RESULT_CAP_BYTES ||
      !count(reference.expiresAtMs) || reference.expiresAtMs <= now || reference.operation !== 'read-result-range' ||
      typeof reference.handle !== 'string' || !storedHandle.test(reference.handle)) return null;
  return reference;
}

/** Report proposals from one immutable, host-proved cut. This performs no
 * reads, inference, persistence or native projection. A future apply boundary
 * must independently revalidate ownership, pairs, raw custody and source CAS. */
export function planObservationMasking(input: { readonly cut: MaskingCut; readonly current: MaskingBinding | null;
  readonly recovery: readonly MaskingRecoveryEvidence[]; readonly retainedObservations: MaskingRetentionWindow;
  readonly now: number; readonly cancelled: boolean }): MaskingReport {
  const { cut, current, recovery, retainedObservations, now } = input;
  const base = { apply: 'HOLD_MASK_APPLY' as const, retainedObservations };
  const hold = (reason: HoldReason): MaskingReport => ({ ...base, status: 'HOLD', reason, proposals: [], totalSavedContentBytes: 0 });
  if (input.cancelled) return hold('CANCELLED');
  if (!current || !isDeepStrictEqual(current, cut.binding)) return hold('STALE_CUT');
  if (!nativeCompactionPlanSchema.shape.owner.safeParse(current.owner).success || !isDigest(current.sourceDigest) ||
      !isDigest(current.grantDigest) || !count(current.activeTailStart) || current.activeTailStart > MAX_NATIVE_RECORDS ||
      !hasSameCustodyScope(current) || !count(now) || ![5, 10, 20].includes(retainedObservations) ||
      recovery.length > MAX_TRACKED_RESULTS) return hold('INVALID_CUT');
  if (current.unresolved !== false) return hold('UNRESOLVED_WORK');
  if (cut.completePairs !== true || cut.observations.length > MAX_NATIVE_RECORDS || !hasCompletePairs(cut.observations)) return hold('INCOMPLETE_PAIRS');
  if (cut.observations.some(row => row.state === 'PENDING')) return hold('UNRESOLVED_WORK');

  const proofs = new Map<string, MaskingRecoveryEvidence | null>();
  for (const proof of recovery) proofs.set(proof.resultId, proofs.has(proof.resultId) ? null : proof);
  const completed = cut.observations.filter(row => row.state === 'COMPLETED');
  const completedTail = completed.slice(-retainedObservations)[0]?.resultSequence ?? 0;
  const tail = Math.min(current.activeTailStart, completedTail);
  const retainedGroup = cut.observations.find(row => row.resultSequence >= tail);
  const protectedFrom = retainedGroup ? Math.min(tail, retainedGroup.callSequence) : tail;
  const proposals: MaskingProposal[] = [];
  for (const row of completed) {
    if (row.resultSequence >= protectedFrom || row.kind !== 'READ_RETRYABLE' || !Array.isArray(row.protections) || row.protections.length ||
        !count(row.observedBytes) || row.observedBytes > RESULT_CAP_BYTES) continue;
    const reference = recoveredReference(row, proofs.get(row.resultId), current, now);
    if (!reference) continue;
    const replacement = JSON.stringify({ status: 'RETAINED_READ_RESULT',
      summary: 'The authorized full read result is available through context_result_read.',
      source: { handle: reference.handle, invocationId: reference.sourceInvocationId, digest: reference.digest, totalBytes: reference.bytes } });
    const replacementBytes = Buffer.byteLength(replacement);
    if (replacementBytes >= row.observedBytes) continue;
    proposals.push({ callId: row.callId, callSequence: row.callSequence, resultId: row.resultId, resultSequence: row.resultSequence,
      resultDigest: row.resultDigest, replacement, originalBytes: row.observedBytes, replacementBytes, savedBytes: row.observedBytes - replacementBytes });
  }
  proposals.sort((a, b) => b.savedBytes - a.savedBytes || a.resultSequence - b.resultSequence);
  return { ...base, status: 'SHADOW', proposals, totalSavedContentBytes: proposals.reduce((sum, row) => sum + row.savedBytes, 0) };
}
