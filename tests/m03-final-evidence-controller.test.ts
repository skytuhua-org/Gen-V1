import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { sha256Hex as sha256 } from '../packages/core/hash.ts';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CommandEvidence } from '../packages/contracts/implementation-evidence.ts';
import { gitBlobSha, REQUIRED_NATIVE_PROOF_CASE_IDS } from '../packages/core/windows-appcontainer-host-config.ts';
import { canonicalJson, DEFAULT_APPROVAL_ROLE_KEY_IDS, type ApprovalRole, type ApprovalTrustAnchor } from '../packages/core/windows-appcontainer-approval-verifier.ts';
import { HOST_RUNTIME_SOURCES } from '../scripts/prove-windows-appcontainer-packaged.ts';
import {
  auditExistingM03Bundles, checkLegacyRecord, consumeM03FinalBundle, evaluateM03FinalEvidence, LEGACY_M03_RECORD, M03_BOUND_SOURCES,
  matchesRequiredCommand, NATIVE_PROOF_SCHEMA_VERSION, publishM03FinalBundle, REQUIRED_PACKAGED_CASE_IDS, REQUIRED_VALIDATION_COMMANDS, REQUIRED_WIRING_TEST_FILES,
  repositoryIo, type ControllerIo, type M03FinalInputs, type M03ReleaseAuthorizationEvaluationInput,
} from '../scripts/m03-final-evidence-controller.ts';

// Synthetic fixtures only: none of these bytes is M03 proof.
const repo = resolve(import.meta.dirname, '..');
const BASE = 'a'.repeat(40), OS = '10.0.20348', NODE = 'v24.22.2';
const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2));
const LAUNCHER = 'dist/synthetic/gen-appcontainer-launcher.exe', LOCK = 'synthetic/M03-source-lock.json';
const NATIVE = 'synthetic/native-proof.json', PACKAGED = 'synthetic/packaged-proof.json';
const RELEASE_AUTH = 'synthetic/m03-release-authorization.json', SECURITY_REPORT = 'synthetic/security-review-report.json', OPERATOR_REPORT = 'synthetic/operator-source-lock-report.json';

function memoryIo(files: Map<string, Buffer>): ControllerIo { return { readBytes: path => files.get(path) ?? null }; }
const token = { integrityLevel: 'Medium', elevated: false, administratorsGroupMember: false };

function receipt(files: Map<string, Buffer>, name: string, argv: string[], startedAt: string, endedAt: string, status: CommandEvidence['status'] = 'PASS', gitHead = BASE): CommandEvidence {
  const exitCode = status === 'FAIL' ? 1 : 0, termination = 'NONE' as const;
  const log = Buffer.from(`${JSON.stringify({ argv, cwd: '<REPO_ROOT>', exitCode, termination, startedAt, endedAt, gitHead, worktreeClean: true })}\n\nsynthetic output\n`);
  const boundedLogRef = `synthetic/logs/${name}.log`;
  files.set(boundedLogRef, log);
  return { argv, cwdIdentity: '<REPO_ROOT>', executableIdentity: `node ${NODE}; pnpm 10.30.3`, startedAt, endedAt, exitCode, termination, status, boundedLogRef, logDigest: sha256(log) };
}

function fixture() {
  const files = new Map<string, Buffer>();
  files.set(LEGACY_M03_RECORD.path, readFileSync(resolve(repo, LEGACY_M03_RECORD.path)));
  for (const path of Object.values(M03_BOUND_SOURCES)) files.set(path, Buffer.from(`synthetic source ${path}\n`));
  files.set(LAUNCHER, Buffer.from('synthetic launcher bytes'));
  const blob = (path: string) => gitBlobSha(files.get(path)!);
  const launcherSha256 = sha256(files.get(LAUNCHER)!);
  files.set(LOCK, json({ schemaVersion: 3, auditAncestorSha: BASE, executionBaseSha: BASE, inspectedPaths: Object.values(M03_BOUND_SOURCES).map(path => ({ path, blobSha: blob(path) })), publicContracts: [], acceptedDependencyCommits: [], approvedDrift: [] }));
  const native = {
    schemaVersion: NATIVE_PROOF_SCHEMA_VERSION, proofKind: 'WINDOWS_APPCONTAINER_NATIVE_TOKEN_NO_NETWORK', nativeTokenProof: true, backendId: 'windows-appcontainer-v1', candidateOnly: true,
    reviewerApproval: false, status: 'PASS', startedAt: '2030-01-01T00:01:00.000Z', completedAt: '2030-01-01T00:02:00.000Z', gitHead: BASE, worktreeCleanBeforeProof: true,
    host: { platform: 'win32', osRelease: OS }, hostTokenContext: token,
    approvedConfiguration: { backendId: 'windows-appcontainer-v1', launcherSha256, launcherSourceBlobSha: blob(M03_BOUND_SOURCES.launcherSourceBlobSha),
      backendSourceBlobSha: blob(M03_BOUND_SOURCES.backendSourceBlobSha), proofScriptBlobSha: blob(M03_BOUND_SOURCES.proofScriptBlobSha), osRelease: OS },
    cases: REQUIRED_NATIVE_PROOF_CASE_IDS.map(caseId => ({ caseId, status: 'PASS' })),
  };
  const packaged = {
    schemaVersion: 1, proofKind: 'WINDOWS_APPCONTAINER_PACKAGED_LAUNCHER_NO_NETWORK', backendId: 'windows-appcontainer-v1', nativeTokenProof: true,
    candidateOnly: true, independentSecurityReview: 'ABSENT', operatorSourceLockApproval: 'ABSENT', networkPolicy: 'none only; allowlist fails closed',
    reviewerApproval: false, activates: false, status: 'PASS', harness: { gitBlobSha: blob(M03_BOUND_SOURCES.packagedHarnessBlobSha) },
    packagedBinding: {
      gitHead: BASE, trackedWorktreeClean: true, inputs: { ok: true, launcherSha256 },
      sourceBlobs: (['launcherSourceBlobSha', 'backendSourceBlobSha', 'proofScriptBlobSha'] as const).map(field => ({ field, path: M03_BOUND_SOURCES[field], gitHead: blob(M03_BOUND_SOURCES[field]), match: true })),
      hostConfigBlob: { path: M03_BOUND_SOURCES.hostConfigBlobSha, gitHead: blob(M03_BOUND_SOURCES.hostConfigBlobSha), match: true },
      hostRuntimeBlobs: (['serverMainBlobSha', 'serverHostBlobSha', 'approvalFenceBlobSha', 'approvalHostBlobSha', 'approvalVerifierBlobSha', 'installCustodyBlobSha', 'trustedModuleResolutionBlobSha', 'trustedModuleResolutionPreloadBlobSha'] as const)
        .map(field => ({ path: M03_BOUND_SOURCES[field], gitHead: blob(M03_BOUND_SOURCES[field]), present: true, match: true })),
      rebuild: { matchesPackaged: true }, installed: { launcherSha256, sameLauncherAsUnpacked: true },
    },
    matrixRun: { startedAt: '2030-01-01T00:04:00.000Z', completedAt: '2030-01-01T00:05:00.000Z', osRelease: OS, launcherSha256, hostTokenContext: token },
    cases: REQUIRED_PACKAGED_CASE_IDS.map(caseId => ({ caseId, kind: 'WORKLOAD_EXECUTED', status: 'PASS' })),
  };
  return { files, native, packaged };
}

function inputsFor(files: Map<string, Buffer>, native: unknown, packaged: unknown): M03FinalInputs {
  files.set(NATIVE, json(native)); files.set(PACKAGED, json(packaged));
  const receipts: M03FinalInputs['receipts'] = [
    { phase: 'repository-native-proof', id: 'native', command: receipt(files, 'native', ['node', '--experimental-transform-types', 'scripts/prove-windows-appcontainer-backend.ts'], '2030-01-01T00:00:30.000Z', '2030-01-01T00:02:30.000Z') },
    { phase: 'packaged-launcher-proof', id: 'packaged', command: receipt(files, 'packaged', ['node', 'scripts/prove-windows-appcontainer-packaged.ts', 'drive'], '2030-01-01T00:03:30.000Z', '2030-01-01T00:05:30.000Z') },
    { phase: 'host-wiring-live-revocation', id: 'wiring', command: receipt(files, 'wiring', ['corepack', 'pnpm', 'exec', 'vitest', 'run', ...REQUIRED_WIRING_TEST_FILES, '--maxWorkers=1'], '2030-01-01T00:06:00.000Z', '2030-01-01T00:07:00.000Z') },
    ...Object.entries(REQUIRED_VALIDATION_COMMANDS).map(([id, argv], index) => ({ phase: 'validation-commands' as const, id,
      command: receipt(files, id, ['corepack', 'pnpm@10.30.3', ...argv.slice(1)], `2030-01-01T01:0${index}:00.000Z`, `2030-01-01T01:0${index}:30.000Z`) })),
  ];
  return { schemaVersion: 1, kind: 'M03_FINAL_EVIDENCE_INPUTS', bundleId: 'M03-final-synthetic', baseSha: BASE, platform: `Windows Server 2022 ${OS}; win32; x64`, osRelease: OS,
    nodeVersion: NODE, packageManagerVersion: 'pnpm@10.30.3', sourceLockPath: LOCK, nativeProof: { path: NATIVE, sha256: sha256(files.get(NATIVE)!) },
    packagedProof: { path: PACKAGED, sha256: sha256(files.get(PACKAGED)!) }, launcherPath: LAUNCHER, receipts, changedFiles: ['docs/implementation/v3/M03-verification-final-synthetic.json'], remainingGates: [] };
}
const complete = () => { const { files, native, packaged } = fixture(); return { files, inputs: inputsFor(files, native, packaged), native, packaged }; };

describe('repository path containment', () => {
  it('accepts in-root names with leading dots while rejecting traversal', () => {
    const root = mkdtempSync(join(tmpdir(), 'm03-path-containment-'));
    try {
      mkdirSync(join(root, '..inside'), { recursive: true });
      writeFileSync(join(root, '..inside', 'log'), 'evidence');
      const io = repositoryIo(root);
      expect(io.readBytes('..inside/log')?.toString('utf8')).toBe('evidence');
      expect(io.readBytes('../outside')).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
const codes = (items: { code: string }[]) => items.map(item => item.code);
const phaseStatus = (result: { phases: { id: string; status: string }[] }, id: string) => result.phases.find(phase => phase.id === id)?.status;

interface SyntheticReleaseKey { keyId: string; role: ApprovalRole; publicKeyHex: string; privateKey: KeyObject }
function syntheticReleaseKey(keyId: string, role: ApprovalRole): SyntheticReleaseKey {
  const pair = generateKeyPairSync('ed25519');
  const jwk = pair.publicKey.export({ format: 'jwk' }) as { x?: string };
  return { keyId, role, publicKeyHex: Buffer.from(jwk.x!, 'base64url').toString('hex'), privateKey: pair.privateKey };
}
const releaseKeys = [syntheticReleaseKey(DEFAULT_APPROVAL_ROLE_KEY_IDS.securityReview, 'securityReview'), syntheticReleaseKey(DEFAULT_APPROVAL_ROLE_KEY_IDS.operatorSourceLock, 'operatorSourceLock')] as const;
const releaseAnchor = (over: Partial<Extract<ApprovalTrustAnchor, { status: 'AVAILABLE' }>> = {}): ApprovalTrustAnchor => ({
  status: 'AVAILABLE', keys: releaseKeys.map(({ keyId, role, publicKeyHex }) => ({ keyId, role, publicKeyHex })), revokedStatementIds: [], revokedKeyIds: [], minimumEpoch: 1, ...over,
});
function signReleaseStatement(text: string, role: ApprovalRole, key: SyntheticReleaseKey): string {
  return sign(null, Buffer.concat([Buffer.from(`M03_FINAL_EVIDENCE_RELEASE/${role}
`, 'utf8'), Buffer.from(text, 'utf8')]), key.privateKey).toString('base64');
}
/** Builds a synthetic externally signed release authorization and the report-verification receipts that make it countable. */
function releaseOptionsFor(files: Map<string, Buffer>, inputs: M03FinalInputs, includeReceipts = true): M03ReleaseAuthorizationEvaluationInput {
  files.set(SECURITY_REPORT, json({ kind: 'synthetic-independent-security-review', outcome: 'no exceptions', sourceHashes: true }));
  files.set(OPERATOR_REPORT, json({ kind: 'synthetic-operator-source-lock', decision: 'approve exact bytes' }));
  if (includeReceipts) inputs.receipts.push(
    { phase: 'independent-security-review', id: 'security-review-report-verification', command: receipt(files, 'security-review-report', ['node', 'scripts/verify-report.ts', SECURITY_REPORT], '2030-01-01T02:00:00.000Z', '2030-01-01T02:00:30.000Z') },
    { phase: 'independent-security-review', id: 'operator-source-lock-report-verification', command: receipt(files, 'operator-source-lock-report', ['node', 'scripts/verify-report.ts', OPERATOR_REPORT], '2030-01-01T02:01:00.000Z', '2030-01-01T02:01:30.000Z') },
  );
  const finalInputBytes = json(inputs);
  const blob = (path: string) => gitBlobSha(files.get(path)!);
  const currentBlob = (field: keyof typeof M03_BOUND_SOURCES) => blob(M03_BOUND_SOURCES[field]);
  const statement = {
    schemaVersion: 1, statementKind: 'M03_FINAL_EVIDENCE_RELEASE', backendId: 'windows-appcontainer-v1', executionProfileId: 'WORKSPACE_EXECUTE_NO_NETWORK',
    baseSha: inputs.baseSha, sourceLockSha256: sha256(files.get(LOCK)!), finalInputsSha256: sha256(finalInputBytes),
    nativeProofSha256: sha256(files.get(NATIVE)!), packagedProofSha256: sha256(files.get(PACKAGED)!), launcherSha256: sha256(files.get(LAUNCHER)!),
    launcherSourceBlobSha: currentBlob('launcherSourceBlobSha'), backendSourceBlobSha: currentBlob('backendSourceBlobSha'), proofScriptBlobSha: currentBlob('proofScriptBlobSha'),
    packagedHarnessBlobSha: currentBlob('packagedHarnessBlobSha'), hostConfigBlobSha: currentBlob('hostConfigBlobSha'),
    hostRuntimeBlobs: [...HOST_RUNTIME_SOURCES].sort().map(path => ({ path, blobSha: blob(path) })), osRelease: inputs.osRelease,
    securityReviewReportSha256: sha256(files.get(SECURITY_REPORT)!), operatorSourceLockReportSha256: sha256(files.get(OPERATOR_REPORT)!),
    hostScope: 'single-host-proof', securityReviewRef: 'synthetic-review-ref', operatorSourceLockRef: 'synthetic-operator-ref', supersessionEpoch: 1,
    notBefore: '2029-12-31T00:00:00Z', notAfter: '2030-01-15T00:00:00Z', statementId: randomUUID(),
  };
  const text = canonicalJson(statement);
  files.set(RELEASE_AUTH, json({ schemaVersion: 1, kind: 'M03_FINAL_EVIDENCE_RELEASE_AUTHORIZATION', statement: text, signatures: {
    securityReview: { keyId: releaseKeys[0].keyId, signature: signReleaseStatement(text, 'securityReview', releaseKeys[0]) },
    operatorSourceLock: { keyId: releaseKeys[1].keyId, signature: signReleaseStatement(text, 'operatorSourceLock', releaseKeys[1]) },
  } }));
  return { artifactPath: RELEASE_AUTH, securityReviewReportPath: SECURITY_REPORT, operatorSourceLockReportPath: OPERATOR_REPORT, finalInputBytes, trustAnchor: releaseAnchor(), now: new Date('2030-01-01T00:00:00Z') };
}

describe('M03 final evidence controller (synthetic inputs)', () => {
  it('reaches at most PARTIAL: review/approval identity holds at HOLD_CONTRACT_SHAPE and nothing is accepted', () => {
    const { files, inputs } = complete();
    const result = evaluateM03FinalEvidence(inputs, memoryIo(files));
    expect(result.issues).toEqual([]);
    for (const id of ['repository-native-proof', 'packaged-launcher-proof', 'host-wiring-live-revocation', 'validation-commands']) expect(phaseStatus(result, id)).toBe('PASS');
    expect(phaseStatus(result, 'independent-security-review')).toBe('BLOCKED');
    expect(result.status).toBe('PARTIAL');
    expect(result.accepted).toBe(false);
    expect(result.bundle?.reviewerApproval).toBe(false);
    expect(result.bundle?.flags.every(flag => !flag.enabled)).toBe(true);
    expect(result.missingInputs.some(item => item.input.includes('External M03 final-evidence release authorization'))).toBe(true);
    expect(result.legacy).toMatchObject({ preserved: true, outcome: 'PARTIAL', migration: 'HOLD_CONTRACT_SHAPE', parsesAsV3: false });
  });

  it('is BLOCKED with no bundle and names every missing input when nothing is supplied', () => {
    const { files } = fixture();
    files.delete(M03_BOUND_SOURCES.approvalFenceBlobSha);
    const inputs = { ...complete().inputs, sourceLockPath: null, nativeProof: null, packagedProof: null, launcherPath: null, receipts: [] };
    const result = evaluateM03FinalEvidence(inputs, memoryIo(files));
    expect(result.status).toBe('BLOCKED');
    expect(result.bundle).toBeNull();
    const missing = result.missingInputs.map(item => item.input).join(' | ');
    for (const text of ['SourceLockV3', 'Repository native proof', 'Packaged-launcher proof', '#3224', 'pnpm typecheck', 'External M03 final-evidence release authorization']) expect(missing).toContain(text);
  });

  it('rejects altered proof bytes, a stale backend source and an altered executable', () => {
    let { files, inputs } = complete();
    files.set(NATIVE, Buffer.concat([files.get(NATIVE)!, Buffer.from(' ')]));
    let result = evaluateM03FinalEvidence(inputs, memoryIo(files));
    expect(codes(result.issues)).toContain('PROOF_DIGEST_MISMATCH');
    expect(phaseStatus(result, 'repository-native-proof')).toBe('BLOCKED');

    ({ files, inputs } = complete());
    files.set(M03_BOUND_SOURCES.backendSourceBlobSha, Buffer.from('changed backend'));
    result = evaluateM03FinalEvidence(inputs, memoryIo(files));
    expect(codes(result.issues).filter(code => code === 'STALE_BACKEND_SOURCE').length).toBeGreaterThanOrEqual(3);
    expect(phaseStatus(result, 'repository-native-proof')).toBe('BLOCKED');
    expect(phaseStatus(result, 'packaged-launcher-proof')).toBe('BLOCKED');

    ({ files, inputs } = complete());
    files.set(LAUNCHER, Buffer.from('other launcher'));
    result = evaluateM03FinalEvidence(inputs, memoryIo(files));
    expect(codes(result.issues)).toContain('EXECUTABLE_DIGEST_MISMATCH');
  });

  it('binds base, platform, token and launcher identity', () => {
    const { files, native, packaged } = fixture();
    const result = evaluateM03FinalEvidence(inputsFor(files,
      { ...native, gitHead: 'b'.repeat(40), host: { platform: 'win32', osRelease: '10.0.26100' }, hostTokenContext: { ...token, elevated: true } },
      { ...packaged, matrixRun: { ...packaged.matrixRun, launcherSha256: 'c'.repeat(64) } }), memoryIo(files));
    expect(codes(result.issues)).toEqual(expect.arrayContaining(['STALE_PROOF_BASE', 'PLATFORM_MISMATCH', 'PRIVILEGED_PROOF_TOKEN', 'EXECUTABLE_DIGEST_MISMATCH']));
  });

  it('requires every packaged host-runtime source to be present and bound to the current blob', () => {
    const { files, native, packaged } = fixture();
    const missing = { ...packaged, packagedBinding: { ...packaged.packagedBinding, hostRuntimeBlobs: packaged.packagedBinding.hostRuntimeBlobs.filter((row: { path: string }) => row.path !== M03_BOUND_SOURCES.installCustodyBlobSha) } };
    let result = evaluateM03FinalEvidence(inputsFor(files, native, missing), memoryIo(files));
    expect(codes(result.issues)).toContain('STALE_HOST_RUNTIME_SOURCE');
    expect(phaseStatus(result, 'packaged-launcher-proof')).toBe('BLOCKED');
    const staleRows = packaged.packagedBinding.hostRuntimeBlobs.map((row: { path: string; gitHead: string; present: boolean; match: boolean }) => row.path === M03_BOUND_SOURCES.trustedModuleResolutionBlobSha ? { ...row, gitHead: '0'.repeat(40) } : row);
    result = evaluateM03FinalEvidence(inputsFor(files, native, { ...packaged, packagedBinding: { ...packaged.packagedBinding, hostRuntimeBlobs: staleRows } }), memoryIo(files));
    expect(codes(result.issues)).toContain('STALE_HOST_RUNTIME_SOURCE');
  });

  it('never turns BLOCKED or INCONCLUSIVE rows into PASS and checks the recorded roll-up', () => {
    const { files, native, packaged } = fixture();
    const extra = [...packaged.cases, { caseId: 'restart-approval-revocation', kind: 'LIFECYCLE', status: 'BLOCKED' }];
    let result = evaluateM03FinalEvidence(inputsFor(files, native, { ...packaged, cases: extra, status: 'BLOCKED' }), memoryIo(files));
    expect(codes(result.issues)).toEqual(['NON_PASS_ROW']);
    expect(phaseStatus(result, 'packaged-launcher-proof')).toBe('BLOCKED');
    result = evaluateM03FinalEvidence(inputsFor(files, native, { ...packaged, cases: extra, status: 'PASS' }), memoryIo(files));
    expect(codes(result.issues)).toContain('STATUS_MISMATCH');
    const inconclusive = native.cases.map(row => row.caseId === 'dns-lookup' ? { ...row, status: 'INCONCLUSIVE' } : row);
    result = evaluateM03FinalEvidence(inputsFor(files, { ...native, cases: inconclusive, status: 'INCONCLUSIVE' }, packaged), memoryIo(files));
    expect(result.phases.find(phase => phase.id === 'repository-native-proof')?.requiredCases.find(item => item.id === 'dns-lookup')?.status).toBe('NOT_RUN');
    expect(phaseStatus(result, 'repository-native-proof')).toBe('BLOCKED');
  });

  it('requires the exact trusted-layout, junction, pair and firewall packaged rows', () => {
    for (const id of ['trusted-layout-custody', 'per-user-install-custody-held', 'trusted-layout-user-write-denied', 'trusted-layout-removed',
      'runtime-junction-create', 'host-junction-swap-midrun', 'preexisting-junction-refused', 'concurrent-second-user-staging-B-kill-first-A',
      'concurrent-kill-isolation-kill-first-B', 'negative-control-tcp-public', 'firewall-state-restored', 'secret-ref-revocation-isolation',
      'approval-absent-no-launch', 'approval-unverified-no-launch', 'approval-verified-launch', 'live-statement-revocation', 'restart-no-resurrection',
      'anchor-removal-fences', 'epoch-floor-revocation', 'key-revocation', 'approval-ledger-recorded', 'stores-preserved-after-revocation', 'synthetic-anchor-removed']) expect(REQUIRED_PACKAGED_CASE_IDS).toContain(id);
    expect(REQUIRED_PACKAGED_CASE_IDS).not.toContain('junction-swap');
    expect(REQUIRED_PACKAGED_CASE_IDS).not.toContain('restart-approval-revocation');
    expect(new Set(REQUIRED_PACKAGED_CASE_IDS).size).toBe(REQUIRED_PACKAGED_CASE_IDS.length);
    const { files, native, packaged } = fixture();
    const without = packaged.cases.filter(row => !row.caseId.startsWith('trusted-layout-'));
    const legacyShape = [...without, { caseId: 'junction-swap', kind: 'WORKLOAD_EXECUTED', status: 'PASS' }];
    const result = evaluateM03FinalEvidence(inputsFor(files, native, { ...packaged, cases: legacyShape }), memoryIo(files));
    expect(phaseStatus(result, 'packaged-launcher-proof')).toBe('BLOCKED');
    expect(result.missingInputs.filter(item => item.input.includes('trusted-layout-')).length).toBe(3);
    const blockedRow = packaged.cases.map(row => row.caseId === 'trusted-layout-custody' ? { ...row, status: 'BLOCKED' as const } : row);
    const blocked = evaluateM03FinalEvidence(inputsFor(files, native, { ...packaged, cases: blockedRow, status: 'BLOCKED' }), memoryIo(files));
    expect(blocked.phases.find(phase => phase.id === 'packaged-launcher-proof')?.requiredCases.find(item => item.id === 'trusted-layout-custody')?.status).toBe('NOT_RUN');
    expect(phaseStatus(blocked, 'packaged-launcher-proof')).toBe('BLOCKED');
  });

  it('reports an observed required-case failure as FAIL', () => {
    const { files, native, packaged } = fixture();
    const failed = native.cases.map(row => row.caseId === 'outside-write' ? { ...row, status: 'FAIL' } : row);
    const result = evaluateM03FinalEvidence(inputsFor(files, { ...native, cases: failed, status: 'FAIL' }, packaged), memoryIo(files));
    expect(phaseStatus(result, 'repository-native-proof')).toBe('FAIL');
    expect(result.status).toBe('FAIL');
  });

  it('accepts only strict, digest-bound command receipts that bracket the proof run', () => {
    const { files, inputs } = complete();
    const [nativeReceipt] = inputs.receipts;
    files.set(nativeReceipt!.command.boundedLogRef, Buffer.from('tampered'));
    let result = evaluateM03FinalEvidence(inputs, memoryIo(files));
    expect(codes(result.issues)).toEqual(expect.arrayContaining(['LOG_DIGEST_MISMATCH', 'LOG_HEADER_MISMATCH']));
    expect(phaseStatus(result, 'repository-native-proof')).toBe('BLOCKED');

    const fresh = complete();
    const late = receipt(fresh.files, 'late', ['node', 'scripts/prove-windows-appcontainer-backend.ts'], '2030-01-01T00:01:30.000Z', '2030-01-01T00:03:00.000Z');
    const timedOut = { ...receipt(fresh.files, 'typecheck-timeout', ['pnpm', 'typecheck'], '2030-01-01T02:00:00.000Z', '2030-01-01T02:00:01.000Z'), termination: 'TIMEOUT' as const };
    const receipts = fresh.inputs.receipts.filter(item => item.id !== 'native' && item.id !== 'typecheck');
    result = evaluateM03FinalEvidence({ ...fresh.inputs, receipts: [...receipts, { phase: 'repository-native-proof', id: 'late', command: late }, { phase: 'validation-commands', id: 'typecheck', command: timedOut }] }, memoryIo(fresh.files));
    expect(result.missingInputs.map(item => item.input).join()).toContain('brackets its startedAt/completedAt');
    expect(codes(result.issues)).toContain('PASS_WITHOUT_OBSERVED_SUCCESS');
    expect(phaseStatus(result, 'validation-commands')).toBe('BLOCKED');
  });

  it('binds every receipt to the bundle base and a clean tree', () => {
    const { files, inputs } = complete();
    const stale = receipt(files, 'typecheck-old', ['pnpm', 'typecheck'], '2030-01-01T02:00:00.000Z', '2030-01-01T02:00:30.000Z', 'PASS', 'b'.repeat(40));
    const receipts = [...inputs.receipts.filter(item => item.id !== 'typecheck'), { phase: 'validation-commands' as const, id: 'typecheck', command: stale }];
    const result = evaluateM03FinalEvidence({ ...inputs, receipts }, memoryIo(files));
    expect(codes(result.issues)).toEqual(['RECEIPT_BASE_MISMATCH']);
    expect(phaseStatus(result, 'validation-commands')).toBe('BLOCKED');
  });

  it('never counts a filtered test run as the whole suite', () => {
    const { files, inputs } = complete();
    const filtered = receipt(files, 'wiring-filtered', ['pnpm', 'exec', 'vitest', 'run', ...REQUIRED_WIRING_TEST_FILES, '-t', 'one case'], '2030-01-01T00:06:00.000Z', '2030-01-01T00:07:00.000Z');
    const result = evaluateM03FinalEvidence({ ...inputs, receipts: [...inputs.receipts.filter(item => item.id !== 'wiring'), { phase: 'host-wiring-live-revocation', id: 'wiring', command: filtered }] }, memoryIo(files));
    expect(codes(result.issues)).toEqual(['FILTERED_SUITE_RECEIPT']);
    expect(phaseStatus(result, 'host-wiring-live-revocation')).toBe('BLOCKED');
    expect(matchesRequiredCommand(['pnpm', 'test', '--testNamePattern=one'], ['pnpm', 'test'])).toBe(false);
    expect(matchesRequiredCommand(['pnpm', 'test', '--shard=1/4'], ['pnpm', 'test'])).toBe(false);
  });

  it('matches required pnpm commands exactly, allowing only trailing flags', () => {
    expect(matchesRequiredCommand(['corepack', 'pnpm@10.30.3', 'typecheck'], ['pnpm', 'typecheck'])).toBe(true);
    expect(matchesRequiredCommand(['pnpm', 'test', '--', 'tests/one.test.ts'], ['pnpm', 'test'])).toBe(false);
    expect(matchesRequiredCommand(['pnpm', 'test:no-lease'], ['pnpm', 'test'])).toBe(false);
  });

  it('requires the legacy PARTIAL record to stay byte-identical', () => {
    const { files, inputs } = complete();
    files.set(LEGACY_M03_RECORD.path, json({ outcome: 'PASS' }));
    const result = evaluateM03FinalEvidence(inputs, memoryIo(files));
    expect(codes(result.issues)).toContain('LEGACY_RECORD_ALTERED');
  });

  it('passes review only with a valid external dual-role release authorization while reviewerApproval and activation remain false', () => {
    const { files, inputs } = complete();
    const releaseAuthorization = releaseOptionsFor(files, inputs);
    const result = evaluateM03FinalEvidence(inputs, memoryIo(files), { releaseAuthorization });
    expect(result.issues).toEqual([]);
    expect(result.missingInputs).toEqual([]);
    expect(phaseStatus(result, 'independent-security-review')).toBe('PASS');
    expect(result.status).toBe('PASS');
    expect(result.accepted).toBe(true);
    expect(result.bundle?.reviewerApproval).toBe(false);
    expect(result.bundle?.flags.every(flag => !flag.enabled)).toBe(true);
    expect(result.remainingGates.some(gate => gate.includes('Activation of security.executionProfilesV1 needs a separate explicit decision'))).toBe(true);
  });

  it('fails closed when final-input bytes, signed bindings or the ledger are mutated or replayed', () => {
    const { files, inputs } = complete();
    const releaseAuthorization = releaseOptionsFor(files, inputs);
    const evaluate = (release = releaseAuthorization) => evaluateM03FinalEvidence(inputs, memoryIo(files), { releaseAuthorization: release });
    expect(phaseStatus(evaluate({ ...releaseAuthorization, finalInputBytes: Buffer.concat([releaseAuthorization.finalInputBytes, Buffer.from(' ')]) }), 'independent-security-review')).toBe('BLOCKED');
    expect(evaluate({ ...releaseAuthorization, recordStatement: () => ({ status: 'REPLAY' }) }).accepted).toBe(false);
    const artifact = JSON.parse(files.get(RELEASE_AUTH)!.toString('utf8')) as { statement: string };
    const statementId = (JSON.parse(artifact.statement) as { statementId: string }).statementId;
    const revoked = evaluate({ ...releaseAuthorization, trustAnchor: releaseAnchor({ revokedStatementIds: [statementId] }) });
    expect(revoked.accepted).toBe(false);
    expect(codes(revoked.issues)).toContain('RELEASE_AUTHORIZATION_INVALID');
  });

  it('does not let exact bytes for one final-input manifest authorize a different evaluated object', () => {
    const { files, inputs } = complete();
    const releaseAuthorization = releaseOptionsFor(files, inputs);
    const confused = evaluateM03FinalEvidence({ ...inputs, bundleId: 'M03-final-synthetic-substituted' }, memoryIo(files), { releaseAuthorization });
    expect(confused.accepted).toBe(false);
    expect(phaseStatus(confused, 'independent-security-review')).toBe('BLOCKED');
    expect(confused.missingInputs.map(item => item.input).join(' | ')).toContain('same final-input object being evaluated');
  });

  it('requires the authorization, review report and operator report to be distinct artifacts', () => {
    const { files, inputs } = complete();
    const releaseAuthorization = releaseOptionsFor(files, inputs);
    const artifact = JSON.parse(files.get(RELEASE_AUTH)!.toString('utf8')) as { statement: string; signatures: { securityReview: { keyId: string }; operatorSourceLock: { keyId: string } } };
    const statement = JSON.parse(artifact.statement) as Record<string, unknown>;
    statement['operatorSourceLockReportSha256'] = statement['securityReviewReportSha256'];
    const text = canonicalJson(statement);
    files.set(RELEASE_AUTH, json({ schemaVersion: 1, kind: 'M03_FINAL_EVIDENCE_RELEASE_AUTHORIZATION', statement: text, signatures: {
      securityReview: { keyId: releaseKeys[0].keyId, signature: signReleaseStatement(text, 'securityReview', releaseKeys[0]) },
      operatorSourceLock: { keyId: releaseKeys[1].keyId, signature: signReleaseStatement(text, 'operatorSourceLock', releaseKeys[1]) },
    } }));
    const result = evaluateM03FinalEvidence(inputs, memoryIo(files), { releaseAuthorization: { ...releaseAuthorization, operatorSourceLockReportPath: SECURITY_REPORT } });
    expect(result.accepted).toBe(false);
    expect(result.missingInputs.map(item => item.input).join(' | ')).toContain('three distinct artifacts');
  });

  it('fails closed for same-key/self-authored input and for a missing verified report receipt', () => {
    const sameKey = complete();
    const sameKeyRelease = releaseOptionsFor(sameKey.files, sameKey.inputs);
    const artifact = JSON.parse(sameKey.files.get(RELEASE_AUTH)!.toString('utf8')) as { signatures: { operatorSourceLock: { keyId: string }; securityReview: { keyId: string } } };
    artifact.signatures.operatorSourceLock.keyId = artifact.signatures.securityReview.keyId;
    sameKey.files.set(RELEASE_AUTH, json(artifact));
    const collapsed = evaluateM03FinalEvidence(sameKey.inputs, memoryIo(sameKey.files), { releaseAuthorization: sameKeyRelease });
    expect(collapsed.accepted).toBe(false);
    expect(phaseStatus(collapsed, 'independent-security-review')).toBe('BLOCKED');
    expect(collapsed.issues.find(item => item.code === 'RELEASE_AUTHORIZATION_INVALID')?.message).toContain('SAME_KEY_BOTH_ROLES');

    const missingReceipt = complete();
    const noReceiptRelease = releaseOptionsFor(missingReceipt.files, missingReceipt.inputs, false);
    const blocked = evaluateM03FinalEvidence(missingReceipt.inputs, memoryIo(missingReceipt.files), { releaseAuthorization: noReceiptRelease });
    expect(blocked.accepted).toBe(false);
    expect(phaseStatus(blocked, 'independent-security-review')).toBe('BLOCKED');
    expect(blocked.missingInputs.map(item => item.input).join(' | ')).toContain(SECURITY_REPORT);
  });
});

describe('M03 final bundle consumption and publication', () => {
  const built = () => { const { files, inputs } = complete(); const result = evaluateM03FinalEvidence(inputs, memoryIo(files)); return { files, inputs, result, bytes: json(result.bundle) }; };

  it('re-derives an unaltered bundle without issues but never accepts it while a hold remains', () => {
    const { files, inputs, bytes } = built();
    expect(consumeM03FinalBundle(bytes, inputs, memoryIo(files))).toEqual({ accepted: false, status: 'PARTIAL', issues: [] });
  });

  it('consumes a release-authorized accepted bundle only when the same external authorization input is supplied', () => {
    const { files, inputs } = complete();
    const releaseAuthorization = releaseOptionsFor(files, inputs);
    const result = evaluateM03FinalEvidence(inputs, memoryIo(files), { releaseAuthorization });
    expect(result.accepted).toBe(true);
    expect(consumeM03FinalBundle(json(result.bundle), inputs, memoryIo(files), { releaseAuthorization })).toEqual({ accepted: true, status: 'PASS', issues: [] });
    const withoutAuthorization = consumeM03FinalBundle(json(result.bundle), inputs, memoryIo(files));
    expect(withoutAuthorization.accepted).toBe(false);
    expect(codes(withoutAuthorization.issues)).toEqual(['BUNDLE_NOT_REDERIVED']);
    const mutated = consumeM03FinalBundle(json(result.bundle), inputs, memoryIo(files), { releaseAuthorization: { ...releaseAuthorization, finalInputBytes: Buffer.from('{}') } });
    expect(mutated.accepted).toBe(false);
    expect(codes(mutated.issues)).toEqual(['BUNDLE_NOT_REDERIVED']);
  });

  it('fails consumption for an altered proof, backend source, executable, log or lock', () => {
    const alter = (change: (files: Map<string, Buffer>) => void) => { const { files, inputs, bytes } = built(); change(files); return codes(consumeM03FinalBundle(bytes, inputs, memoryIo(files)).issues); };
    expect(alter(files => files.set(NATIVE, Buffer.from('{}')))).toEqual(expect.arrayContaining(['PROOF_DIGEST_MISMATCH', 'BUNDLE_NOT_REDERIVED']));
    expect(alter(files => files.set(M03_BOUND_SOURCES.backendSourceBlobSha, Buffer.from('x')))).toContain('STALE_BACKEND_SOURCE');
    expect(alter(files => files.set(LAUNCHER, Buffer.from('x')))).toContain('EXECUTABLE_DIGEST_MISMATCH');
    expect(alter(files => files.set('synthetic/logs/typecheck.log', Buffer.from('x')))).toContain('LOG_DIGEST_MISMATCH');
    expect(alter(files => files.set(LOCK, Buffer.from('{}')))).toContain('SOURCE_LOCK_INVALID');
  });

  it('never trusts the bundle own phases, cases, flags or gates', () => {
    const { files, inputs, result } = built();
    const check = (bundle: unknown) => consumeM03FinalBundle(json(bundle), inputs, memoryIo(files));
    const stripped = { ...result.bundle, phases: result.bundle!.phases.filter(phase => !['independent-security-review', 'packaged-launcher-proof'].includes(phase.id)),
      remainingGates: result.bundle!.remainingGates.filter(gate => !gate.startsWith('HOLD_') && !gate.startsWith('independent-security-review')) };
    const forged = { ...result.bundle, phases: result.bundle!.phases.map(phase => ({ ...phase, status: 'PASS', requiredCases: phase.requiredCases.map(item => ({ ...item, status: 'PASS' })) })) };
    const enabled = { ...result.bundle, flags: result.bundle!.flags.map(flag => ({ ...flag, enabled: true })) };
    for (const bundle of [stripped, forged, enabled]) {
      const consumed = check(bundle);
      expect(consumed.accepted).toBe(false);
      expect(consumed.status).toBe('PARTIAL');
      expect(codes(consumed.issues)).toEqual(['BUNDLE_NOT_REDERIVED']);
    }
    expect(codes(check({ ...result.bundle, reviewerApproval: true }).issues)).toEqual(['BUNDLE_SHAPE_INVALID']);
    expect(codes(consumeM03FinalBundle(json(result.bundle), { ...inputs, kind: 'OTHER' }, memoryIo(files)).issues)).toEqual(['INPUTS_INVALID']);
  });

  it('publishes only an accepted bundle to a new final path, never over preserved evidence', () => {
    const { result } = built();
    const written = new Map<string, string>();
    const sink = { exists: (path: string) => written.has(path), write: (path: string, text: string) => { written.set(path, text); } };
    const target = 'docs/implementation/v3/M03-verification-final-synthetic.json';
    expect(() => publishM03FinalBundle(result, target, sink)).toThrow(/Only an accepted PASS bundle/);
    expect(() => publishM03FinalBundle({ ...result, accepted: true }, LEGACY_M03_RECORD.path, sink)).toThrow(/preserved evidence/);
    expect(() => publishM03FinalBundle({ ...result, accepted: true }, 'docs/implementation/v3/M03-verification-container-2026-12-01.json', sink)).toThrow(/preserved evidence/);
    expect(publishM03FinalBundle({ ...result, accepted: true }, target, sink)).toBe(target);
    expect(() => publishM03FinalBundle({ ...result, accepted: true }, target, sink)).toThrow(/append-only/);
  });
});

describe('M03 committed evidence (read-only)', () => {
  const io = repositoryIo(repo);
  it('preserves the legacy PARTIAL record without migration', () => {
    expect(checkLegacyRecord(io)).toEqual({ path: LEGACY_M03_RECORD.path, preserved: true, outcome: 'PARTIAL', migration: 'HOLD_CONTRACT_SHAPE', parsesAsV3: false });
  });
  it('validates earlier V3 bundles with the shared schema and never computes PASS', () => {
    const audits = auditExistingM03Bundles(io);
    expect(audits.length).toBe(3);
    for (const audit of audits) {
      expect(audit.schemaValid).toBe(true);
      expect(audit.reviewerApproval).toBe(false);
      expect(audit.computedStatus).not.toBe('PASS');
    }
  });
  it('does not accept the current committed candidate proofs as final evidence', () => {
    const pin = (path: string) => ({ path, sha256: sha256(readFileSync(resolve(repo, path))) });
    const result = evaluateM03FinalEvidence({ ...complete().inputs, baseSha: 'f'.repeat(40), sourceLockPath: null, launcherPath: null, receipts: [],
      nativeProof: pin('docs/implementation/v3/m03-windows-appcontainer-native-proof.json'), packagedProof: pin('docs/implementation/v3/m03-windows-appcontainer-packaged-proof.json') }, io);
    expect(result.accepted).toBe(false);
    expect(result.status).not.toBe('PASS');
  });
});
