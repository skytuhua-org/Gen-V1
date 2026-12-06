import type { ToolResultHandleV1 } from '../contracts/request-context.ts';
import type { ActorRole, ToolDefinitionV1, ToolEffectRecord, ToolOwner } from '../contracts/tool-effects.ts';
import { CONTEXT_PREVIEW_CAP_BYTES, RESULT_CAP_BYTES } from './context-results.ts';

type ReadDefinition = Pick<ToolDefinitionV1, 'id' | 'schemaDigest' | 'risk' | 'replayClass' | 'executorBinding'>
  & { readonly allowedRoles: readonly ActorRole[] };
type ReadEffect = Pick<ToolEffectRecord, 'invocationId' | 'effectId' | 'toolId' | 'definitionDigest' | 'owner'
  | 'privateArgumentCommitment' | 'state'>;
type Authority = { readonly role: ActorRole; readonly configDigest: string; readonly catalogDigest: string };

/** Private host observations from separate tool and resource admissions. */
export interface AdmittedRead {
  readonly effect: Readonly<ReadEffect>;
  readonly definition: Readonly<ReadDefinition>;
  readonly authority: Authority & { readonly grantFingerprint: string };
  readonly deadlineMs: number;
}

/** Reconfirmed after any asynchronous work. Each grant entry is for that exact invocation. */
export interface CurrentReadAuthority extends Authority {
  readonly owner: Readonly<ToolOwner>;
  readonly grantFingerprints: ReadonlyMap<string, string>;
}

type ReadSettlement = Pick<ReadEffect, 'invocationId' | 'effectId' | 'state'> & { readonly modelText?: string };
type ReadBatchItem = {
  readonly invocationId: string;
  readonly status: 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'DENIED' | 'EXPIRED' | 'RESULT_OMITTED' | 'RESULT_UNAVAILABLE';
  readonly text?: string;
};
type HeldBatch = { readonly status: 'HOLD_AUTHORITY' | 'LIMIT' | 'CANCELLED' | 'PENDING'; readonly modelValue: null; readonly utf8Bytes: 0 };
type ReadBatch = HeldBatch | { readonly status: 'READY'; readonly modelValue: readonly ReadBatchItem[]; readonly utf8Bytes: number };

interface ReadBatchInput {
  readonly reads: readonly AdmittedRead[];
  readonly settled: readonly ReadSettlement[];
  readonly current: CurrentReadAuthority;
  readonly nowMs: number;
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
}

type SourceIdentity = { readonly revision: string | number; readonly sha256: string };
type ReusableReference = Pick<ToolResultHandleV1, 'handle' | 'digest' | 'mediaType' | 'bytes'>;
/** Recorded by the trusted host at the original read's retention boundary. */
type CustodyLink = {
  readonly effectId: string;
  readonly effectInvocationId: string;
  readonly source: SourceIdentity;
  readonly sourceInvocationId: string;
  readonly handle: string;
  readonly resultDigest: string;
};
interface ReadReuseInput {
  readonly prior: {
    readonly read: AdmittedRead;
    readonly source: SourceIdentity;
    readonly reference: Readonly<ToolResultHandleV1>;
    readonly custodyLink: CustodyLink;
  };
  readonly fresh: AdmittedRead;
  readonly current: CurrentReadAuthority;
  readonly currentSource: SourceIdentity | null;
  readonly authorizedReference: Readonly<ToolResultHandleV1> | null;
  readonly nowMs: number;
  readonly signal?: AbortSignal;
}

const MAX_BATCH_READS = 4;
const MAX_BATCH_MODEL_BYTES = MAX_BATCH_READS * CONTEXT_PREVIEW_CAP_BYTES;
const sha256 = /^[a-f0-9]{64}$/;
// Match the persisted M04 vault key. A UUID-shaped string alone does not confer access.
const custodyKey = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
const stamp = (value: string) => value.length > 0 && value.length <= 512;
const validTime = (value: number) => Number.isSafeInteger(value) && value >= 0;

function sameOwner(left: Readonly<ToolOwner>, right: Readonly<ToolOwner>): boolean {
  return left.runId !== null && stamp(left.runId) && left.runId === right.runId
    && stamp(left.threadId) && left.threadId === right.threadId && validTime(left.epoch) && left.epoch === right.epoch
    && left.accountBinding === right.accountBinding && left.workspaceId === right.workspaceId && left.projectId === right.projectId;
}

function independentRead(read: AdmittedRead, current: CurrentReadAuthority): boolean {
  const { authority, definition, effect } = read;
  return current.role === 'run' && authority.role === current.role && definition.allowedRoles.includes(current.role)
    && definition.risk === 'READ' && definition.replayClass === 'READ_RETRYABLE' && definition.executorBinding === 'read'
    && stamp(effect.invocationId) && stamp(effect.effectId) && stamp(effect.privateArgumentCommitment)
    && stamp(definition.id) && stamp(definition.schemaDigest)
    && definition.id === effect.toolId && definition.schemaDigest === effect.definitionDigest
    && stamp(authority.catalogDigest) && authority.catalogDigest === current.catalogDigest
    && stamp(authority.configDigest) && authority.configDigest === current.configDigest
    && stamp(authority.grantFingerprint) && validTime(read.deadlineMs);
}

function activeAdmission(read: AdmittedRead): boolean {
  return read.effect.state === 'PREPARED' || read.effect.state === 'DISPATCHED';
}

function held(status: HeldBatch['status']): HeldBatch {
  return { status, modelValue: null, utf8Bytes: 0 };
}

/** Projects independently admitted and settled read receipts. Does not run a tool or issue an admission. */
export function collectReadBatch({ reads, settled, current, nowMs, maxBytes, signal }: ReadBatchInput): ReadBatch {
  if (reads.length < 1 || reads.length > MAX_BATCH_READS || !Number.isSafeInteger(maxBytes)
    || maxBytes < 1 || maxBytes > MAX_BATCH_MODEL_BYTES) return held('LIMIT');
  if (signal?.aborted || reads.some(read => !sameOwner(read.effect.owner, current.owner))) return held('CANCELLED');
  if (!validTime(nowMs) || settled.length > reads.length || reads.some(read => !independentRead(read, current) || !activeAdmission(read))) {
    return held('HOLD_AUTHORITY');
  }
  const byInvocation = new Map(reads.map(read => [read.effect.invocationId, read.effect.effectId]));
  const receipts = new Map(settled.map(receipt => [receipt.invocationId, receipt]));
  if (byInvocation.size !== reads.length || new Set(byInvocation.values()).size !== reads.length || receipts.size !== settled.length
    || settled.some(receipt => !byInvocation.has(receipt.invocationId)
      || byInvocation.get(receipt.invocationId) !== receipt.effectId)) return held('HOLD_AUTHORITY');

  const items: ReadBatchItem[] = [];
  for (const read of reads) {
    const { invocationId } = read.effect;
    if (current.grantFingerprints.get(invocationId) !== read.authority.grantFingerprint) {
      items.push({ invocationId, status: 'DENIED' });
    } else if (read.deadlineMs <= nowMs) {
      items.push({ invocationId, status: 'EXPIRED' });
    } else {
      const receipt = receipts.get(invocationId);
      if (!receipt || receipt.state === 'PREPARED' || receipt.state === 'DISPATCHED') return held('PENDING');
      switch (receipt.state) {
        case 'SUCCEEDED':
          items.push({ invocationId, status: typeof receipt.modelText === 'string' ? 'RESULT_OMITTED' : 'RESULT_UNAVAILABLE' });
          break;
        case 'FAILED':
        case 'CANCELLED':
        case 'DENIED': items.push({ invocationId, status: receipt.state }); break;
        default: return held('HOLD_AUTHORITY');
      }
    }
  }

  // Fit all outcomes first, then use the remaining UTF-8 envelope for their text.
  let utf8Bytes = size(items);
  if (utf8Bytes > maxBytes) return held('LIMIT');
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    if (item.status !== 'RESULT_OMITTED') continue;
    const text = receipts.get(item.invocationId)?.modelText;
    if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > maxBytes) continue;
    const withText: ReadBatchItem = { invocationId: item.invocationId, status: 'SUCCEEDED', text };
    const expandedBytes = utf8Bytes + size(withText) - size(item);
    if (expandedBytes > maxBytes) continue;
    items[index] = withText;
    utf8Bytes = expandedBytes;
  }
  return { status: 'READY', modelValue: items, utf8Bytes };
}

function sameSource(previous: SourceIdentity, current: SourceIdentity): boolean {
  const validRevision = typeof previous.revision === 'string' ? stamp(previous.revision) : validTime(previous.revision);
  return validRevision && previous.revision === current.revision
    && sha256.test(previous.sha256) && previous.sha256 === current.sha256;
}

function linkedAtCapture({ read, source, reference, custodyLink }: ReadReuseInput['prior']): boolean {
  return custodyLink.effectId === read.effect.effectId && custodyLink.effectInvocationId === read.effect.invocationId
    && sameSource(custodyLink.source, source) && custodyLink.sourceInvocationId === reference.sourceInvocationId
    && custodyLink.handle === reference.handle && custodyLink.resultDigest === reference.digest;
}

function sameReference(previous: Readonly<ToolResultHandleV1>, current: Readonly<ToolResultHandleV1>,
  owner: Readonly<ToolOwner>, nowMs: number): boolean {
  const workspace = JSON.stringify([owner.workspaceId, owner.projectId]);
  return custodyKey.test(previous.handle) && previous.handle === current.handle
    && stamp(previous.sourceInvocationId) && previous.sourceInvocationId === current.sourceInvocationId
    && sha256.test(previous.digest) && previous.digest === current.digest
    && (previous.mediaType === 'text/plain' || previous.mediaType === 'application/json')
    && previous.mediaType === current.mediaType && previous.bytes === current.bytes
    && Number.isSafeInteger(previous.bytes) && previous.bytes >= 0 && previous.bytes <= RESULT_CAP_BYTES
    && validTime(previous.expiresAtMs) && previous.expiresAtMs > nowMs && previous.expiresAtMs === current.expiresAtMs
    && previous.operation === 'read-result-range' && previous.operation === current.operation
    && previous.owner.threadId === owner.threadId && previous.owner.threadId === current.owner.threadId
    && previous.owner.accountId === owner.accountBinding && previous.owner.accountId === current.owner.accountId
    && previous.owner.workspaceId === workspace && previous.owner.workspaceId === current.owner.workspaceId;
}

/** Requires the stored linkage, a fresh source observation and current canonical handle authorization.
 * The caller must consume the same PREPARED admission before dispatch can start. */
export function reuseReadResult({ prior, fresh, current, currentSource, authorizedReference, nowMs, signal }: ReadReuseInput): ReusableReference | null {
  const previous = prior.read;
  if (signal?.aborted || !validTime(nowMs) || !currentSource || !authorizedReference
    || !independentRead(fresh, current) || !independentRead(previous, current)
    || !sameOwner(fresh.effect.owner, current.owner) || !sameOwner(previous.effect.owner, current.owner)
    || fresh.effect.state !== 'PREPARED' || fresh.deadlineMs <= nowMs || previous.effect.state !== 'SUCCEEDED'
    || previous.effect.invocationId === fresh.effect.invocationId || previous.effect.effectId === fresh.effect.effectId
    || previous.definition.id !== fresh.definition.id || previous.definition.schemaDigest !== fresh.definition.schemaDigest
    || previous.effect.privateArgumentCommitment !== fresh.effect.privateArgumentCommitment
    || previous.authority.grantFingerprint !== fresh.authority.grantFingerprint
    || fresh.authority.grantFingerprint !== current.grantFingerprints.get(fresh.effect.invocationId)
    || !sameSource(prior.source, currentSource) || !linkedAtCapture(prior)
    || !sameReference(prior.reference, authorizedReference, current.owner, nowMs)) return null;

  const { handle, digest, mediaType, bytes } = authorizedReference;
  return { handle, digest, mediaType, bytes };
}
