import { describe, expect, it } from 'vitest';
import type { ToolResultHandleV1 } from '../packages/contracts/request-context.ts';
import {
  collectReadBatch, reuseReadResult, type AdmittedRead, type CurrentReadAuthority,
} from '../packages/core/read-batch-policy.ts';

const nowMs = 100;
const sha = 'a'.repeat(64);
const owner = { threadId: 'thread', runId: 'run', epoch: 2, workspaceId: 'workspace', projectId: 'project', accountBinding: 'account' };
const grant = { fingerprint: 'grant-after-admission' };
const definition = { id: 'repository_read', schemaDigest: 'schema', risk: 'READ', replayClass: 'READ_RETRYABLE',
  allowedRoles: ['run'], executorBinding: 'read' } as const;
const context = { owner, role: 'run', configDigest: 'cfg', catalogDigest: 'catalog' } as const;

function admission(id: string): AdmittedRead {
  return {
    effect: { invocationId: id, effectId: `effect-${id}`, toolId: definition.id, definitionDigest: definition.schemaDigest,
      owner, privateArgumentCommitment: 'canonical-repository-args', state: 'DISPATCHED' },
    definition, authority: { role: 'run', configDigest: 'cfg', catalogDigest: 'catalog', grantFingerprint: grant.fingerprint },
    deadlineMs: 200,
  };
}

function current(ids: readonly string[]): CurrentReadAuthority {
  return { ...context, grantFingerprints: new Map(ids.map(id => [id, grant.fingerprint])) };
}

const reply = (id: string, text = id) => ({ invocationId: id, effectId: `effect-${id}`, state: 'SUCCEEDED' as const, modelText: text });
const failure = (id: string) => ({ invocationId: id, effectId: `effect-${id}`, state: 'FAILED' as const });
const collect = (ids: string[], settled: Parameters<typeof collectReadBatch>[0]['settled'], maxBytes = 1_200) =>
  collectReadBatch({ reads: ids.map(admission), settled, current: current(ids), nowMs, maxBytes });

describe('admitted read batch', () => {
  it('keeps independently settled successes and errors in admission order', () => {
    const outcome = collect(['first', 'second', 'third'], [reply('third', '⑶'), failure('second'), reply('first', '①')]);
    expect(outcome).toMatchObject({ status: 'READY', modelValue: [
      { invocationId: 'first', status: 'SUCCEEDED', text: '①' },
      { invocationId: 'second', status: 'FAILED' },
      { invocationId: 'third', status: 'SUCCEEDED', text: '⑶' },
    ] });
    expect(outcome.utf8Bytes).toBe(Buffer.byteLength(JSON.stringify(outcome.modelValue)));
  });

  it('refuses empty or fifth-item batches and leaves all inputs untouched', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const settled = ids.map(id => Object.freeze(reply(id)));
    Object.freeze(settled);
    expect(collect(ids.slice(0, 4), settled.slice(0, 4)).status).toBe('READY');
    expect(collect(ids, settled)).toEqual({ status: 'LIMIT', modelValue: null, utf8Bytes: 0 });
    expect(collect([], [])).toEqual({ status: 'LIMIT', modelValue: null, utf8Bytes: 0 });
    expect(settled).toEqual(ids.map(id => reply(id)));
  });

  it('refuses duplicate or foreign evidence and never exposes a pending or uncertain result', () => {
    expect(collect(['a', 'a'], [reply('a')]).status).toBe('HOLD_AUTHORITY');
    expect(collect(['a'], [reply('a'), reply('a')]).status).toBe('HOLD_AUTHORITY');
    expect(collect(['a'], [reply('a'), reply('foreign')]).status).toBe('HOLD_AUTHORITY');
    expect(collect(['a'], [{ ...reply('a'), effectId: 'another-effect' }]).status).toBe('HOLD_AUTHORITY');
    expect(collect(['a'], []).status).toBe('PENDING');
    expect(collect(['a'], [{ ...reply('a'), state: 'UNKNOWN_EXTERNAL_OUTCOME' }])).toEqual({
      status: 'HOLD_AUTHORITY', modelValue: null, utf8Bytes: 0,
    });
    const malformed = { ...reply('a'), state: 'success<script>' as 'SUCCEEDED' };
    expect(collect(['a'], [malformed])).toEqual({ status: 'HOLD_AUTHORITY', modelValue: null, utf8Bytes: 0 });
  });

  it('drops one revoked or late result while retaining the independently current error', () => {
    const inputs = { reads: [admission('a'), { ...admission('b'), deadlineMs: nowMs }, admission('c')],
      settled: [reply('a', 'revoked bytes'), reply('b', 'late bytes'), failure('c')],
      current: current(['b', 'c']), nowMs, maxBytes: 1_200 };
    expect(collectReadBatch(inputs)).toMatchObject({ status: 'READY', modelValue: [
      { invocationId: 'a', status: 'DENIED' }, { invocationId: 'b', status: 'EXPIRED' }, { invocationId: 'c', status: 'FAILED' },
    ] });
    expect(JSON.stringify(collectReadBatch(inputs))).not.toContain('bytes');
  });

  it('suppresses the entire previous owner result on cancel or owner drift', () => {
    const base = { reads: [admission('a')], settled: [reply('a', 'private')], current: current(['a']), nowMs, maxBytes: 1_200 };
    const cancelled = { status: 'CANCELLED', modelValue: null, utf8Bytes: 0 };
    expect(collectReadBatch({ ...base, signal: AbortSignal.abort() })).toEqual(cancelled);
    for (const drift of [{ threadId: 'other' }, { accountBinding: 'other' }, { workspaceId: 'other' }, { projectId: 'other' }, { epoch: 3 }, { runId: 'other' }]) {
      expect(collectReadBatch({ ...base, current: { ...base.current, owner: { ...owner, ...drift } } })).toEqual(cancelled);
    }
  });

  it.each(['planning_child', 'side', 'background_read'] as const)('rejects the %s role and never batches a write', role => {
    const base = { reads: [admission('a')], settled: [reply('a')], current: current(['a']), nowMs, maxBytes: 1_200 };
    expect(collectReadBatch({ ...base, current: { ...base.current, role } }).status).toBe('HOLD_AUTHORITY');
    const write = { ...admission('a'), definition: { ...definition, risk: 'WORKSPACE_WRITE' as const } };
    expect(collectReadBatch({ ...base, reads: [write] }).status).toBe('HOLD_AUTHORITY');
  });

  it('rejects otherwise read-named network and process-bound definitions', () => {
    const base = { settled: [reply('a')], current: current(['a']), nowMs, maxBytes: 1_200 };
    for (const change of [{ executorBinding: 'network' }, { replayClass: 'PROCESS_BOUND' as const }]) {
      const unsupported = { ...admission('a'), definition: { ...definition, ...change } };
      expect(collectReadBatch({ ...base, reads: [unsupported] }).status).toBe('HOLD_AUTHORITY');
    }
  });

  it('measures the total UTF-8 envelope, reports an oversized item and keeps later outcomes', () => {
    const result = collect(['a', 'b', 'c'], [reply('a', '🐾'.repeat(400)), failure('b'), reply('c', '内')], 200);
    expect(result).toMatchObject({ status: 'READY', modelValue: [
      { invocationId: 'a', status: 'RESULT_OMITTED' }, { invocationId: 'b', status: 'FAILED' },
      { invocationId: 'c', status: 'SUCCEEDED', text: '内' },
    ] });
    expect(result.utf8Bytes).toBeLessThanOrEqual(200);
    expect(result.utf8Bytes).toBe(Buffer.byteLength(JSON.stringify(result.modelValue)));
    expect(collect(['a'], [reply('a')], 5)).toEqual({ status: 'LIMIT', modelValue: null, utf8Bytes: 0 });
  });

  it('keeps the model envelope ceiling at four canonical preview windows', () => {
    expect(collect(['a'], [reply('a')], 64 * 1024).status).toBe('READY');
    expect(collect(['a'], [reply('a')], 64 * 1024 + 1)).toEqual({ status: 'LIMIT', modelValue: null, utf8Bytes: 0 });
  });

  it('distinguishes missing successful output from known text omitted for size', () => {
    const outcome = collect(['a', 'b'], [{ invocationId: 'a', effectId: 'effect-a', state: 'SUCCEEDED' }, reply('b', '🐾'.repeat(400))], 160);
    expect(outcome).toMatchObject({ status: 'READY', modelValue: [
      { invocationId: 'a', status: 'RESULT_UNAVAILABLE' }, { invocationId: 'b', status: 'RESULT_OMITTED' },
    ] });
  });
});

const handle: ToolResultHandleV1 = {
  handle: '6b1a3539-a649-48b0-a444-3bc0fab3af03', sourceInvocationId: 'canonical-result-invocation', digest: 'b'.repeat(64),
  mediaType: 'application/json', bytes: 400, expiresAtMs: 220, operation: 'read-result-range',
  owner: { threadId: owner.threadId, accountId: owner.accountBinding, workspaceId: JSON.stringify([owner.workspaceId, owner.projectId]) },
};
const revision = { revision: 'r17', sha256: sha };
const old = admission('previous');
const custodyLink = { effectId: old.effect.effectId, effectInvocationId: old.effect.invocationId, source: revision,
  sourceInvocationId: handle.sourceInvocationId, handle: handle.handle, resultDigest: handle.digest };
const prior = { read: { ...old, effect: { ...old.effect, state: 'SUCCEEDED' as const } }, source: revision, reference: handle, custodyLink };
const next = admission('fresh');
const repeat = { ...next, effect: { ...next.effect, state: 'PREPARED' as const } };
const reuse = { prior, fresh: repeat, current: current(['fresh']), currentSource: revision, authorizedReference: handle, nowMs };

describe('admitted read result reuse', () => {
  it('returns only the matching recoverable reference after a separate current admission', () => {
    expect(reuseReadResult(reuse)).toEqual({
      handle: handle.handle, digest: handle.digest, mediaType: handle.mediaType, bytes: handle.bytes,
    });
  });

  it('does not substitute a cached result after the fresh effect has dispatched', () => {
    expect(reuseReadResult({ ...reuse, fresh: next })).toBeNull();
  });

  it('requires fresh source identity and matches both revision and bytes', () => {
    expect(reuseReadResult({ ...reuse, currentSource: null })).toBeNull();
    expect(reuseReadResult({ ...reuse, currentSource: { ...revision, revision: 'r18' } })).toBeNull();
    expect(reuseReadResult({ ...reuse, currentSource: { ...revision, sha256: 'c'.repeat(64) } })).toBeNull();
  });

  it('rejects substitution of another authorized same-owner result for the stored effect linkage', () => {
    const sibling = { ...handle, handle: '14a89a0c-1466-42bf-ab1c-362378bae5b3', sourceInvocationId: 'another-canonical-result',
      digest: 'd'.repeat(64) };
    expect(reuseReadResult({ ...reuse, prior: { ...prior, reference: sibling }, authorizedReference: sibling })).toBeNull();
    const otherEffect = { ...custodyLink, effectInvocationId: 'another-effect-invocation' };
    expect(reuseReadResult({ ...reuse, prior: { ...prior, custodyLink: otherEffect } })).toBeNull();
    const editedSource = { ...custodyLink, source: { ...revision, sha256: 'd'.repeat(64) } };
    expect(reuseReadResult({ ...reuse, prior: { ...prior, custodyLink: editedSource } })).toBeNull();
  });

  it('requires the same current canonical handle and rejects revocation, expiry and cancellation', () => {
    expect(reuseReadResult({ ...reuse, authorizedReference: null })).toBeNull();
    expect(reuseReadResult({ ...reuse, authorizedReference: { ...handle, digest: sha } })).toBeNull();
    const expired = { ...handle, expiresAtMs: nowMs };
    expect(reuseReadResult({ ...reuse, prior: { ...prior, reference: expired }, authorizedReference: expired })).toBeNull();
    expect(reuseReadResult({ ...reuse, current: current([]) })).toBeNull();
    expect(reuseReadResult({ ...reuse, signal: AbortSignal.abort() })).toBeNull();
    const malformed = { ...handle, mediaType: 'application/octet-stream' };
    expect(reuseReadResult({ ...reuse, prior: { ...prior, reference: malformed }, authorizedReference: malformed })).toBeNull();
    const otherResult = { ...handle, sourceInvocationId: 'another result of this run' };
    expect(reuseReadResult({ ...reuse, authorizedReference: otherResult })).toBeNull();
    expect(reuseReadResult({ ...reuse, fresh: { ...repeat, deadlineMs: nowMs } })).toBeNull();
    expect(reuseReadResult({ ...reuse, fresh: { ...repeat, effect: { ...repeat.effect, effectId: prior.read.effect.effectId } } })).toBeNull();
  });

  it('requires exact schema, arguments, configuration and both original and fresh owner/grant identity', () => {
    expect(reuseReadResult({ ...reuse, fresh: { ...repeat, effect: { ...repeat.effect, privateArgumentCommitment: 'changed' } } })).toBeNull();
    const schemaChanged = { ...repeat, definition: { ...definition, schemaDigest: 'changed' }, effect: { ...repeat.effect, definitionDigest: 'changed' } };
    expect(reuseReadResult({ ...reuse, fresh: schemaChanged })).toBeNull();
    expect(reuseReadResult({ ...reuse, current: { ...reuse.current, configDigest: 'new cfg' } })).toBeNull();
    expect(reuseReadResult({ ...reuse, current: { ...reuse.current, catalogDigest: 'fresh request omitted tool' } })).toBeNull();
    expect(reuseReadResult({ ...reuse, current: { ...reuse.current, owner: { ...owner, accountBinding: 'someone else' } } })).toBeNull();
    expect(reuseReadResult({ ...reuse, prior: { ...prior, read: { ...prior.read,
      authority: { ...prior.read.authority, grantFingerprint: 'older grant' } } } })).toBeNull();
  });

  it.each(['PREPARED', 'DISPATCHED', 'FAILED', 'CANCELLED', 'UNKNOWN_EXTERNAL_OUTCOME'] as const)(
    'refuses a prior %s effect', state => {
      expect(reuseReadResult({ ...reuse, prior: { ...prior, read: { ...prior.read, effect: { ...prior.read.effect, state } } } })).toBeNull();
    },
  );
});
