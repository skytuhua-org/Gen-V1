// Host side of the secret scan (issue #1331, plan r1 §3): fingerprint key
// custody, scan/approval store records, approval validation and the
// SECRET_DETECTED/SECRET_APPROVAL_INVALID enforcement decisions. The pure
// scanner lives in secret-scan.ts; this module owns no git calls — callers
// hand it the already-collected diff and binding.

import { mkdirSync, openSync, readSync, writeSync, closeSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { HarnessError } from '../contracts/index.ts';
import { capabilityEnabled } from '../core/capability-flags.ts';
import { getPreferences } from '../contracts/preferences.ts';
import type { SecretScanResultV1 } from './secret-scan.ts';

const SCAN_KIND = 'workspaceSecretScan';
const APPROVAL_KIND = 'workspaceSecretApproval';
const APPROVAL_TTL_MS = 15 * 60 * 1000;
const PRUNE_AGE_MS = 24 * 60 * 60 * 1000;

interface SecretScanBinding {
  revision?: string;
  head?: string;
  branch?: string;
  hunks?: string;
}

interface StoredSecretScan {
  version: 1;
  scanId: string;
  projectId: string;
  threadId: string;
  scope: 'commit' | 'push';
  binding: SecretScanBinding;
  result: SecretScanResultV1;
  createdAt: string;
  expiresAt: string;
}

interface StoredSecretApproval {
  version: 1;
  approvalId: string;
  scanId: string;
  projectId: string;
  threadId: string;
  scope: 'commit' | 'push';
  binding: SecretScanBinding;
  fingerprints: string[];
  incomplete: boolean;
  approvedAt: string;
  expiresAt: string;
  usedAt?: string;
}

type Store = {
  dataDir: string;
  get<T>(kind: string, key: string): T | null | undefined;
  put(kind: string, key: string, threadId: string | null, value: unknown): void;
  remove(kind: string, key: string): void;
  all<T>(kind: string): T[];
  privateDiagnosticTransaction(apply: () => void): void;
};

const now = () => new Date().toISOString();

export class SecretScanHost {
  private fingerprintKey: Buffer | undefined;
  constructor(private readonly store: Store) {}

  /** Enforcement is active only when both the host capability flag and the
   * user preference are on; either being off restores the exact baseline. */
  active(): boolean {
    if (!capabilityEnabled('workspace.secretScanV1')) return false;
    const settings = this.store.get<{ preferences?: never }>('settings', 'global');
    return getPreferences((settings ?? {}) as { preferences?: never }).secretScan !== false;
  }

  key(): Buffer {
    if (this.fingerprintKey) return this.fingerprintKey;
    const dir = join(this.store.dataDir, 'secret-scan'), path = join(dir, 'fingerprint.key');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (existsSync(path)) {
      const fd = openSync(path, 'r'), buffer = Buffer.alloc(32);
      readSync(fd, buffer, 0, 32, 0);
      closeSync(fd);
      this.fingerprintKey = buffer;
      return buffer;
    }
    const generated = randomBytes(32);
    const fd = openSync(path, 'wx', 0o600);
    writeSync(fd, generated);
    closeSync(fd);
    this.fingerprintKey = generated;
    return generated;
  }

  prune(): void {
    const cutoff = Date.now() - PRUNE_AGE_MS;
    const scans = this.store.all<StoredSecretScan>(SCAN_KIND).filter((scan) => Date.parse(scan.createdAt) < cutoff);
    const approvals = this.store.all<StoredSecretApproval>(APPROVAL_KIND).filter((approval) => Date.parse(approval.approvedAt) < cutoff);
    if (!scans.length && !approvals.length) return;
    this.store.privateDiagnosticTransaction(() => {
      for (const scan of scans) this.store.remove(SCAN_KIND, scan.scanId);
      for (const approval of approvals) this.store.remove(APPROVAL_KIND, approval.approvalId);
    });
  }

  /** Enforcement decision (§3 flow). Throws SECRET_DETECTED storing the scan,
   * or validates the supplied approval and marks it used. Returns void when
   * the write may proceed. Scanner exceptions propagate as SECRET_SCAN_FAILED
   * wrapped by the caller. */
  enforce(input: {
    projectId: string;
    threadId: string;
    scope: 'commit' | 'push';
    binding: SecretScanBinding;
    result: SecretScanResultV1;
    secretApprovalId?: string;
  }): void {
    this.prune();
    const clean = input.result.findings.length === 0 && input.result.incomplete === false;
    if (clean) return;
    const scanId = randomUUID();
    if (input.secretApprovalId !== undefined) {
      const approval = this.store.get<StoredSecretApproval>(APPROVAL_KIND, input.secretApprovalId);
      const current = input.result.findings.map((finding) => finding.fingerprint).sort();
      const valid = approval != null
        && approval.projectId === input.projectId
        && approval.threadId === input.threadId
        && approval.scope === input.scope
        && JSON.stringify(approval.binding) === JSON.stringify(input.binding)
        && approval.usedAt === undefined
        && Date.parse(approval.expiresAt) > Date.now()
        && approval.incomplete === (input.result.incomplete !== false)
        && current.length === approval.fingerprints.length
        && current.every((fingerprint) => approval.fingerprints.includes(fingerprint));
      if (valid) {
        this.store.privateDiagnosticTransaction(() => this.store.put(APPROVAL_KIND, approval.approvalId, input.threadId, { ...approval, usedAt: now() }));
        return;
      }
    }
    // Store the masked scan record, then refuse. The record never contains
    // raw secret material: results carry previews and fingerprints only.
    const record: StoredSecretScan = {
      version: 1,
      scanId,
      projectId: input.projectId,
      threadId: input.threadId,
      scope: input.scope,
      binding: input.binding,
      result: input.result,
      createdAt: now(),
      expiresAt: new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
    };
    this.store.privateDiagnosticTransaction(() => this.store.put(SCAN_KIND, scanId, input.threadId, record));
    const code = input.secretApprovalId !== undefined ? 'SECRET_APPROVAL_INVALID' : 'SECRET_DETECTED';
    throw new HarnessError(code, code === 'SECRET_DETECTED'
      ? 'This change appears to contain a secret. Review the findings before committing.'
      : 'The secret approval does not match the current scan. Review the findings again.', { scanId, result: input.result });
  }

  /** Preflight record write: stores the masked scan so a later approval can
   * reference it. Returns null scanId for a clean scan (nothing stored). */
  record(input: {
    projectId: string;
    threadId: string;
    scope: 'commit' | 'push';
    binding: SecretScanBinding;
    result: SecretScanResultV1;
  }): string | null {
    this.prune();
    const clean = input.result.findings.length === 0 && input.result.incomplete === false;
    if (clean) return null;
    const scanId = randomUUID();
    const record: StoredSecretScan = {
      version: 1,
      scanId,
      projectId: input.projectId,
      threadId: input.threadId,
      scope: input.scope,
      binding: input.binding,
      result: input.result,
      createdAt: now(),
      expiresAt: new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
    };
    this.store.privateDiagnosticTransaction(() => this.store.put(SCAN_KIND, scanId, input.threadId, record));
    return scanId;
  }

  approve(input: { projectId: string; threadId: string; scanId: string; fingerprints: string[]; acknowledgedHigh: boolean }): { approvalId: string; expiresAt: string } {
    const scan = this.store.get<StoredSecretScan>(SCAN_KIND, input.scanId);
    if (!scan || scan.projectId !== input.projectId || scan.threadId !== input.threadId)
      throw new HarnessError('SECRET_APPROVAL_INVALID', 'The scan is no longer available. Run the check again.');
    if (Date.parse(scan.expiresAt) <= Date.now())
      throw new HarnessError('SECRET_APPROVAL_INVALID', 'The scan expired. Run the check again.');
    const expected = scan.result.findings.map((finding) => finding.fingerprint).sort();
    const given = [...input.fingerprints].sort();
    // v1 decision: approval is all-or-nothing per scan — no subset/superset.
    if (expected.length !== given.length || expected.some((fingerprint, index) => fingerprint !== given[index]))
      throw new HarnessError('INVALID_INPUT', 'The approval must cover exactly the findings of this scan.');
    // A finding-capped scan may have dropped high-confidence findings the
    // approver never saw, so capped scans always require the acknowledgement.
    const capDropped = scan.result.incomplete !== false && scan.result.incomplete.reasons.includes('finding-cap');
    if ((scan.result.findings.some((finding) => finding.confidence === 'high') || capDropped) && input.acknowledgedHigh !== true)
      throw new HarnessError('INVALID_INPUT', 'High-confidence findings require explicit acknowledgement.');
    const approvalId = randomUUID(), expiresAt = scan.expiresAt;
    const record: StoredSecretApproval = {
      version: 1,
      approvalId,
      scanId: input.scanId,
      projectId: input.projectId,
      threadId: input.threadId,
      scope: scan.scope,
      binding: scan.binding,
      fingerprints: given,
      incomplete: scan.result.incomplete !== false,
      approvedAt: now(),
      expiresAt,
    };
    this.store.privateDiagnosticTransaction(() => this.store.put(APPROVAL_KIND, approvalId, input.threadId, record));
    return { approvalId, expiresAt };
  }

  readScan(scanId: string): StoredSecretScan | undefined {
    return this.store.get<StoredSecretScan>(SCAN_KIND, scanId) ?? undefined;
  }
}
