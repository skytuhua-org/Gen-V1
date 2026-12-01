import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createContextResults } from '../packages/core/context-results.ts';
import {
  planObservationMasking,
  type MaskingCut,
  type MaskingObservation,
  type MaskingProtection,
  type MaskingRecoveryEvidence,
} from '../packages/core/context-masking-policy.ts';
import type { ToolResultHandleV1 } from '../packages/contracts/request-context.ts';

const digest = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex');
const now = 1_000;
const custodyOwner = { threadId: 'thread', workspaceId: '["workspace","project"]', accountId: 'account' };
const binding = {
  owner: { threadId: 'thread', runId: 'run', epoch: 4, workspaceId: 'workspace', modelId: 'fixture/model',
    accountId: 'account', generation: 3, instructionDigest: digest('instruction'), toolRegistryDigest: digest('schemas') },
  custodyOwner, sourceDigest: digest('ordered native source'), grantDigest: digest('current grants'), activeTailStart: 100,
  unresolved: false,
};
const observedText = 'Older authorized result — résumé 字段 😀\n'.repeat(80);
const rows = (length: number): MaskingObservation[] => Array.from({ length }, (_, index) => {
  const resultId = `native-result-${index}`, callId = `tool-call-${index}`;
  const reference: ToolResultHandleV1 = { handle: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    owner: custodyOwner, sourceInvocationId: `invocation-${index}`, digest: digest('raw-' + resultId),
    bytes: 1_600, mediaType: 'application/json', expiresAtMs: 5_000, operation: 'read-result-range' };
  return { callId, resultId, resultCallId: callId, callSequence: index * 2, resultSequence: index * 2 + 1,
    resultDigest: digest(observedText + resultId), observedBytes: Buffer.byteLength(observedText + resultId),
    state: 'COMPLETED', kind: 'READ_RETRYABLE', protections: [], reference };
});
const cutOf = (observations = rows(26)): MaskingCut => ({ binding, completePairs: true, observations });
function evidence(cut: MaskingCut): MaskingRecoveryEvidence[] {
  return cut.observations.flatMap(observation => observation.reference ? [{ binding: cut.binding,
    callId: observation.callId, resultId: observation.resultId, resultDigest: observation.resultDigest,
    reference: observation.reference }] : []);
}
const fixture = (cut = cutOf()) => ({ cut, current: cut.binding, recovery: evidence(cut), retainedObservations: 5 as const, now, cancelled: false });

const protectedClasses: MaskingProtection[] = [
  'USER_REQUIREMENT', 'DECISION', 'APPROVAL', 'OPERATION', 'UNRESOLVED_WORK', 'VERIFICATION_EVIDENCE', 'ERROR', 'CONTRADICTORY_SOURCE',
];

describe('report-only recoverable masking', () => {
  it.each([5, 10, 20] as const)('proposes exact shorter content with an authorized reference while retaining the last %i completed observations', retainedObservations => {
    const input = { ...fixture(), retainedObservations }, prior = structuredClone(input);
    const result = planObservationMasking(input);
    expect(result).toMatchObject({ status: 'SHADOW', apply: 'HOLD_MASK_APPLY', retainedObservations });
    expect(result.proposals.map(row => row.resultId).toSorted()).toEqual(input.cut.observations.slice(0, -retainedObservations).map(row => row.resultId).toSorted());
    for (const item of result.proposals) {
      const source = input.cut.observations.find(row => row.resultId === item.resultId)!;
      expect(item).toMatchObject({ callId: source.callId, callSequence: source.callSequence,
        resultSequence: source.resultSequence, resultDigest: source.resultDigest, originalBytes: source.observedBytes,
        replacementBytes: Buffer.byteLength(item.replacement), savedBytes: source.observedBytes - Buffer.byteLength(item.replacement) });
      expect(JSON.parse(item.replacement)).toMatchObject({ status: 'RETAINED_READ_RESULT', source: {
        handle: source.reference?.handle, invocationId: source.reference?.sourceInvocationId,
        digest: source.reference?.digest, totalBytes: source.reference?.bytes,
      } });
      expect(item.savedBytes).toBeGreaterThan(0);
    }
    expect(result.totalSavedContentBytes).toBe(result.proposals.reduce((sum, row) => sum + row.savedBytes, 0));
    expect(JSON.stringify(result)).not.toContain(observedText);
    expect(input).toEqual(prior);
    expect(planObservationMasking(input)).toEqual(result);
  });

  it('retains delayed earlier evidence, contradictions, protected effects, errors, and the active tail', () => {
    const original = rows(26);
    const observations = original.map((row, index) => index < protectedClasses.length
      ? { ...row, protections: [protectedClasses[index]!] }
      : index === 8 ? { ...row, state: 'FAILED' as const }
      : index === 9 ? { ...row, kind: 'OTHER' as const }
      : index === 11 ? { ...row, observedBytes: 1 } : row);
    const cut = { ...cutOf(observations), binding: { ...binding, activeTailStart: 24 } };
    const result = planObservationMasking(fixture(cut));
    expect(result.proposals.map(row => row.resultId)).toEqual(['native-result-10']);
  });

  it('retains all results from a native call group that crosses the retained tail', () => {
    const observations = rows(8).map((row, index) => index === 2 ? { ...row, callSequence: 2, resultSequence: 4 } : row);
    const cut = cutOf(observations.slice(0, 7));
    expect(planObservationMasking(fixture(cut)).proposals.map(row => row.resultId)).toEqual(['native-result-0']);
    const activeTail = { ...cutOf(observations), binding: { ...binding, activeTailStart: 4 } };
    expect(planObservationMasking(fixture(activeTail)).proposals.map(row => row.resultId)).toEqual(['native-result-0']);
  });

  it('leaves the whole cut untouched with pending tool/approval, cancellation, rewind or new tail', () => {
    const input = fixture();
    const pendingApproval = { ...input.cut, binding: { ...binding, unresolved: true } };
    const pendingTool = cutOf(input.cut.observations.map((row, index) => index === 0 ? { ...row, state: 'PENDING' } : row));
    for (const [candidate, reason] of [
      [fixture(pendingApproval), 'UNRESOLVED_WORK'], [fixture(pendingTool), 'UNRESOLVED_WORK'],
      [{ ...input, cancelled: true }, 'CANCELLED'], [{ ...input, current: null }, 'STALE_CUT'],
      [{ ...input, current: { ...binding, activeTailStart: 101 } }, 'STALE_CUT'],
      [{ ...input, current: { ...binding, sourceDigest: digest('rewind'), owner: { ...binding.owner, generation: 4 } } }, 'STALE_CUT'],
    ] as const) {
      expect(planObservationMasking(candidate)).toMatchObject({ status: 'HOLD', reason, apply: 'HOLD_MASK_APPLY', proposals: [] });
    }
  });

  it('requires a complete, ordered and unambiguous native call/result inventory', () => {
    const input = fixture();
    const change = (patch: Partial<MaskingObservation>) => cutOf(input.cut.observations.map((row, index) => index === 1 ? { ...row, ...patch } : row));
    for (const bad of [{ ...input.cut, completePairs: false }, change({ resultCallId: 'missing-call' }),
      change({ callId: input.cut.observations[0]!.callId, resultCallId: input.cut.observations[0]!.callId }),
      change({ resultId: input.cut.observations[0]!.resultId }), change({ callSequence: 4, resultSequence: 3 }),
      change({ resultSequence: 1 }), change({ resultSequence: 4 }), change({ callSequence: 0 }), change({ resultDigest: 'unknown' })]) {
      expect(planObservationMasking(fixture(bad))).toMatchObject({ status: 'HOLD', reason: 'INCOMPLETE_PAIRS', proposals: [] });
    }
  });

  it('rejects stale owner, account, grant and raw result proofs, including duplicate evidence', () => {
    const input = fixture();
    for (const current of [{ ...binding, owner: { ...binding.owner, epoch: 5 } }, { ...binding, owner: { ...binding.owner, accountId: 'other' } },
      { ...binding, custodyOwner: { ...custodyOwner, workspaceId: 'other-project' } }, { ...binding, grantDigest: digest('revoked') }]) {
      expect(planObservationMasking({ ...input, current })).toMatchObject({ status: 'HOLD', reason: 'STALE_CUT', proposals: [] });
    }
    const entry = input.recovery[0]!;
    for (const changed of [{ ...entry, resultDigest: digest('different model view') }, { ...entry, callId: 'other-call' },
      { ...entry, reference: { ...entry.reference, digest: digest('corrupt raw') } },
      { ...entry, reference: { ...entry.reference, sourceInvocationId: 'foreign invocation' } },
      { ...entry, reference: { ...entry.reference, owner: { ...custodyOwner, accountId: null } } },
      { ...entry, binding: { ...binding, grantDigest: digest('revoked') } }]) {
      expect(planObservationMasking({ ...input, recovery: [changed] }).proposals).toEqual([]);
    }
    expect(planObservationMasking({ ...input, recovery: [entry, entry] }).proposals).toEqual([]);
    expect(planObservationMasking({ ...input, recovery: [entry], now: entry.reference.expiresAtMs }).proposals).toEqual([]);
    expect(planObservationMasking({ ...input, recovery: [] }).proposals).toEqual([]);
  });

  it('requires a canonical stored v4 handle even when both host records match', () => {
    for (const handle of ['00000000-0000-0000-0000-000000000000', '00000000-0000-1000-8000-000000000000',
      '00000000-0000-4000-8000-00000000000A']) {
      const cut = cutOf(rows(6).map((row, index) => index === 0 ? { ...row, reference: { ...row.reference!, handle } } : row));
      expect(planObservationMasking(fixture(cut)).proposals).toEqual([]);
    }
  });

  it('requires the custody workspace tuple to match the native effective workspace', () => {
    const withScope = (workspaceId: string, tuple: string) => {
      const owner = { ...custodyOwner, workspaceId: tuple };
      return { ...cutOf(rows(6).map(row => ({ ...row, reference: { ...row.reference!, owner } }))),
        binding: { ...binding, owner: { ...binding.owner, workspaceId }, custodyOwner: owner } };
    };
    for (const bad of ['["different","project"]', 'not a tuple', '["workspace","project","extra"]',
      '[ "workspace", "project" ]', '["workspace",50]']) {
      expect(planObservationMasking(fixture(withScope('workspace', bad)))).toMatchObject({ status: 'HOLD', reason: 'INVALID_CUT', proposals: [] });
    }
    for (const [effective, raw] of [['workspace', '["workspace","project"]'],
      ['project:project', '[null,"project"]'], ['thread:thread', '[null,null]']] as const) {
      expect(planObservationMasking(fixture(withScope(effective, raw))).proposals).toHaveLength(1);
    }
  });

  it('consumes a current proof from the existing raw vault, withholding suggestions after missing, corrupt or revoked bytes', async () => {
    let allowed = true, expiresNow = now;
    const raw = Buffer.from('Genuine raw UTF-8 through custody 😀\n'.repeat(600));
    const stored = new Map<string, Uint8Array>();
    let installed!: ToolResultHandleV1;
    const vault = createContextResults({ now: () => expiresNow, isAuthorized: () => allowed,
      storage: { put: async (key, bytes, record) => { installed = record; stored.set(key, bytes); }, get: async key => stored.get(key) } });
    const outcome = await vault.spill({ owner: custodyOwner, invocationId: 'proven-invocation', bytes: raw, mediaType: 'text/plain', expiresAtMs: 2_000 });
    expect(outcome.status).toBe('AVAILABLE');
    const cut = cutOf(rows(6).map((row, index) => ({ ...row, reference: index === 0 ? installed : null })));
    const attestation = structuredClone(evidence(cut)[0]!);
    const compare = async (candidate = cut) => {
      // The existing vault checks the whole stored digest and authorization
      // even for a one-byte range. Recheck the independently captured record.
      const proof = await vault.read({ owner: custodyOwner, handle: attestation.reference.handle, offset: 0, length: 1 });
      const recovery = proof.status === 'OK' ? [attestation] : [];
      return planObservationMasking({ ...fixture(candidate), recovery, now: expiresNow });
    };
    expect((await compare()).proposals.map(row => row.resultId)).toEqual(['native-result-0']);
    const original = installed;
    const actualRaw = await vault.read({ owner: custodyOwner, handle: original.handle, offset: 0, length: raw.length });
    expect(actualRaw).toMatchObject({ status: 'OK', bytes: Uint8Array.from(raw), totalBytes: raw.length });
    await vault.spill({ owner: custodyOwner, invocationId: 'independent-sibling', bytes: Buffer.from('same owner, different observation'), mediaType: 'text/plain', expiresAtMs: 2_000 });
    const sibling = installed;
    expect((await vault.read({ owner: custodyOwner, handle: sibling.handle, offset: 0, length: 1 })).status).toBe('OK');
    const swapped = cutOf(cut.observations.map((row, index) => index === 0 ? { ...row, reference: sibling } : row));
    expect((await compare(swapped)).proposals).toEqual([]);
    stored.delete(original.handle);
    expect((await compare()).proposals).toEqual([]);
    stored.set(original.handle, Buffer.alloc(raw.length));
    expect((await compare()).proposals).toEqual([]);
    stored.set(original.handle, raw);
    allowed = false;
    expect((await compare()).proposals).toEqual([]);
    allowed = true;
    expiresNow = 2_000;
    expect((await compare()).proposals).toEqual([]);
  });
});
