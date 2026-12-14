import {createPublicKey, verify} from 'node:crypto';
import {z} from 'zod';
import {Sha256Hex} from '../packages/contracts/hashing.ts';
import {
  APPROVAL_MAX_VALIDITY_MS, APPROVAL_ROLES, approvalKeyId, approvalKeyIdLabel, parseCanonicalJson,
  DEFAULT_APPROVAL_ROLE_KEY_IDS,
  type ApprovalRole, type ApprovalTrustAnchor,
} from '../packages/core/windows-appcontainer-approval-verifier.ts';

// Mechanism-only verifier for the separate M03 final-evidence release
// authorization proposed in docs/implementation/v3/m03-approval-contract-input-proposal.md.
// It does not approve anything by itself and is not runtime-composition approval:
// it only verifies that two distinct anchor-registered roles signed exact canonical
// bindings recomputed by the release evaluator.

const RELEASE_STATEMENT_KIND = 'M03_FINAL_EVIDENCE_RELEASE';
const RELEASE_AUTHORIZATION_KIND = 'M03_FINAL_EVIDENCE_RELEASE_AUTHORIZATION';
const isoUtc = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/).refine(value => !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) + 'Z' === value);
const sha1 = z.string().regex(/^[a-f0-9]{40}$/);
const gitObject = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const ref = z.string().min(1).max(512);
const hostRuntimeBlob = z.strictObject({path: z.string().min(1).max(512), blobSha: gitObject});

export const m03ReleaseAuthorizationStatementSchema = z.strictObject({
  schemaVersion: z.literal(1),
  statementKind: z.literal(RELEASE_STATEMENT_KIND),
  backendId: z.literal('windows-appcontainer-v1'),
  executionProfileId: z.literal('WORKSPACE_EXECUTE_NO_NETWORK'),
  baseSha: sha1,
  sourceLockSha256: Sha256Hex,
  finalInputsSha256: Sha256Hex,
  nativeProofSha256: Sha256Hex,
  packagedProofSha256: Sha256Hex,
  launcherSha256: Sha256Hex,
  launcherSourceBlobSha: gitObject,
  backendSourceBlobSha: gitObject,
  proofScriptBlobSha: gitObject,
  packagedHarnessBlobSha: gitObject,
  hostConfigBlobSha: gitObject,
  hostRuntimeBlobs: z.array(hostRuntimeBlob).min(1),
  osRelease: z.string().min(1).max(64),
  hostScope: z.literal('single-host-proof'),
  securityReviewRef: ref,
  securityReviewReportSha256: Sha256Hex,
  operatorSourceLockRef: ref,
  operatorSourceLockReportSha256: Sha256Hex,
  supersessionEpoch: z.number().int().min(1).max(2147483647),
  notBefore: isoUtc,
  notAfter: isoUtc,
  statementId: z.uuid(),
});
export type M03ReleaseAuthorizationStatement = z.infer<typeof m03ReleaseAuthorizationStatementSchema>;

const signature = z.strictObject({keyId: approvalKeyIdLabel, signature: z.base64().refine(value => Buffer.from(value, 'base64').length === 64, 'Ed25519 signatures are 64 bytes')});
export const m03ReleaseAuthorizationSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal(RELEASE_AUTHORIZATION_KIND),
  statement: z.string().min(2).max(32768),
  signatures: z.strictObject({securityReview: signature, operatorSourceLock: signature}),
});
export type M03ReleaseAuthorizationRecord = z.infer<typeof m03ReleaseAuthorizationSchema>;

export interface M03ReleaseAuthorizationExpected {
  baseSha: string;
  sourceLockSha256: string;
  finalInputsSha256: string;
  nativeProofSha256: string;
  packagedProofSha256: string;
  launcherSha256: string;
  launcherSourceBlobSha: string;
  backendSourceBlobSha: string;
  proofScriptBlobSha: string;
  packagedHarnessBlobSha: string;
  hostConfigBlobSha: string;
  hostRuntimeBlobs: readonly {path: string; blobSha: string}[];
  osRelease: string;
  securityReviewReportSha256: string;
  operatorSourceLockReportSha256: string;
}
const BOUND_FIELDS = [
  'baseSha', 'sourceLockSha256', 'finalInputsSha256', 'nativeProofSha256', 'packagedProofSha256', 'launcherSha256',
  'launcherSourceBlobSha', 'backendSourceBlobSha', 'proofScriptBlobSha', 'packagedHarnessBlobSha', 'hostConfigBlobSha',
  'osRelease', 'securityReviewReportSha256', 'operatorSourceLockReportSha256',
] as const satisfies readonly (keyof M03ReleaseAuthorizationExpected)[];

export type M03ReleaseLedgerResult = {status: 'ACCEPTED'} | {status: 'REPLAY'} | {status: 'UNAVAILABLE'; reason: string};
export interface M03ReleaseAuthorizationVerifierDeps {
  readTrustAnchor(): ApprovalTrustAnchor;
  now(): Date;
  recordStatement?(statementId: string, finalInputsSha256: string): M03ReleaseLedgerResult;
}
export const unavailableM03ReleaseAuthorizationVerifierDeps: M03ReleaseAuthorizationVerifierDeps = {
  readTrustAnchor: () => ({status: 'UNAVAILABLE', reason: 'HKLM trust-anchor reader is not configured.'}),
  recordStatement: () => ({status: 'UNAVAILABLE', reason: 'No release-authorization audit ledger is configured.'}),
  now: () => new Date(),
};

type Failure =
  | 'TRUST_ANCHOR_UNAVAILABLE' | 'TRUST_ANCHOR_INVALID'
  | 'RECORD_INVALID' | 'STATEMENT_NONCANONICAL' | 'STATEMENT_INVALID' | 'BINDING_MISMATCH'
  | 'NOT_YET_VALID' | 'EXPIRED' | 'VALIDITY_TOO_LONG' | 'CLOCK_UNAVAILABLE' | 'REVOKED'
  | 'KEY_ID_NOT_CONFIGURED' | 'KEY_UNKNOWN' | 'ROLE_MISMATCH' | 'SAME_KEY_BOTH_ROLES' | 'SIGNATURE_INVALID'
  | 'SUPERSEDED' | 'REPLAY';
export type M03ReleaseAuthorizationVerification =
  | {ok: true; statementId: string; audit: 'RECORDED' | 'UNRECORDED'; statement: M03ReleaseAuthorizationStatement}
  | {ok: false; failure: Failure; detail: string};
const fail = (failure: Failure, detail: string): M03ReleaseAuthorizationVerification => ({ok: false, failure, detail});

const releaseSigningPrefix = (role: ApprovalRole) => `${RELEASE_STATEMENT_KIND}/${role}\n`;
export const m03ReleaseAuthorizationSignedBytes = (role: ApprovalRole, statement: string) => Buffer.concat([Buffer.from(releaseSigningPrefix(role), 'utf8'), Buffer.from(statement, 'utf8')]);

function anchorProblem(anchor: Extract<ApprovalTrustAnchor, {status: 'AVAILABLE'}>): string | null {
  const ids = new Set<string>(), material = new Set<string>();
  for (const key of anchor.keys) {
    if (!approvalKeyIdLabel.safeParse(key.keyId).success || !/^[a-f0-9]{64}$/.test(key.publicKeyHex) || !APPROVAL_ROLES.includes(key.role)) return 'An anchor key has a malformed id, role or public key.';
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

/** Detects duplicate object member names in whitespace-free canonical JSON. JSON.parse alone erases them. */
export function hasDuplicateCanonicalJsonKeys(text: string): boolean {
  let at = 0;
  const stringToken = (): string | null => {
    if (text[at] !== '"') return null;
    const start = at++;
    while (at < text.length) {
      const ch = text[at++];
      if (ch === '\\') at++;
      else if (ch === '"') return text.slice(start, at);
    }
    return null;
  };
  const value = (): boolean => {
    if (text[at] === '{') {
      at++;
      if (text[at] === '}') { at++; return false; }
      const keys = new Set<string>();
      for (;;) {
        const token = stringToken();
        if (token === null) return true;
        const key: string = JSON.parse(token);
        if (keys.has(key)) return true;
        keys.add(key);
        if (text[at++] !== ':') return true;
        if (value()) return true;
        if (text[at] === ',') { at++; continue; }
        if (text[at++] !== '}') return true;
        return false;
      }
    }
    if (text[at] === '[') {
      at++;
      if (text[at] === ']') { at++; return false; }
      for (;;) {
        if (value()) return true;
        if (text[at] === ',') { at++; continue; }
        if (text[at++] !== ']') return true;
        return false;
      }
    }
    if (stringToken() !== null) return false;
    while (at < text.length && !',}]'.includes(text[at]!)) at++;
    return false;
  };
  return value() || at !== text.length;
}

function hostRuntimeEqual(actual: readonly {path: string; blobSha: string}[], expected: readonly {path: string; blobSha: string}[]): boolean {
  return actual.length === expected.length && actual.every((row, index) => row.path === expected[index]!.path && row.blobSha === expected[index]!.blobSha);
}

/** Verifies the external release authorization against values the evaluator recomputed itself.
 * Host-token privilege and live host binding are intentionally not part of this offline evidence check;
 * those remain runtime-composition requirements in the existing ApprovalRecord path. */
export function verifyM03ReleaseAuthorization(input: unknown, expected: M03ReleaseAuthorizationExpected, deps: M03ReleaseAuthorizationVerifierDeps = unavailableM03ReleaseAuthorizationVerifierDeps, roleKeyIds: Readonly<Record<ApprovalRole, string>> = DEFAULT_APPROVAL_ROLE_KEY_IDS): M03ReleaseAuthorizationVerification {
  if (roleKeyIds.securityReview === roleKeyIds.operatorSourceLock || !APPROVAL_ROLES.every(role => approvalKeyIdLabel.safeParse(roleKeyIds[role]).success)) return fail('KEY_ID_NOT_CONFIGURED', 'The configured role key ids must be two distinct valid ids.');
  const anchor = deps.readTrustAnchor();
  if (anchor.status !== 'AVAILABLE') return fail('TRUST_ANCHOR_UNAVAILABLE', anchor.reason);
  const problem = anchorProblem(anchor);
  if (problem) return fail('TRUST_ANCHOR_INVALID', problem);

  const record = m03ReleaseAuthorizationSchema.safeParse(input);
  if (!record.success) return fail('RECORD_INVALID', 'The release authorization does not match the exact schema.');
  const statementBytes = Buffer.from(record.data.statement, 'utf8');
  const parsed = parseCanonicalJson(statementBytes);
  if (!parsed.ok || hasDuplicateCanonicalJsonKeys(record.data.statement)) return fail('STATEMENT_NONCANONICAL', 'The signed statement is not RFC 8785 canonical JSON.');
  const statementResult = m03ReleaseAuthorizationStatementSchema.safeParse(parsed.value);
  if (!statementResult.success) return fail('STATEMENT_INVALID', 'The signed statement does not match the exact release statement schema.');
  const statement = statementResult.data;

  for (const field of BOUND_FIELDS) if (statement[field] !== expected[field]) return fail('BINDING_MISMATCH', `The statement ${field} differs from the value recomputed by the evaluator.`);
  if (!hostRuntimeEqual(statement.hostRuntimeBlobs, expected.hostRuntimeBlobs)) return fail('BINDING_MISMATCH', 'The statement hostRuntimeBlobs differ from the current controller-bound host runtime source blobs.');

  let now: number;
  try { now = deps.now().getTime(); }
  catch { return fail('CLOCK_UNAVAILABLE', 'The release verification clock could not be read.'); }
  if (!Number.isFinite(now)) return fail('CLOCK_UNAVAILABLE', 'The release verification clock is invalid.');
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
    if (!ed25519Verify(key.publicKeyHex, m03ReleaseAuthorizationSignedBytes(role, record.data.statement), entry.signature)) return fail('SIGNATURE_INVALID', `The ${role} signature does not verify.`);
  }

  const ledger = deps.recordStatement?.(statement.statementId, statement.finalInputsSha256) ?? {status: 'UNAVAILABLE', reason: 'No release-authorization audit ledger is configured.'};
  if (ledger.status === 'REPLAY') return fail('REPLAY', 'The statement id was already used with different final-input bytes.');
  return {ok: true, statementId: statement.statementId, audit: ledger.status === 'ACCEPTED' ? 'RECORDED' : 'UNRECORDED', statement};
}
