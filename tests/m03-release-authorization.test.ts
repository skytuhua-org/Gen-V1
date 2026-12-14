import {generateKeyPairSync, randomUUID, sign, type KeyObject} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {canonicalJson, DEFAULT_APPROVAL_ROLE_KEY_IDS, type ApprovalRole, type ApprovalTrustAnchor} from '../packages/core/windows-appcontainer-approval-verifier.ts';
import {
  hasDuplicateCanonicalJsonKeys,
  m03ReleaseAuthorizationSignedBytes,
  verifyM03ReleaseAuthorization,
  type M03ReleaseAuthorizationExpected,
  type M03ReleaseAuthorizationVerifierDeps,
} from '../scripts/m03-release-authorization.ts';

// Synthetic keys and bytes only; nothing here is organizational custody, review or approval.
const NOW = new Date('2030-01-01T00:00:00Z');
const hex = (char: string, count: number) => char.repeat(count);
interface TestKey {keyId: string; role: ApprovalRole; publicKeyHex: string; privateKey: KeyObject}
function makeKey(keyId: string, role: ApprovalRole): TestKey {
  const pair = generateKeyPairSync('ed25519');
  const jwk = pair.publicKey.export({format: 'jwk'}) as {x?: string};
  return {keyId, role, publicKeyHex: Buffer.from(jwk.x!, 'base64url').toString('hex'), privateKey: pair.privateKey};
}
const security = makeKey(DEFAULT_APPROVAL_ROLE_KEY_IDS.securityReview, 'securityReview');
const operator = makeKey(DEFAULT_APPROVAL_ROLE_KEY_IDS.operatorSourceLock, 'operatorSourceLock');
const KEYS = [security, operator] as const;

const expectedFixture = (): M03ReleaseAuthorizationExpected => ({
  baseSha: hex('a', 40),
  sourceLockSha256: hex('1', 64),
  finalInputsSha256: hex('2', 64),
  nativeProofSha256: hex('3', 64),
  packagedProofSha256: hex('4', 64),
  launcherSha256: hex('5', 64),
  launcherSourceBlobSha: hex('6', 40),
  backendSourceBlobSha: hex('7', 40),
  proofScriptBlobSha: hex('8', 40),
  packagedHarnessBlobSha: hex('9', 40),
  hostConfigBlobSha: hex('a', 40),
  hostRuntimeBlobs: [
    {path: 'apps/server/host.ts', blobSha: hex('b', 40)},
    {path: 'apps/server/main.ts', blobSha: hex('c', 40)},
  ],
  osRelease: '10.0.20348',
  securityReviewReportSha256: hex('d', 64),
  operatorSourceLockReportSha256: hex('e', 64),
});

const statementFixture = () => ({
  schemaVersion: 1,
  statementKind: 'M03_FINAL_EVIDENCE_RELEASE',
  backendId: 'windows-appcontainer-v1',
  executionProfileId: 'WORKSPACE_EXECUTE_NO_NETWORK',
  ...expectedFixture(),
  hostScope: 'single-host-proof',
  securityReviewRef: 'synthetic-content-addressed-review',
  operatorSourceLockRef: 'synthetic-content-addressed-lock',
  supersessionEpoch: 1,
  notBefore: '2029-12-31T00:00:00Z',
  notAfter: '2030-01-15T00:00:00Z',
  statementId: randomUUID(),
});

function signStatement(text: string, role: ApprovalRole, key: TestKey): string {
  const domain = `M03_FINAL_EVIDENCE_RELEASE/${role}\n`;
  return sign(null, Buffer.concat([Buffer.from(domain, 'utf8'), Buffer.from(text, 'utf8')]), key.privateKey).toString('base64');
}
function recordFor(statement: unknown, keys: readonly [TestKey, TestKey] = KEYS) {
  const text = canonicalJson(statement);
  return {
    schemaVersion: 1,
    kind: 'M03_FINAL_EVIDENCE_RELEASE_AUTHORIZATION',
    statement: text,
    signatures: {
      securityReview: {keyId: keys[0].keyId, signature: signStatement(text, 'securityReview', keys[0])},
      operatorSourceLock: {keyId: keys[1].keyId, signature: signStatement(text, 'operatorSourceLock', keys[1])},
    },
  };
}
function anchor(keys: readonly TestKey[] = [...KEYS], over: Partial<Extract<ApprovalTrustAnchor, {status: 'AVAILABLE'}>> = {}): ApprovalTrustAnchor {
  return {status: 'AVAILABLE', keys: keys.map(({keyId, role, publicKeyHex}) => ({keyId, role, publicKeyHex})), revokedStatementIds: [], revokedKeyIds: [], minimumEpoch: 1, ...over};
}
function deps(over: Partial<M03ReleaseAuthorizationVerifierDeps> = {}, value: ApprovalTrustAnchor = anchor()): M03ReleaseAuthorizationVerifierDeps {
  return {readTrustAnchor: () => value, now: () => NOW, ...over};
}
function verify(record: unknown, over: Partial<M03ReleaseAuthorizationVerifierDeps> = {}, expected = expectedFixture(), value?: ApprovalTrustAnchor) {
  return verifyM03ReleaseAuthorization(record, expected, deps(over, value ?? anchor()));
}
const good = () => recordFor(statementFixture());
const failureOf = (result: ReturnType<typeof verifyM03ReleaseAuthorization>) => result.ok ? 'OK' : result.failure;

describe('M03 release authorization verifier (synthetic keys only)', () => {
  it('accepts a valid dual-role authorization only against exact recomputed bindings', () => {
    const calls: [string, string][] = [];
    const result = verify(good(), {recordStatement: (statementId, finalInputsSha256) => { calls.push([statementId, finalInputsSha256]); return {status: 'ACCEPTED'}; }});
    expect(result).toMatchObject({ok: true, audit: 'RECORDED'});
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toBe(expectedFixture().finalInputsSha256);
  });

  it('fails closed when either role or the trust anchor is absent', () => {
    const record = good() as {signatures: Record<string, unknown>};
    expect(failureOf(verify({...record, signatures: {securityReview: record.signatures['securityReview']}}))).toBe('RECORD_INVALID');
    expect(failureOf(verify(good(), {}, expectedFixture(), {status: 'UNAVAILABLE', reason: 'no HKLM anchor'}))).toBe('TRUST_ANCHOR_UNAVAILABLE');
  });

  it('rejects same-key or same-key-id role collapse and duplicate anchor material', () => {
    const sameId = good() as {signatures: {securityReview: {keyId: string}; operatorSourceLock: {keyId: string}}};
    sameId.signatures.operatorSourceLock.keyId = sameId.signatures.securityReview.keyId;
    expect(failureOf(verify(sameId))).toBe('SAME_KEY_BOTH_ROLES');
    const aliased = makeKey('operator-alias', 'operatorSourceLock');
    aliased.publicKeyHex = security.publicKeyHex;
    expect(failureOf(verify(good(), {}, expectedFixture(), anchor([security, aliased])))).toBe('TRUST_ANCHOR_INVALID');
  });

  it('rejects post-signing mutation of every signed field', () => {
    const base = statementFixture();
    const original = good() as {statement: string};
    for (const field of Object.keys(base)) {
      const mutated = {...base} as Record<string, unknown>;
      if (field === 'hostRuntimeBlobs') mutated[field] = [];
      else if (field === 'supersessionEpoch') mutated[field] = 2;
      else if (field === 'notBefore') mutated[field] = '2030-01-02T00:00:00Z';
      else if (field === 'notAfter') mutated[field] = '2030-01-16T00:00:00Z';
      else if (field === 'statementId') mutated[field] = randomUUID();
      else if (typeof base[field as keyof typeof base] === 'number') mutated[field] = 99;
      else mutated[field] = `${String(base[field as keyof typeof base])}-mutated`;
      expect(failureOf(verify({...original, statement: canonicalJson(mutated)})), field).not.toBe('OK');
    }
  });

  it('rejects mutations of recomputed input, source, proof, launcher, report and host-runtime bindings', () => {
    for (const [field, value] of [
      ['finalInputsSha256', hex('f', 64)], ['sourceLockSha256', hex('f', 64)], ['nativeProofSha256', hex('f', 64)],
      ['packagedProofSha256', hex('f', 64)], ['launcherSha256', hex('f', 64)], ['backendSourceBlobSha', hex('f', 40)],
      ['securityReviewReportSha256', hex('f', 64)], ['operatorSourceLockReportSha256', hex('f', 64)],
    ] as const) {
      expect(failureOf(verify(good(), {}, {...expectedFixture(), [field]: value})), field).toBe('BINDING_MISMATCH');
    }
    const reordered = {...expectedFixture(), hostRuntimeBlobs: [...expectedFixture().hostRuntimeBlobs].reverse()};
    expect(failureOf(verify(good(), {}, reordered))).toBe('BINDING_MISMATCH');
  });

  it('rejects non-canonical JSON, duplicate keys, unknown fields and floating-point values', () => {
    const record = good() as {statement: string};
    expect(failureOf(verify({...record, statement: ` ${record.statement}`}))).toBe('STATEMENT_NONCANONICAL');
    const duplicate = record.statement.replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1');
    expect(hasDuplicateCanonicalJsonKeys(duplicate)).toBe(true);
    expect(failureOf(verify({...record, statement: duplicate}))).toBe('STATEMENT_NONCANONICAL');
    expect(failureOf(verify(recordFor({...statementFixture(), unknown: true})))).toBe('STATEMENT_INVALID');
    const floatText = record.statement.replace('"supersessionEpoch":1', '"supersessionEpoch":1.5');
    expect(failureOf(verify({...record, statement: floatText}))).toBe('STATEMENT_NONCANONICAL');
  });

  it('enforces validity window, revocation, key rotation and rollback floor', () => {
    const future = recordFor({...statementFixture(), notBefore: '2030-01-02T00:00:00Z', notAfter: '2030-01-15T00:00:00Z'});
    expect(failureOf(verify(future))).toBe('NOT_YET_VALID');
    const expired = recordFor({...statementFixture(), notBefore: '2029-12-01T00:00:00Z', notAfter: '2029-12-15T00:00:00Z'});
    expect(failureOf(verify(expired))).toBe('EXPIRED');
    const long = recordFor({...statementFixture(), notBefore: '2029-12-01T00:00:00Z', notAfter: '2030-01-15T00:00:00Z'});
    expect(failureOf(verify(long))).toBe('VALIDITY_TOO_LONG');
    const record = good() as {statement: string};
    const statementId = JSON.parse(record.statement).statementId as string;
    expect(failureOf(verify(record, {}, expectedFixture(), anchor([...KEYS], {revokedStatementIds: [statementId]})))).toBe('REVOKED');
    expect(failureOf(verify(record, {}, expectedFixture(), anchor([...KEYS], {revokedKeyIds: [security.keyId]})))).toBe('REVOKED');
    expect(failureOf(verify(record, {}, expectedFixture(), anchor([...KEYS], {minimumEpoch: 2})))).toBe('SUPERSEDED');
    const rotated = makeKey(operator.keyId, 'operatorSourceLock');
    expect(failureOf(verify(record, {}, expectedFixture(), anchor([security, rotated])))).toBe('SIGNATURE_INVALID');
    expect(failureOf(verify(record, {}, expectedFixture(), anchor([security])))).toBe('KEY_UNKNOWN');
  });

  it('consults the ledger only after verification and rejects conflicting replay', () => {
    expect(failureOf(verify(good(), {recordStatement: () => ({status: 'REPLAY'})}))).toBe('REPLAY');
    const result = verify(good());
    expect(result).toMatchObject({ok: true, audit: 'UNRECORDED'});
  });

  it('keeps the exported signing helper domain-separated by role', () => {
    expect(m03ReleaseAuthorizationSignedBytes('securityReview', '{}').subarray(0, 20).toString('utf8')).toContain('M03_FINAL_EVIDENCE');
    expect(m03ReleaseAuthorizationSignedBytes('securityReview', '{}').equals(m03ReleaseAuthorizationSignedBytes('operatorSourceLock', '{}'))).toBe(false);
  });
});
