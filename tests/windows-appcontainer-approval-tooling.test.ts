import {spawnSync} from 'node:child_process';
import {sha256Hex as sha256} from '../packages/core/hash.ts';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {afterAll, describe, expect, it} from 'vitest';
import {approvalConfigurationSha256, hostBindingSha256, parseCanonicalJson, type ApprovalRole} from '../packages/core/windows-appcontainer-approval-verifier.ts';
import {WINDOWS_DIR, evaluateTrustAnchorSnapshot, systemToolEnv, type SecuredObject} from '../packages/core/windows-appcontainer-approval-host.ts';
import {NATIVE_PROOF_SCHEMA_VERSION, REQUIRED_NATIVE_PROOF_CASE_IDS, gitBlobSha} from '../packages/core/windows-appcontainer-host-config.ts';
import {windowsAppContainerConfigurationSha256} from '../packages/core/windows-appcontainer-backend.ts';
import {
  APPROVAL_SOURCE_FILES, anchorFromPublicKeys, approvalPolicyPathsUnder, assembleApprovalRecord, buildApprovalStatement, buildRevocationScript,
  buildTrustAnchorProvisioningScript, checkApprovalRecordOffline, checkRoleKeySet, generateRoleKey, hostBindingFromSids, loadRolePrivateKey,
  operatorConfigRoleKeyIds, parseApprovalStatementText, privateKeyAclProblem, readRolePublicKey, recomputeApprovalVerifierInput, runApprovalToolingCli, signApprovalStatement,
  writeRestrictedSecretFile, type RolePublicKey,
} from '../scripts/windows-appcontainer-approval-tooling.ts';

// Every key, statement and signature below is SYNTHETIC: generated per run into a
// temporary directory and deleted afterwards. None of it is an organisational
// approval, a real signer or a real trust anchor. No registry key is written.
const REPO = resolve(import.meta.dirname, '..');
const SYSTEM32 = (...parts: string[]) => join(WINDOWS_DIR, 'System32', ...parts);
const TMP = mkdtempSync(join(tmpdir(), 'gen-approval-tooling-'));
afterAll(() => rmSync(TMP, {recursive: true, force: true}));
let n = 0;
const fresh = (name: string) => join(TMP, `${++n}-${name}`);
const MACHINE = 'S-1-5-21-1-2-3', USER = 'S-1-5-21-1-2-3-1001';
const NOW = new Date('2026-12-02T12:00:00Z');

function synthKey(role: ApprovalRole, keyId?: string) {
  const privateKeyPath = fresh(`${role}.pem`), publicKeyPath = fresh(`${role}.pub.json`);
  const key = generateRoleKey({role, keyId, privateKeyPath, publicKeyPath, unencrypted: true});
  return {key, publicKeyPath, privateKeyPath, privateKey: loadRolePrivateKey(readFileSync(privateKeyPath, 'utf8'))};
}
const review = synthKey('securityReview'), lock = synthKey('operatorSourceLock');
const KEYS: RolePublicKey[] = [review.key, lock.key];

function fixture(over: {artifact?: Record<string, unknown>; tamperEvidence?: boolean; tamperLauncher?: boolean; blob?: string} = {}) {
  const dir = fresh('host');
  const launcherPath = `${dir}-launcher.exe`, evidenceRef = `${dir}-evidence.json`, entryPath = `${dir}-worker.mjs`, nodePath = `${dir}-node.exe`, configPath = `${dir}-config.json`;
  writeFileSync(launcherPath, 'synthetic launcher bytes');
  writeFileSync(entryPath, 'synthetic worker bundle');
  writeFileSync(nodePath, 'synthetic node bytes');
  const blobs = Object.fromEntries(Object.entries(APPROVAL_SOURCE_FILES).map(([field, path]) => [field, gitBlobSha(readFileSync(join(REPO, path)))])) as Record<keyof typeof APPROVAL_SOURCE_FILES, string>;
  const approvedConfiguration = {backendId: 'windows-appcontainer-v1' as const, launcherPath, launcherSha256: sha256('synthetic launcher bytes'), ...blobs, ...(over.blob ? {backendSourceBlobSha: over.blob} : {}), osRelease: '10.0.20348', platformProofRef: 'synthetic-proof-1'};
  const artifact = {schemaVersion: NATIVE_PROOF_SCHEMA_VERSION, proofKind: 'WINDOWS_APPCONTAINER_NATIVE_TOKEN_NO_NETWORK', nativeTokenProof: true, backendId: 'windows-appcontainer-v1', status: 'PASS', worktreeCleanBeforeProof: true,
    host: {platform: 'win32', osRelease: '10.0.20348'}, hostTokenContext: {integrityLevel: 'Medium', elevated: false, administratorsGroupMember: false},
    approvedConfiguration: {launcherSha256: approvedConfiguration.launcherSha256, ...blobs}, cases: REQUIRED_NATIVE_PROOF_CASE_IDS.map(caseId => ({caseId, status: 'PASS'})), ...over.artifact};
  const evidence = Buffer.from(JSON.stringify(artifact));
  writeFileSync(evidenceRef, evidence);
  const config = {version: 1, approved: true, stagingRoot: `${dir}-staging`, approvedConfiguration,
    proof: {platformProofRef: 'synthetic-proof-1', platform: 'win32', status: 'PASS', recordedAt: NOW.toISOString(), backendId: 'windows-appcontainer-v1', backendConfigurationSha256: windowsAppContainerConfigurationSha256(approvedConfiguration), backendSourceBlobSha: approvedConfiguration.backendSourceBlobSha, proofScriptBlobSha: blobs.proofScriptBlobSha, evidenceRef, evidenceSha256: sha256(evidence)},
    worker: {entryPath, entrySha256: sha256('synthetic worker bundle'), nodePath, nodeSha256: sha256('synthetic node bytes')}};
  writeFileSync(configPath, JSON.stringify(config));
  if (over.tamperEvidence) writeFileSync(evidenceRef, Buffer.concat([evidence, Buffer.from(' ')]));
  if (over.tamperLauncher) writeFileSync(launcherPath, 'other launcher bytes');
  return {configPath, config, evidence, approvedConfiguration};
}

describe('role key generation (synthetic keys in a temp dir)', () => {
  // Native key/CLI cases measured below 19s on the Windows shard; 30s keeps margin without the inherited minute wait.

  it('writes an owner-only private key and a public key record whose fingerprint is the raw key digest', () => {
    expect(review.key).toMatchObject({role: 'securityReview', keyId: 'security-review-v1'});
    expect(lock.key).toMatchObject({role: 'operatorSourceLock', keyId: 'operator-source-lock-v1'});
    expect(review.key.fingerprint).toBe(sha256(Buffer.from(review.key.publicKeyHex, 'hex')));
    expect(readRolePublicKey(review.publicKeyPath)).toEqual(review.key);
    expect(readFileSync(review.publicKeyPath, 'utf8')).not.toContain('PRIVATE');
    expect(review.key.publicKeyHex).not.toBe(lock.key.publicKeyHex);
  });
  it('encrypts the PEM when a passphrase is supplied', { timeout: 30_000 }, () => {
    const privateKeyPath = fresh('enc.pem');
    generateRoleKey({role: 'securityReview', privateKeyPath, publicKeyPath: fresh('enc.pub.json'), passphrase: 'synthetic-passphrase'});
    expect(readFileSync(privateKeyPath, 'utf8')).toContain('ENCRYPTED PRIVATE KEY');
    expect(() => loadRolePrivateKey(readFileSync(privateKeyPath, 'utf8'))).toThrow();
    expect(loadRolePrivateKey(readFileSync(privateKeyPath, 'utf8'), 'synthetic-passphrase').asymmetricKeyType).toBe('ed25519');
  });
  it('requires a passphrase of at least 12 characters or an explicit unencrypted acknowledgement', () => {
    const paths = () => ({privateKeyPath: fresh('p.pem'), publicKeyPath: fresh('p.pub.json')});
    expect(() => generateRoleKey({role: 'securityReview', ...paths()})).toThrow(/passphrase or explicitly acknowledge/);
    expect(() => generateRoleKey({role: 'securityReview', ...paths(), passphrase: 'short'})).toThrow(/at least 12/);
    expect(() => generateRoleKey({role: 'securityReview', ...paths(), passphrase: 'synthetic-passphrase', unencrypted: true})).toThrow(/not both/);
  });
  it('refuses relative paths, overwrites, unknown roles and any path inside a git work tree', () => {
    expect(() => generateRoleKey({role: 'securityReview', privateKeyPath: 'key.pem', publicKeyPath: fresh('a.json'), unencrypted: true})).toThrow(/absolute/);
    expect(() => generateRoleKey({role: 'securityReview', privateKeyPath: review.privateKeyPath, publicKeyPath: fresh('b.json'), unencrypted: true})).toThrow();
    expect(() => generateRoleKey({role: 'securityReview', privateKeyPath: fresh('c.pem'), publicKeyPath: review.publicKeyPath, unencrypted: true})).toThrow(/already exists/);
    expect(() => generateRoleKey({role: 'admin' as ApprovalRole, privateKeyPath: fresh('d.pem'), publicKeyPath: fresh('d.json'), unencrypted: true})).toThrow();
    const inRepo = join(REPO, 'tmp-synthetic-never-written.pem');
    expect(() => writeRestrictedSecretFile(inRepo, 'x')).toThrow(/git work tree/);
    expect(existsSync(inRepo)).toBe(false);
  });
  it('accepts only a protected DACL granting the custodian alone', () => {
    const base: SecuredObject = {path: 'k', exists: true, ownerSid: USER, protected: true, reparsePoint: false, entries: [{sid: USER, allow: true, rights: 0x1f01ff, inheritOnly: false, objectInherit: false}]};
    expect(privateKeyAclProblem(base, USER)).toBeNull();
    expect(privateKeyAclProblem({...base, protected: false}, USER)).toMatch(/inherits/);
    expect(privateKeyAclProblem({...base, reparsePoint: true}, USER)).toMatch(/reparse/);
    expect(privateKeyAclProblem({...base, entries: [...base.entries!, {sid: 'S-1-5-32-544', allow: true, rights: 0x1f01ff, inheritOnly: false, objectInherit: false}]}, USER)).toMatch(/S-1-5-32-544/);
    expect(privateKeyAclProblem({...base, entries: []}, USER)).toMatch(/no access/);
    expect(privateKeyAclProblem({...base, ownerSid: 'S-1-5-32-544'}, USER)).toMatch(/owned by S-1-5-32-544/);
  });
  it('requires exactly one key per role with the configured ids and distinct material', () => {
    expect(checkRoleKeySet(KEYS).securityReview.keyId).toBe('security-review-v1');
    expect(() => checkRoleKeySet([review.key])).toThrow(/Exactly two/);
    expect(() => checkRoleKeySet([review.key, review.key])).toThrow(/Two keys/);
    expect(() => checkRoleKeySet([review.key, {...lock.key, publicKeyHex: review.key.publicKeyHex, fingerprint: review.key.fingerprint}])).toThrow(/both roles/);
    expect(() => checkRoleKeySet([review.key, {...lock.key, keyId: 'other-v1'}])).toThrow(/configured id/);
    expect(() => checkRoleKeySet(KEYS, {securityReview: 'same', operatorSourceLock: 'same'})).toThrow(/must differ/);
    expect(() => checkRoleKeySet([review.key, {...lock.key, fingerprint: 'f'.repeat(64)}])).toThrow();
  });
});

describe('trust anchor and revocation scripts (generated text only; never executed here)', () => {
  it('provisions both role keys, empty REG_MULTI_SZ revocations, a REG_DWORD MinimumEpoch and a protected admin-owned DACL', () => {
    const script = buildTrustAnchorProvisioningScript({keys: KEYS});
    expect(script).toContain(String.raw`'HKLM:\SOFTWARE\Policies\Gen\M03\AppContainerApprovalKeys\security-review-v1'`);
    expect(script).toContain(String.raw`'HKLM:\SOFTWARE\Policies\Gen\M03\AppContainerApprovalKeys\operator-source-lock-v1'`);
    expect(script).toContain(`-Name PublicKey -PropertyType String -Value '${review.key.publicKeyHex}'`);
    expect(script).toContain("-Name Role -PropertyType String -Value 'operatorSourceLock'");
    expect(script).toMatch(/-Name StatementIds -PropertyType MultiString/);
    expect(script).toMatch(/-Name KeyIds -PropertyType MultiString/);
    expect(script).toContain('-Name MinimumEpoch -PropertyType DWord -Value 1');
    expect(script).toContain('SetAccessRuleProtection($true,$false)');
    expect(script).toContain("$a.SetOwner($adm)");
    expect(script).toMatch(/never overwrite/);
    expect(script).toMatch(/IsInRole\(\[Security\.Principal\.WindowsBuiltInRole\]::Administrator\)/);
    expect(script).not.toMatch(/PRIVATE KEY/);
    expect(buildTrustAnchorProvisioningScript({keys: KEYS, minimumEpoch: 7})).toContain('-PropertyType DWord -Value 7');
    expect(() => buildTrustAnchorProvisioningScript({keys: KEYS, minimumEpoch: 0})).toThrow(/epoch/);
    expect(() => buildTrustAnchorProvisioningScript({keys: [review.key]})).toThrow();
    const staged = buildTrustAnchorProvisioningScript({keys: KEYS, paths: approvalPolicyPathsUnder(String.raw`HKCU:\Software\GenStaging`)});
    expect(staged).toContain(String.raw`'HKCU:\Software\GenStaging\Gen\M03\AppContainerApprovalKeys\security-review-v1'`);
    expect(staged).not.toContain('HKLM:');
  });
  it('the ACL the script applies is the one the host reader accepts', () => {
    const entries = [{sid: 'S-1-5-18', rights: 0xf003f}, {sid: 'S-1-5-32-544', rights: 0xf003f}, {sid: 'S-1-5-11', rights: 0x20019}].map(entry => ({...entry, allow: true, inheritOnly: false, objectInherit: false}));
    const object = (path: string): SecuredObject => ({path, exists: true, ownerSid: 'S-1-5-32-544', protected: true, reparsePoint: false, entries});
    const p = approvalPolicyPathsUnder('X');
    const snapshot = {objects: [p.policies, p.gen, p.root, p.keys, p.revocations].map(object),
      keys: KEYS.map(key => ({id: key.keyId, role: key.role, roleKind: 'String', publicKey: key.publicKeyHex, publicKeyKind: 'String'})),
      revocations: {statementIds: [], statementIdsKind: 'MultiString', keyIds: [], keyIdsKind: 'MultiString', minimumEpoch: 1, minimumEpochKind: 'DWord'}};
    expect(evaluateTrustAnchorSnapshot(snapshot)).toEqual(anchorFromPublicKeys(KEYS));
    expect(evaluateTrustAnchorSnapshot({...snapshot, objects: [{...object('w'), entries: [{...entries[2]!, rights: 0x2001f}]}]}).status).toBe('UNAVAILABLE');
  });
  it('revocation is append-only, validates ids and never lowers MinimumEpoch', () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const script = buildRevocationScript({statementIds: [id, id], keyIds: ['security-review-v1', review.key.fingerprint], minimumEpoch: 3});
    expect(script).toContain(`Append 'StatementIds' @('${id}')`);
    expect(script).toContain(`Append 'KeyIds' @('security-review-v1','${review.key.fingerprint}')`);
    expect(script).toContain('if(3 -le $current)');
    expect(script).toContain('-Name MinimumEpoch -Type DWord -Value 3');
    expect(script).not.toMatch(/Remove-Item|Remove-ItemProperty/);
    expect(script).toContain('Threading.Mutex');
    expect(script).toContain('changed while this script ran');
    expect(script).toContain('Read-back of $name');
    expect(script).toContain('Read-back of MinimumEpoch');
    expect(buildRevocationScript({statementIds: [id]})).not.toContain('MinimumEpoch -Type DWord');
    expect(() => buildRevocationScript({})).toThrow(/Nothing to revoke/);
    expect(() => buildRevocationScript({statementIds: ['not-a-uuid']})).toThrow(/UUID/);
    expect(() => buildRevocationScript({statementIds: [id.toUpperCase()]})).toThrow(/UUID/);
    expect(() => buildRevocationScript({keyIds: ["x'; Remove-Item HKLM:\ -Recurse; '"]})).toThrow();
    expect(() => buildRevocationScript({minimumEpoch: 0})).toThrow(/epoch/);
  });
});

describe('binding recomputation from the actual bytes', () => {
  it('recomputes every bound digest and ignores any supplied approvalRecord', () => {
    const {configPath, config, evidence, approvedConfiguration} = fixture();
    const input = recomputeApprovalVerifierInput({configPath, sourceRoot: REPO});
    expect(input).toEqual({evidenceSha256: sha256(evidence), launcherSha256: approvedConfiguration.launcherSha256, launcherSourceBlobSha: approvedConfiguration.launcherSourceBlobSha,
      backendSourceBlobSha: approvedConfiguration.backendSourceBlobSha, proofScriptBlobSha: approvedConfiguration.proofScriptBlobSha, osRelease: '10.0.20348',
      workerEntrySha256: sha256('synthetic worker bundle'), nodeSha256: sha256('synthetic node bytes'), configurationSha256: approvalConfigurationSha256(config)});
    writeFileSync(configPath, JSON.stringify({...config, approvalRecord: {securityReviewRef: 'r', operatorSourceLockRef: 'l', evidenceSha256: 'a'.repeat(64), launcherSha256: 'b'.repeat(64), signature: 'ignored'}}));
    expect(recomputeApprovalVerifierInput({configPath, sourceRoot: REPO})).toEqual(input);
  });
  it('refuses evidence, launcher, source, case-matrix and token-context mismatches', () => {
    const recompute = (over: Parameters<typeof fixture>[0]) => () => recomputeApprovalVerifierInput({configPath: fixture(over).configPath, sourceRoot: REPO});
    expect(recompute({tamperEvidence: true})).toThrow(/evidence artifact bytes/);
    expect(recompute({tamperLauncher: true})).toThrow(/launcher bytes/);
    expect(recompute({blob: 'c'.repeat(40)})).toThrow(/backendSourceBlobSha/);
    expect(recompute({artifact: {cases: REQUIRED_NATIVE_PROOF_CASE_IDS.slice(1).map(caseId => ({caseId, status: 'PASS'}))}})).toThrow(/required native proof case/);
    expect(recompute({artifact: {hostTokenContext: {integrityLevel: 'High', elevated: true, administratorsGroupMember: true}}})).toThrow();
    expect(recompute({artifact: {host: {platform: 'win32', osRelease: '10.0.1'}}})).toThrow(/osRelease/);
    expect(() => recomputeApprovalVerifierInput({configPath: fixture().configPath, sourceRoot: TMP})).toThrow();
  });
  it('accepts host-wiring configs with approvalRoleKeyIds and binds them into configurationSha256', () => {
    const {configPath, config} = fixture();
    const rotated = fresh('rotated-config.json'), ids = {securityReview: 'security-review-v2', operatorSourceLock: 'operator-source-lock-v1'};
    writeFileSync(rotated, JSON.stringify({...config, approvalRoleKeyIds: ids}));
    expect(recomputeApprovalVerifierInput({configPath: rotated, sourceRoot: REPO}).configurationSha256).toBe(approvalConfigurationSha256({...config, approvalRoleKeyIds: ids}));
    expect(recomputeApprovalVerifierInput({configPath: rotated, sourceRoot: REPO}).configurationSha256).not.toBe(recomputeApprovalVerifierInput({configPath, sourceRoot: REPO}).configurationSha256);
    expect(operatorConfigRoleKeyIds(rotated)).toEqual(ids);
    expect(operatorConfigRoleKeyIds(configPath)).toEqual({securityReview: 'security-review-v1', operatorSourceLock: 'operator-source-lock-v1'});
    const bad = fresh('bad-ids.json');
    writeFileSync(bad, JSON.stringify({...config, approvalRoleKeyIds: {securityReview: 'same-v1', operatorSourceLock: 'same-v1'}}));
    expect(() => recomputeApprovalVerifierInput({configPath: bad, sourceRoot: REPO})).toThrow(/must differ/);
    writeFileSync(bad + '2', JSON.stringify({...config, approvalRoleKeyIds: {securityReview: 'a-v1', operatorSourceLock: 'b-v1', extra: 'x'}}));
    expect(() => recomputeApprovalVerifierInput({configPath: bad + '2', sourceRoot: REPO})).toThrow();
  });
  it('derives the host binding from SIDs exactly as the host does', () => {
    expect(hostBindingFromSids(MACHINE, USER)).toBe(hostBindingSha256(MACHINE, USER));
    expect(() => hostBindingFromSids('S-1-5-21-1-2', USER)).toThrow();
    expect(() => hostBindingFromSids(MACHINE, 'Administrator')).toThrow();
  });
});

describe('statement, role signatures and offline check (synthetic; not approval)', () => {
  const {configPath} = fixture();
  const input = recomputeApprovalVerifierInput({configPath, sourceRoot: REPO});
  const hostBinding = hostBindingFromSids(MACHINE, USER);
  const build = (over: Partial<Parameters<typeof buildApprovalStatement>[0]> = {}) => buildApprovalStatement({input, hostBinding, securityReviewRef: 'synthetic-review', operatorSourceLockRef: 'synthetic-lock', supersessionEpoch: 2, validDays: 30, notBefore: NOW, ...over});
  const signBoth = (text: string) => [signApprovalStatement({statementText: text, role: 'securityReview', privateKey: review.privateKey, now: NOW}), signApprovalStatement({statementText: text, role: 'operatorSourceLock', privateKey: lock.privateKey, now: NOW})];
  const check = (record: unknown, over: Partial<Parameters<typeof checkApprovalRecordOffline>[0]> = {}) => checkApprovalRecordOffline({record, input, hostBinding, anchor: anchorFromPublicKeys(KEYS), now: new Date(NOW.getTime() + 1000), ...over});

  it('builds an RFC 8785 statement binding every recomputed field with a fresh UUID and <=30 day window', () => {
    const {statement, text} = build();
    expect(parseCanonicalJson(Buffer.from(text)).ok).toBe(true);
    expect(statement).toMatchObject({...input, hostBinding, schemaVersion: 1, supersessionEpoch: 2, statementKind: 'M03_APPCONTAINER_APPROVAL', backendId: 'windows-appcontainer-v1', notBefore: '2026-12-02T12:00:00Z', notAfter: '2027-01-01T12:00:00Z'});
    expect(statement.statementId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(build().statement.statementId).not.toBe(statement.statementId);
    expect(() => build({validDays: 31})).toThrow(/1 to 30/);
    expect(() => build({validDays: 0})).toThrow(/1 to 30/);
    expect(() => build({supersessionEpoch: 0})).toThrow(/epoch/);
    expect(() => parseApprovalStatementText(JSON.stringify(statement, null, 1))).toThrow(/canonical/);
  });
  it('assembles a record the real verifier accepts offline', () => {
    const {statement, text} = build();
    const record = assembleApprovalRecord({statementText: text, signatures: signBoth(text), trustedKeys: KEYS});
    expect(Object.keys(record.signatures).sort()).toEqual(['operatorSourceLock', 'securityReview']);
    expect(check(record)).toMatchObject({ok: true, statementId: statement.statementId});
  });
  it('refuses wrong-role, untrusted, duplicate, mismatched and expired signatures', { timeout: 30_000 }, () => {
    const {text} = build();
    const [sec, ops] = signBoth(text) as [ReturnType<typeof signApprovalStatement>, ReturnType<typeof signApprovalStatement>];
    const crossSigned = signApprovalStatement({statementText: text, role: 'operatorSourceLock', keyId: 'operator-source-lock-v1', privateKey: review.privateKey, now: NOW});
    expect(() => assembleApprovalRecord({statementText: text, signatures: [sec, crossSigned], trustedKeys: KEYS})).toThrow(/not by the trusted operatorSourceLock key/);
    expect(() => assembleApprovalRecord({statementText: text, signatures: [sec, {...ops, signature: sec.signature}], trustedKeys: KEYS})).toThrow(/does not verify/);
    const rogue = synthKey('operatorSourceLock');
    const rogueSig = signApprovalStatement({statementText: text, role: 'operatorSourceLock', privateKey: rogue.privateKey, now: NOW});
    expect(() => assembleApprovalRecord({statementText: text, signatures: [sec, {...rogueSig, publicKeyHex: lock.key.publicKeyHex}], trustedKeys: KEYS})).toThrow(/does not verify/);
    expect(() => assembleApprovalRecord({statementText: text, signatures: [sec, sec], trustedKeys: KEYS})).toThrow(/Exactly one/);
    expect(() => assembleApprovalRecord({statementText: text, signatures: [sec, ops, ops], trustedKeys: KEYS})).toThrow(/Exactly one/);
    expect(() => assembleApprovalRecord({statementText: build().text, signatures: [sec, ops], trustedKeys: KEYS})).toThrow(/different statement/);
    expect(() => signApprovalStatement({statementText: text, role: 'securityReview', privateKey: review.privateKey, now: new Date('2027-02-01T00:00:00Z')})).toThrow(/expired/);
  });
  it('the offline check fails closed on revocation, epoch floor, host and binding changes', () => {
    const {statement, text} = build();
    const record = assembleApprovalRecord({statementText: text, signatures: signBoth(text), trustedKeys: KEYS});
    expect(check(record, {anchor: anchorFromPublicKeys(KEYS, {statementIds: [statement.statementId]})}).ok).toBe(false);
    expect(check(record, {anchor: anchorFromPublicKeys(KEYS, {keyIds: ['security-review-v1']})}).ok).toBe(false);
    expect(check(record, {anchor: anchorFromPublicKeys(KEYS, {minimumEpoch: 3})}).ok).toBe(false);
    expect(check(record, {hostBinding: hostBindingFromSids(MACHINE, 'S-1-5-21-1-2-3-1002')}).ok).toBe(false);
    expect(check(record, {input: {...input, evidenceSha256: 'e'.repeat(64)}}).ok).toBe(false);
    expect(check(record, {now: new Date('2027-02-01T00:00:00Z')}).ok).toBe(false);
  });
});

describe('CLI end to end (synthetic temp keys)', () => {
  it('statement -> sign -> assemble -> check-record, plus anchor and revoke scripts', () => {
    const lines: string[] = [];
    const run = (...argv: string[]) => runApprovalToolingCli(argv, {log: line => lines.push(line), env: {}});
    const {configPath} = fixture();
    const statementPath = fresh('statement.json'), secSig = fresh('sec.sig.json'), opsSig = fresh('ops.sig.json'), recordPath = fresh('record.json');
    const bind = ['--config', configPath, '--source-root', REPO, '--machine-sid', MACHINE, '--user-sid', USER];
    expect(run('statement', ...bind, '--security-review-ref', 'synthetic-review', '--operator-source-lock-ref', 'synthetic-lock', '--supersession-epoch', '1', '--valid-days', '7', '--out', statementPath)).toBe(0);
    expect(run('sign', '--statement', statementPath, '--role', 'securityReview', '--private-key', review.privateKeyPath, '--out', secSig)).toBe(0);
    expect(run('sign', '--statement', statementPath, '--role', 'operatorSourceLock', '--private-key', lock.privateKeyPath, '--out', opsSig)).toBe(0);
    expect(run('assemble', '--statement', statementPath, '--signature', secSig, '--signature', opsSig, '--public-key', review.publicKeyPath, '--public-key', lock.publicKeyPath, '--out', recordPath)).toBe(0);
    expect(run('check-record', '--record', recordPath, ...bind, '--public-key', review.publicKeyPath, '--public-key', lock.publicKeyPath)).toBe(0);
    expect(lines.at(-1)).toContain('"offlineCheck": "PASS"');
    expect(lines.at(-1)).toContain('not approval');
    expect(run('check-record', '--record', recordPath, ...bind, '--public-key', review.publicKeyPath, '--public-key', lock.publicKeyPath, '--minimum-epoch', '2')).toBe(2);
    expect(() => run('assemble', '--statement', statementPath, '--signature', secSig, '--signature', opsSig, '--public-key', review.publicKeyPath, '--public-key', lock.publicKeyPath, '--out', recordPath)).toThrow();
    const anchorPath = fresh('anchor.ps1'), revokePath = fresh('revoke.ps1');
    expect(run('anchor-script', '--public-key', review.publicKeyPath, '--public-key', lock.publicKeyPath, '--out', anchorPath)).toBe(0);
    expect(readFileSync(anchorPath, 'utf8')).toContain('AppContainerApprovalRevocations');
    expect(run('revoke-script', '--minimum-epoch', '2', '--out', revokePath)).toBe(0);
    expect(() => run('sign', '--statement', statementPath, '--role', 'securityReview', '--private-key', review.privateKeyPath, '--out', fresh('x'), '--passphrase-env', 'MISSING')).toThrow(/empty/);
    expect(() => run('statement', '--bogus')).toThrow();
    expect(() => run('generate-key', '--role', 'securityReview', '--private-key', fresh('n.pem'), '--public-key', fresh('n.pub.json'))).toThrow(/passphrase or explicitly acknowledge/);
    expect(run('help')).toBe(0);
    expect(run('nope')).toBe(1);
  });
});

describe('key rotation with custom role key ids (synthetic)', () => {
  it('provisions, assembles and checks a record signed by a rotated security-review key named in the config', { timeout: 30_000 }, () => {
    const lines: string[] = [];
    const run = (...argv: string[]) => runApprovalToolingCli(argv, {log: line => lines.push(line), env: {}});
    const v2 = {privateKeyPath: fresh('sr-v2.pem'), publicKeyPath: fresh('sr-v2.pub.json')};
    expect(run('generate-key', '--role', 'securityReview', '--key-id', 'security-review-v2', '--private-key', v2.privateKeyPath, '--public-key', v2.publicKeyPath, '--unencrypted')).toBe(0);
    const ids = ['--security-review-key-id', 'security-review-v2'];
    expect(() => run('anchor-script', '--public-key', v2.publicKeyPath, '--public-key', lock.publicKeyPath, '--out', fresh('a.ps1'))).toThrow(/configured id security-review-v1/);
    const anchorPath = fresh('a2.ps1');
    expect(run('anchor-script', '--public-key', v2.publicKeyPath, '--public-key', lock.publicKeyPath, '--out', anchorPath, ...ids)).toBe(0);
    expect(readFileSync(anchorPath, 'utf8')).toContain('security-review-v2');
    const {config} = fixture();
    const configPath = fresh('rot-config.json');
    writeFileSync(configPath, JSON.stringify({...config, approvalRoleKeyIds: {securityReview: 'security-review-v2', operatorSourceLock: 'operator-source-lock-v1'}}));
    const bind = ['--config', configPath, '--source-root', REPO, '--machine-sid', MACHINE, '--user-sid', USER];
    const statementPath = fresh('rot-statement.json'), secSig = fresh('rot-sec.json'), opsSig = fresh('rot-ops.json'), recordPath = fresh('rot-record.json');
    expect(run('statement', ...bind, '--security-review-ref', 'synthetic-review', '--operator-source-lock-ref', 'synthetic-lock', '--supersession-epoch', '1', '--valid-days', '7', '--out', statementPath)).toBe(0);
    expect(run('sign', '--statement', statementPath, '--role', 'securityReview', '--key-id', 'security-review-v2', '--private-key', v2.privateKeyPath, '--out', secSig)).toBe(0);
    expect(run('sign', '--statement', statementPath, '--role', 'operatorSourceLock', '--private-key', lock.privateKeyPath, '--out', opsSig)).toBe(0);
    const assemble = ['assemble', '--statement', statementPath, '--signature', secSig, '--signature', opsSig, '--public-key', v2.publicKeyPath, '--public-key', lock.publicKeyPath];
    expect(() => run(...assemble, '--out', fresh('r.json'))).toThrow(/configured id/);
    expect(run(...assemble, '--out', recordPath, ...ids)).toBe(0);
    const keys = ['--public-key', v2.publicKeyPath, '--public-key', lock.publicKeyPath];
    expect(run('check-record', '--record', recordPath, ...bind, ...keys)).toBe(0);
    expect(lines.at(-1)).toContain('"offlineCheck": "PASS"');
    expect(() => run('check-record', '--record', recordPath, ...bind, ...keys, '--security-review-key-id', 'security-review-v3')).toThrow(/the config requires/);
    const oldConfig = fresh('old-config.json');
    writeFileSync(oldConfig, JSON.stringify(config));
    expect(run('check-record', '--record', recordPath, '--config', oldConfig, '--source-root', REPO, '--machine-sid', MACHINE, '--user-sid', USER, ...keys)).toBe(2);
  });
});

describe('private key DACL on Windows', () => {
  it.runIf(process.platform === 'win32')('replaces explicit default-DACL entries such as SYSTEM with a custodian-only DACL', { timeout: 30_000 }, () => {
    const dir = fresh('no-inherit');
    mkdirSync(dir);
    const whoami = spawnSync(SYSTEM32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {encoding: 'utf8'});
    const sid = /"(S-1-[0-9-]+)"/.exec(whoami.stdout)![1];
    // Nothing inheritable: new files get the token default DACL as explicit ACEs.
    expect(spawnSync(SYSTEM32('icacls.exe'), [dir, '/inheritance:r', '/grant:r', `*${sid}:F`]).status).toBe(0);
    const keyPath = join(dir, 'secret.pem');
    writeRestrictedSecretFile(keyPath, 'synthetic secret');
    const acl = spawnSync(SYSTEM32('icacls.exe'), [keyPath], {encoding: 'utf8'}).stdout;
    expect(acl).not.toMatch(/NT AUTHORITY\\SYSTEM|BUILTIN\\Administrators|\(I\)/);
    expect(readFileSync(keyPath, 'utf8')).toBe('synthetic secret');
    const ownerProbe = spawnSync(SYSTEM32('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', `[IO.File]::GetAccessControl('${keyPath}').GetOwner([Security.Principal.SecurityIdentifier]).Value`], {encoding: 'utf8', env: systemToolEnv(), timeout: 60_000});
    expect(ownerProbe.stdout.trim(), `owner probe stderr: ${ownerProbe.stderr}`).toBe(sid);
    expect(() => writeRestrictedSecretFile(keyPath, 'other')).toThrow(/already exists/);
    expect(readFileSync(keyPath, 'utf8')).toBe('synthetic secret');
  });
});
