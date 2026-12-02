import {createHash, createPublicKey, verify} from 'node:crypto';
import {z} from 'zod';
import {Sha256Hex} from '../contracts/hashing.ts';

/** Fail-closed approval verifier mechanics for windows-appcontainer-v1
 * (design: m03-windows-appcontainer-approval-verifier-design.md, r2).
 *
 * Nothing here approves anything. It verifies only that two distinct,
 * role-registered Ed25519 keys from an administrator-owned trust anchor signed
 * one RFC 8785-canonical statement whose bound values equal the values the host
 * recomputed itself. Every dependency that needs administrator infrastructure
 * (HKLM trust anchor, privileged-token inspection, host binding, ledger broker)
 * is an injected interface whose default refuses, so the default verifier can
 * never succeed. It is not wired into host composition. */

export const APPROVAL_STATEMENT_KIND = 'M03_APPCONTAINER_APPROVAL';
export const APPROVAL_MAX_VALIDITY_MS = 30 * 24 * 60 * 60 * 1000;
export const APPROVAL_ROLES = ['securityReview', 'operatorSourceLock'] as const;
export type ApprovalRole = typeof APPROVAL_ROLES[number];
/** Configurable key identifiers; the trust anchor maps each id to one role and one public key. */
export const DEFAULT_APPROVAL_ROLE_KEY_IDS: Readonly<Record<ApprovalRole, string>> = {securityReview: 'security-review-v1', operatorSourceLock: 'operator-source-lock-v1'};
export const approvalKeyIdLabel = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

export type ApprovalVerificationFailure =
  | 'HOST_TOKEN_UNKNOWN' | 'HOST_TOKEN_PRIVILEGED' | 'HOST_BINDING_UNAVAILABLE'
  | 'TRUST_ANCHOR_UNAVAILABLE' | 'TRUST_ANCHOR_INVALID'
  | 'RECORD_INVALID' | 'STATEMENT_NONCANONICAL' | 'STATEMENT_INVALID' | 'BINDING_MISMATCH'
  | 'NOT_YET_VALID' | 'EXPIRED' | 'VALIDITY_TOO_LONG' | 'CLOCK_UNAVAILABLE' | 'REVOKED'
  | 'KEY_ID_NOT_CONFIGURED' | 'KEY_UNKNOWN' | 'ROLE_MISMATCH' | 'SAME_KEY_BOTH_ROLES' | 'SIGNATURE_INVALID'
  | 'SUPERSEDED' | 'REPLAY';
export type ApprovalVerification = {ok: true; statementId: string; audit: 'RECORDED' | 'UNRECORDED'; currentness: ApprovalCurrentness} | {ok: false; failure: ApprovalVerificationFailure; detail: string};

// RFC 8785 requires Unicode scalar values, not isolated UTF-16 surrogates.
function canonicalString(value: string): string {
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const low = value.charCodeAt(++i);
      if (!(low >= 0xdc00 && low <= 0xdfff)) throw new TypeError('Unpaired UTF-16 surrogate in canonical JSON.');
    } else if (unit >= 0xdc00 && unit <= 0xdfff) throw new TypeError('Unpaired UTF-16 surrogate in canonical JSON.');
  }
  return JSON.stringify(value);
}

// RFC 8785 (JCS) over the JSON subset the statement uses: no floating point.
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') return canonicalString(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new TypeError('Only safe integers are canonicalised; floating point is rejected.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    // JCS sorts member names by UTF-16 code units, which is the default sort.
    const keys = Object.keys(value).sort();
    return `{${keys.map(key => `${canonicalString(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  throw new TypeError('Value is not representable as canonical JSON.');
}

/** Parses bytes that must already be canonical. Re-encoding and requiring byte
 * equality rejects whitespace, key order, duplicate keys, escapes and number
 * forms that differ from JCS output, and non-UTF-8 input. */
export function parseCanonicalJson(bytes: Uint8Array): {ok: true; value: unknown} | {ok: false} {
  try {
    const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
    if (text.charCodeAt(0) === 0xfeff) return {ok: false};
    const value: unknown = JSON.parse(text);
    return canonicalJson(value) === text ? {ok: true, value} : {ok: false};
  } catch { return {ok: false}; }
}

const isoUtc = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/).refine(value => !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) + 'Z' === value);
const gitObject = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const ref = z.string().min(1).max(512);

export const approvalStatementSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** Rollback floor: rejected once HKLM MinimumEpoch exceeds it. */
  supersessionEpoch: z.number().int().min(1).max(2147483647),
  statementKind: z.literal(APPROVAL_STATEMENT_KIND),
  backendId: z.literal('windows-appcontainer-v1'),
  evidenceSha256: Sha256Hex,
  launcherSha256: Sha256Hex,
  launcherSourceBlobSha: gitObject,
  backendSourceBlobSha: gitObject,
  proofScriptBlobSha: gitObject,
  osRelease: z.string().min(1).max(64),
  workerEntrySha256: Sha256Hex.nullable(),
  nodeSha256: Sha256Hex.nullable(),
  configurationSha256: Sha256Hex,
  hostBinding: Sha256Hex,
  securityReviewRef: ref,
  operatorSourceLockRef: ref,
  notBefore: isoUtc,
  notAfter: isoUtc,
  statementId: z.uuid(),
});
export type ApprovalStatement = z.infer<typeof approvalStatementSchema>;

const signature = z.strictObject({keyId: approvalKeyIdLabel, signature: z.base64().refine(value => Buffer.from(value, 'base64').length === 64, 'Ed25519 signatures are 64 bytes')});
/** `statement` is the exact canonical JSON text both roles signed. */
export const approvalRecordSchema = z.strictObject({
  statement: z.string().min(2).max(16384),
  signatures: z.strictObject({securityReview: signature, operatorSourceLock: signature}),
});
export type ApprovalRecord = z.infer<typeof approvalRecordSchema>;

/** Values the host recomputed from what it actually composed. Never read from
 * the record. */
export interface ApprovalVerifierInput {
  evidenceSha256: string; launcherSha256: string;
  launcherSourceBlobSha: string; backendSourceBlobSha: string; proofScriptBlobSha: string;
  osRelease: string; workerEntrySha256: string | null; nodeSha256: string | null;
  configurationSha256: string;
}
const BOUND_FIELDS = ['evidenceSha256', 'launcherSha256', 'launcherSourceBlobSha', 'backendSourceBlobSha', 'proofScriptBlobSha', 'osRelease', 'workerEntrySha256', 'nodeSha256', 'configurationSha256'] as const satisfies readonly (keyof ApprovalVerifierInput)[];

/** One anchor key: a configurable key id, one role and a raw 32-byte Ed25519
 * public key (hex). Ids are unique and no public key may appear under two ids.
 * Revocation may name the id or the key fingerprint `approvalKeyId(publicKeyHex)`. */
export interface ApprovalAnchorKey {keyId: string; role: ApprovalRole; publicKeyHex: string}
export type ApprovalTrustAnchor =
  | {status: 'AVAILABLE'; keys: readonly ApprovalAnchorKey[]; revokedStatementIds: readonly string[]; revokedKeyIds: readonly string[]; minimumEpoch: number}
  | {status: 'UNAVAILABLE'; reason: string};
export type HostTokenState = {status: 'UNPRIVILEGED'} | {status: 'PRIVILEGED'; reason: string} | {status: 'UNKNOWN'; reason: string};
export type LedgerResult = {status: 'ACCEPTED'} | {status: 'REPLAY'} | {status: 'UNAVAILABLE'; reason: string};

export interface ApprovalVerifierDeps {
  /** Must read the administrator-owned HKLM anchor and revocation list, with ownership/DACL checks. */
  readTrustAnchor(): ApprovalTrustAnchor;
  /** Must report elevated, Administrators-member (incl. deny-only) or High/System integrity tokens as PRIVILEGED. */
  inspectHostToken(): HostTokenState;
  /** sha256 over the machine SID and host user SID, or null when unavailable. */
  hostBinding(): string | null;
  /** Appends statementId with its binding through an administrator-owned broker. */
  /** Optional audit ledger (design r3). REPLAY fails; UNAVAILABLE is recorded as unaudited. */
  recordStatement?(statementId: string, hostBinding: string, configurationSha256: string): LedgerResult;
  now(): Date;
}

const NOT_IMPLEMENTED = 'requires administrator infrastructure that is not implemented (design V2)';
/** Every default refuses: no HKLM reader, privileged-token check, host binding
 * or ledger broker exists. With these deps verification never succeeds. */
export const unavailableApprovalVerifierDeps: ApprovalVerifierDeps = {
  readTrustAnchor: () => ({status: 'UNAVAILABLE', reason: `HKLM trust-anchor reader ${NOT_IMPLEMENTED}`}),
  inspectHostToken: () => ({status: 'UNKNOWN', reason: `privileged host-token inspection ${NOT_IMPLEMENTED}`}),
  hostBinding: () => null,
  recordStatement: () => ({status: 'UNAVAILABLE', reason: `statement ledger broker ${NOT_IMPLEMENTED}`}),
  now: () => new Date(),
};

export const approvalSigningPrefix = (role: ApprovalRole) => `${APPROVAL_STATEMENT_KIND}/${role}\n`;
export const approvalSignedBytes = (role: ApprovalRole, statement: string) => Buffer.concat([Buffer.from(approvalSigningPrefix(role), 'utf8'), Buffer.from(statement, 'utf8')]);
export const approvalKeyId = (publicKeyHex: string) => createHash('sha256').update(Buffer.from(publicKeyHex, 'hex')).digest('hex');
export const hostBindingSha256 = (machineSid: string, userSid: string) => createHash('sha256').update(canonicalJson({machineSid, userSid}), 'utf8').digest('hex');
/** Digest of the operator config with approvalRecord removed. */
export function approvalConfigurationSha256(config: Record<string, unknown>): string {
  const {approvalRecord: _omitted, ...rest} = config;
  return createHash('sha256').update(canonicalJson(rest), 'utf8').digest('hex');
}

const fail = (failure: ApprovalVerificationFailure, detail: string): ApprovalVerification => ({ok: false, failure, detail});
const rawKey = /^[a-f0-9]{64}$/;

function checkAnchor(anchor: Extract<ApprovalTrustAnchor, {status: 'AVAILABLE'}>): string | null {
  const ids = new Set<string>(), material = new Set<string>();
  for (const key of anchor.keys) {
    if (!approvalKeyIdLabel.safeParse(key.keyId).success || !rawKey.test(key.publicKeyHex) || !APPROVAL_ROLES.includes(key.role)) return 'An anchor key has a malformed id, role or public key.';
    if (ids.has(key.keyId)) return 'An anchor key id is registered more than once.';
    if (material.has(key.publicKeyHex)) return 'One public key is registered under more than one id.';
    ids.add(key.keyId); material.add(key.publicKeyHex);
  }
  return null;
}

function ed25519Verify(publicKeyHex: string, data: Buffer, signatureBase64: string): boolean {
  try {
    const key = createPublicKey({key: {kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publicKeyHex, 'hex').toString('base64url')}, format: 'jwk'});
    return verify(null, data, key, Buffer.from(signatureBase64, 'base64'));
  } catch { return false; }
}

/** Verifies an approval record. Host and anchor preconditions come first, then
 * structure and canonical form, bindings, validity, revocation, keys and
 * signatures; the ledger is consulted last, only for a fully verified record. */
export function verifyWindowsAppContainerApproval(input: unknown, expected: ApprovalVerifierInput, deps: ApprovalVerifierDeps = unavailableApprovalVerifierDeps, roleKeyIds: Readonly<Record<ApprovalRole, string>> = DEFAULT_APPROVAL_ROLE_KEY_IDS): ApprovalVerification {
  if (roleKeyIds.securityReview === roleKeyIds.operatorSourceLock || !APPROVAL_ROLES.every(role => approvalKeyIdLabel.safeParse(roleKeyIds[role]).success)) return fail('KEY_ID_NOT_CONFIGURED', 'The configured role key ids must be two distinct valid ids.');
  const token = deps.inspectHostToken();
  if (token.status === 'PRIVILEGED') return fail('HOST_TOKEN_PRIVILEGED', token.reason);
  if (token.status !== 'UNPRIVILEGED') return fail('HOST_TOKEN_UNKNOWN', token.reason);
  const binding = deps.hostBinding();
  if (binding === null || !rawKey.test(binding)) return fail('HOST_BINDING_UNAVAILABLE', 'The host binding (machine and user SID) could not be computed.');
  const anchor = deps.readTrustAnchor();
  if (anchor.status !== 'AVAILABLE') return fail('TRUST_ANCHOR_UNAVAILABLE', anchor.reason);
  const anchorProblem = checkAnchor(anchor);
  if (anchorProblem) return fail('TRUST_ANCHOR_INVALID', anchorProblem);

  const record = approvalRecordSchema.safeParse(input);
  if (!record.success) return fail('RECORD_INVALID', 'The approval record does not match the exact schema.');
  const parsed = parseCanonicalJson(Buffer.from(record.data.statement, 'utf8'));
  if (!parsed.ok) return fail('STATEMENT_NONCANONICAL', 'The signed statement is not RFC 8785 canonical JSON.');
  const statementResult = approvalStatementSchema.safeParse(parsed.value);
  if (!statementResult.success) return fail('STATEMENT_INVALID', 'The signed statement does not match the exact statement schema.');
  const statement = statementResult.data;

  for (const field of BOUND_FIELDS) if (statement[field] !== expected[field]) return fail('BINDING_MISMATCH', `The statement ${field} differs from the value the host recomputed.`);
  if (statement.hostBinding !== binding) return fail('BINDING_MISMATCH', 'The statement hostBinding differs from this machine and user.');

  let now: number;
  try { now = deps.now().getTime(); }
  catch { return fail('CLOCK_UNAVAILABLE', 'The approval clock could not be read.'); }
  if (!Number.isFinite(now)) return fail('CLOCK_UNAVAILABLE', 'The approval clock is invalid.');
  const notBefore = Date.parse(statement.notBefore), notAfter = Date.parse(statement.notAfter);
  if (!(notAfter > notBefore) || notAfter - notBefore > APPROVAL_MAX_VALIDITY_MS) return fail('VALIDITY_TOO_LONG', 'The validity window is empty or longer than 30 days.');
  if (now < notBefore) return fail('NOT_YET_VALID', 'The statement is not yet valid.');
  if (now > notAfter) return fail('EXPIRED', 'The statement has expired.');

  const {securityReview, operatorSourceLock} = record.data.signatures;
  if (anchor.revokedStatementIds.includes(statement.statementId)) return fail('REVOKED', 'The statement id is revoked.');
  if (!Number.isSafeInteger(anchor.minimumEpoch) || anchor.minimumEpoch < 1) return fail('TRUST_ANCHOR_INVALID', 'The trust anchor minimum epoch is invalid.');
  if (statement.supersessionEpoch < anchor.minimumEpoch) return fail('SUPERSEDED', `The statement epoch ${statement.supersessionEpoch} is below the minimum ${anchor.minimumEpoch}.`);
  if (securityReview.keyId === operatorSourceLock.keyId) return fail('SAME_KEY_BOTH_ROLES', 'One key signed both roles.');
  for (const role of APPROVAL_ROLES) {
    const entry = record.data.signatures[role];
    if (entry.keyId !== roleKeyIds[role]) return fail('KEY_ID_NOT_CONFIGURED', `The ${role} signature is not by the configured key id ${roleKeyIds[role]}.`);
    const key = anchor.keys.find(candidate => candidate.keyId === entry.keyId);
    if (!key) return fail('KEY_UNKNOWN', `The ${role} key is not in the trust anchor.`);
    if (anchor.revokedKeyIds.includes(key.keyId) || anchor.revokedKeyIds.includes(approvalKeyId(key.publicKeyHex))) return fail('REVOKED', `The ${role} key is revoked.`);
    if (key.role !== role) return fail('ROLE_MISMATCH', `The ${role} signature uses a key registered for ${key.role}.`);
    if (!ed25519Verify(key.publicKeyHex, approvalSignedBytes(role, record.data.statement), entry.signature)) return fail('SIGNATURE_INVALID', `The ${role} signature does not verify.`);
  }

  const ledger: LedgerResult = deps.recordStatement?.(statement.statementId, binding, statement.configurationSha256) ?? {status: 'UNAVAILABLE', reason: 'No audit ledger is configured.'};
  if (ledger.status === 'REPLAY') return fail('REPLAY', 'The statement id was already used with a different binding or configuration.');
  const keys = APPROVAL_ROLES.map(role => anchor.keys.find(candidate => candidate.keyId === record.data.signatures[role].keyId)!);
  return {ok: true, statementId: statement.statementId, audit: ledger.status === 'ACCEPTED' ? 'RECORDED' : 'UNRECORDED', currentness: {statementId: statement.statementId, supersessionEpoch: statement.supersessionEpoch, notAfter: statement.notAfter, keys}};
}

/** What must stay current for an accepted approval: its statement, its expiry and both role keys. */
export interface ApprovalCurrentness {statementId: string; supersessionEpoch: number; notAfter: string; keys: readonly ApprovalAnchorKey[]}
export type ApprovalCurrentnessState = {state: 'CURRENT'} | {state: 'REVOKED' | 'UNKNOWN'; reason: string};

/** REVOKED when the statement or a role key is revoked, a key is no longer in the
 * anchor with the same role and material, or the statement expired; UNKNOWN when
 * the anchor cannot be read. */
export function checkApprovalCurrentness(current: ApprovalCurrentness, anchor: ApprovalTrustAnchor, now: Date): ApprovalCurrentnessState {
  if (anchor.status !== 'AVAILABLE') return {state: 'UNKNOWN', reason: anchor.reason};
  if (!(now.getTime() <= Date.parse(current.notAfter))) return {state: 'REVOKED', reason: 'The statement expired.'};
  if (anchor.revokedStatementIds.includes(current.statementId)) return {state: 'REVOKED', reason: 'The statement id is revoked.'};
  if (!(current.supersessionEpoch >= anchor.minimumEpoch)) return {state: 'REVOKED', reason: 'The statement is superseded by the minimum epoch.'};
  for (const key of current.keys) {
    if (anchor.revokedKeyIds.includes(key.keyId) || anchor.revokedKeyIds.includes(approvalKeyId(key.publicKeyHex))) return {state: 'REVOKED', reason: `Key ${key.keyId} is revoked.`};
    if (!anchor.keys.some(candidate => candidate.keyId === key.keyId && candidate.role === key.role && candidate.publicKeyHex === key.publicKeyHex)) return {state: 'REVOKED', reason: `Key ${key.keyId} is no longer in the trust anchor.`};
  }
  return {state: 'CURRENT'};
}

export interface ApprovalCurrentnessWatcher {readonly state: ApprovalCurrentnessState; check(): ApprovalCurrentnessState; stop(): void}
export type CurrentnessScheduler = (tick: () => void, intervalMs: number) => {cancel(): void};
const defaultScheduler: CurrentnessScheduler = (tick, intervalMs) => { const timer = setInterval(tick, intervalMs); timer.unref?.(); return {cancel: () => clearInterval(timer)}; };

/** Re-checks currentness on every tick (and on demand). The first non-CURRENT
 * result latches: `onLapse` runs exactly once and polling stops. The owner must
 * then stop new dispatch and terminate only its own confined generations while
 * keeping stores and history; UNKNOWN is handled like REVOKED. A throwing
 * reader or clock yields UNKNOWN. */
export function watchApprovalCurrentness(current: ApprovalCurrentness, deps: Pick<ApprovalVerifierDeps, 'readTrustAnchor' | 'now'>, onLapse: (state: Exclude<ApprovalCurrentnessState, {state: 'CURRENT'}>) => void, options: {intervalMs?: number; schedule?: CurrentnessScheduler} = {}): ApprovalCurrentnessWatcher {
  let state: ApprovalCurrentnessState = {state: 'CURRENT'}, stopped = false;
  const check = (): ApprovalCurrentnessState => {
    if (state.state !== 'CURRENT' || stopped) return state;
    let next: ApprovalCurrentnessState;
    try { next = checkApprovalCurrentness(current, deps.readTrustAnchor(), deps.now()); }
    catch (cause) { next = {state: 'UNKNOWN', reason: `Currentness check failed: ${(cause as Error).message}`}; }
    if (next.state !== 'CURRENT') {
      state = next; handle.cancel();
      try { onLapse(next); } catch { /* latched regardless */ }
    }
    return state;
  };
  const handle = (options.schedule ?? defaultScheduler)(() => { check(); }, options.intervalMs ?? 60_000);
  return {get state() { return state; }, check, stop: () => { stopped = true; handle.cancel(); }};
}
