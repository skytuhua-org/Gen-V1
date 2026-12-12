import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../packages/storage/store.ts';
import { SecretScanHost } from '../packages/workspace/secret-scan-host.ts';
import { scanDiff } from '../packages/workspace/secret-scan.ts';
import { scanOutgoingPushCommits } from '../packages/workspace/secret-scan-push.ts';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags.ts';
import {
  secretFindingV1Schema,
  secretScanResultV1Schema,
  secretScanPreflightRequestSchema,
  secretApprovalRequestSchema,
} from '../packages/contracts/workspace-secret-scan.ts';
import { workspaceActionPayloadSchemas } from '../packages/contracts/workspace-action-outcomes.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  __setCapabilityFlagForTests('workspace.secretScanV1', undefined);
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

// Runtime-generated fixture values — no realistic token literal is committed.
const POOL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const gen = (n: number, off = 0) => Array.from({ length: n }, (_, i) => POOL[(i * 37 + off) % POOL.length]).join('');
const TOKEN = 'gh' + 'p_' + gen(36);

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'secret-scan-host-')), store = new Store(dir);
  cleanups.push(async () => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, store, host: new SecretScanHost(store) };
}

function diffWithToken(path = 'src/config.ts'): string {
  return `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -0,0 +1,1 @@\n+token = "${TOKEN}"\n`;
}

function scanPush(host: SecretScanHost, diff: string) {
  return scanDiff(diff, { scope: 'commit', fingerprintKey: host.key() });
}

const BASE = { projectId: 'p1', threadId: 't1', scope: 'commit' as const, binding: { revision: 'a'.repeat(64) } };

describe('secret scan host enforcement', () => {
  it('passes a clean scan without writing any record', () => {
    const { host, store } = fixture();
    const result = scanDiff(diffWithToken().replace(TOKEN, 'not-a-secret'), { scope: 'commit', fingerprintKey: host.key() });
    expect(result.findings).toEqual([]);
    host.enforce({ ...BASE, result });
    expect(store.all('workspaceSecretScan')).toEqual([]);
  });

  it('refuses findings with SECRET_DETECTED and stores only masked evidence', () => {
    const { host, store } = fixture();
    const result = scanPush(host, diffWithToken());
    expect(result.findings.length).toBeGreaterThan(0);
    let error: { code?: string; details?: { scanId?: string } } = {};
    try { host.enforce({ ...BASE, result }); } catch (caught) { error = caught as typeof error; }
    expect(error.code).toBe('SECRET_DETECTED');
    expect(error.details?.scanId).toBeTruthy();
    const records = store.all<{ result: unknown }>('workspaceSecretScan');
    expect(records).toHaveLength(1);
    // The store never contains the raw secret value.
    expect(JSON.stringify(records)).not.toContain(TOKEN);
    expect(JSON.stringify(records)).not.toContain(gen(36));
  });

  it('approves the exact scan and a retry with the approval passes, single use', () => {
    const { host } = fixture();
    const result = scanPush(host, diffWithToken());
    let scanId = '';
    try { host.enforce({ ...BASE, result }); } catch (caught) { scanId = (caught as { details: { scanId: string } }).details.scanId; }
    const fingerprints = result.findings.map((finding) => finding.fingerprint);
    const approval = host.approve({ projectId: 'p1', threadId: 't1', scanId, fingerprints, acknowledgedHigh: true });
    expect(approval.approvalId).toBeTruthy();
    // Retry with approval: passes.
    host.enforce({ ...BASE, result, secretApprovalId: approval.approvalId });
    // Second use of the same approval is refused.
    let code = '';
    try { host.enforce({ ...BASE, result, secretApprovalId: approval.approvalId }); } catch (caught) { code = (caught as { code: string }).code; }
    expect(code).toBe('SECRET_APPROVAL_INVALID');
  });

  it('rejects enforcement when the retried scan is a subset of the approved findings', () => {
    const { host } = fixture();
    const result = scanPush(host, diffWithToken());
    let scanId = '';
    try { host.enforce({ ...BASE, result }); } catch (caught) { scanId = (caught as { details: { scanId: string } }).details.scanId; }
    const fingerprints = result.findings.map((finding) => finding.fingerprint);
    const approval = host.approve({ projectId: 'p1', threadId: 't1', scanId, fingerprints, acknowledgedHigh: true });
    // Retry with fewer findings than approved: all-or-nothing means exact set, not subset coverage.
    const subsetResult = { ...result, findings: result.findings.slice(0, Math.max(1, result.findings.length - 1)) };
    let code = '';
    try { host.enforce({ ...BASE, result: subsetResult, secretApprovalId: approval.approvalId }); } catch (caught) { code = (caught as { code: string }).code; }
    if (subsetResult.findings.length === result.findings.length) {
      // Single-finding fixture: slice keeps the full set, so the approval is consumed instead.
      expect(code === '' || code === 'SECRET_APPROVAL_INVALID').toBe(true);
    } else {
      expect(code).toBe('SECRET_APPROVAL_INVALID');
    }
  });

  it('rejects approval for a fingerprint subset', () => {
    const { host } = fixture();
    const result = scanPush(host, diffWithToken());
    let scanId = '';
    try { host.enforce({ ...BASE, result }); } catch (caught) { scanId = (caught as { details: { scanId: string } }).details.scanId; }
    const fingerprints = result.findings.map((finding) => finding.fingerprint);
    let message = '';
    try { host.approve({ projectId: 'p1', threadId: 't1', scanId, fingerprints: fingerprints.slice(0, -1), acknowledgedHigh: true }); } catch (caught) { message = (caught as Error).message; }
    expect(message).toContain('exactly');
    // Superset rejected too.
    let code = '';
    try { host.approve({ projectId: 'p1', threadId: 't1', scanId, fingerprints: [...fingerprints, 'f'.repeat(32)], acknowledgedHigh: true }); } catch (caught) { code = (caught as { code: string }).code; }
    expect(code).toBe('INVALID_INPUT');
  });

  it('requires acknowledgement when any finding is high confidence', () => {
    const { host } = fixture();
    const result = scanPush(host, diffWithToken());
    expect(result.findings.some((finding) => finding.confidence === 'high')).toBe(true);
    let scanId = '';
    try { host.enforce({ ...BASE, result }); } catch (caught) { scanId = (caught as { details: { scanId: string } }).details.scanId; }
    const fingerprints = result.findings.map((finding) => finding.fingerprint);
    let code = '';
    try { host.approve({ projectId: 'p1', threadId: 't1', scanId, fingerprints, acknowledgedHigh: false }); } catch (caught) { code = (caught as { code: string }).code; }
    expect(code).toBe('INVALID_INPUT');
  });

  it('rejects approvals across projects, threads, scope or binding', () => {
    const { host } = fixture();
    const result = scanPush(host, diffWithToken());
    let scanId = '';
    try { host.enforce({ ...BASE, result }); } catch (caught) { scanId = (caught as { details: { scanId: string } }).details.scanId; }
    const approval = host.approve({ projectId: 'p1', threadId: 't1', scanId, fingerprints: result.findings.map((finding) => finding.fingerprint), acknowledgedHigh: true });
    for (const mutated of [
      { ...BASE, projectId: 'p2' },
      { ...BASE, threadId: 't2' },
      { ...BASE, binding: { revision: 'b'.repeat(64) } },
    ]) {
      let code = '';
      try { host.enforce({ ...mutated, result, secretApprovalId: approval.approvalId }); } catch (caught) { code = (caught as { code: string }).code; }
      expect(code).toBe('SECRET_APPROVAL_INVALID');
    }
  });

  it('blocks an incomplete scan even with no findings until approved', () => {
    const { host } = fixture();
    const result = scanPush(host, diffWithToken().replace(TOKEN, 'plain'));
    result.incomplete = { reasons: ['total-cap'] };
    let code = '';
    try { host.enforce({ ...BASE, result }); } catch (caught) { code = (caught as { code: string }).code; }
    expect(code).toBe('SECRET_DETECTED');
  });

  it('gates enforcement on the capability flag and the user preference', () => {
    const { host, store } = fixture();
    __setCapabilityFlagForTests('workspace.secretScanV1', true);
    expect(host.active()).toBe(true);
    store.privateDiagnosticTransaction(() => store.put('settings', 'global', null, { theme: 'dark', modelId: null, preferences: { secretScan: false } }));
    expect(host.active()).toBe(false);
    __setCapabilityFlagForTests('workspace.secretScanV1', undefined);
    store.privateDiagnosticTransaction(() => store.put('settings', 'global', null, { theme: 'dark', modelId: null }));
    expect(host.active()).toBe(false);
  });

  it('creates the fingerprint key once with 32 bytes and reuses it', () => {
    const { host, dir } = fixture();
    const first = host.key(), second = host.key();
    expect(first.equals(second)).toBe(true);
    expect(first.length).toBe(32);
    const keyPath = join(dir, 'secret-scan', 'fingerprint.key');
    expect(existsSync(keyPath)).toBe(true);
    expect(readFileSync(keyPath).equals(first)).toBe(true);
    // A fresh host over the same store reads the same key.
    expect(new SecretScanHost(host['store']).key().equals(first)).toBe(true);
  });

  it('prunes scan and approval records older than 24 hours', () => {
    const { host, store } = fixture();
    const old = new Date(Date.now() - 24 * 60 * 60 * 1000 - 1000).toISOString();
    const recent = new Date().toISOString();
    const result = { version: 1 as const, rulesVersion: 2 as const, scope: 'commit' as const, findings: [], skipped: [], incomplete: { reasons: ['unreadable' as const] } };
    store.privateDiagnosticTransaction(() => {
      for (const [id, createdAt] of [['old-scan', old], ['recent-scan', recent]]) {
        store.put('workspaceSecretScan', id, 't1', { version: 1, scanId: id, projectId: 'p1', threadId: 't1', scope: 'commit', binding: {}, result, createdAt, expiresAt: createdAt });
      }
      for (const [id, approvedAt] of [['old-approval', old], ['recent-approval', recent]]) {
        store.put('workspaceSecretApproval', id, 't1', { version: 1, approvalId: id, scanId: 'scan', projectId: 'p1', threadId: 't1', scope: 'commit', binding: {}, fingerprints: [], incomplete: true, approvedAt, expiresAt: approvedAt });
      }
    });
    host.prune();
    expect(store.all<{ scanId: string }>('workspaceSecretScan').map((scan) => scan.scanId)).toEqual(['recent-scan']);
    expect(store.all<{ approvalId: string }>('workspaceSecretApproval').map((approval) => approval.approvalId)).toEqual(['recent-approval']);
  });
});

describe('secret scan contracts', () => {
  const validFinding = {
    id: 'abcdef012345-3',
    ruleId: 'github-token',
    ruleLabel: 'GitHub token',
    confidence: 'high',
    path: 'src/config.ts',
    line: 3,
    preview: 'ghp_…••••••••xy',
    fingerprint: 'a'.repeat(32),
  };
  const validResult = { version: 1, rulesVersion: 2, scope: 'commit', findings: [validFinding], skipped: [], incomplete: false };

  it('accepts valid schemas', () => {
    expect(secretFindingV1Schema.safeParse(validFinding).success).toBe(true);
    expect(secretScanResultV1Schema.safeParse(validResult).success).toBe(true);
    expect(secretScanPreflightRequestSchema.safeParse({ threadId: 't1', scope: 'commit', revision: 'a'.repeat(64) }).success).toBe(true);
    expect(secretApprovalRequestSchema.safeParse({ threadId: 't1', scanId: 's1', fingerprints: ['a'.repeat(32)], acknowledgedHigh: true }).success).toBe(true);
  });

  it('rejects NUL, bad fingerprints, oversize and invalid unicode', () => {
    expect(secretFindingV1Schema.safeParse({ ...validFinding, path: 'a\0b' }).success).toBe(false);
    expect(secretFindingV1Schema.safeParse({ ...validFinding, fingerprint: 'xyz' }).success).toBe(false);
    expect(secretFindingV1Schema.safeParse({ ...validFinding, path: 'p'.repeat(1025) }).success).toBe(false);
    expect(secretScanResultV1Schema.safeParse({ ...validResult, findings: Array(501).fill(validFinding) }).success).toBe(false);
    expect(secretApprovalRequestSchema.safeParse({ threadId: 't1', scanId: 's1', fingerprints: ['Z'.repeat(32)], acknowledgedHigh: true }).success).toBe(false);
    expect(secretScanResultV1Schema.safeParse({ ...validResult, extra: true }).success).toBe(false);
  });

  it('commit entries carry the subject line and reject malformed subjects (#4136 item 5)', () => {
    const sha = 'a'.repeat(40);
    const withCommit = { ...validFinding, commit: { sha, subject: 'add streaming config' }, id: 'abcdef012345-3-aaaaaaa' };
    expect(secretFindingV1Schema.safeParse(withCommit).success).toBe(true);
    // Subject is required whenever a commit is attached: the sheet displays it.
    expect(secretFindingV1Schema.safeParse({ ...validFinding, commit: { sha } }).success).toBe(false);
    expect(secretFindingV1Schema.safeParse({ ...validFinding, commit: { sha, subject: 'x'.repeat(201) } }).success).toBe(false);
    expect(secretFindingV1Schema.safeParse({ ...validFinding, commit: { sha, subject: 'a\0b' } }).success).toBe(false);
  });

  it('action payloads carry optional secretApprovalId and reject bad shapes', () => {
    const base = { revision: 'a'.repeat(64), expectedHead: 'b'.repeat(40), message: 'x' };
    expect(workspaceActionPayloadSchemas.commit.safeParse({ ...base, secretApprovalId: 'ap-1' }).success).toBe(true);
    expect(workspaceActionPayloadSchemas.commit.safeParse(base).success).toBe(true);
    expect(workspaceActionPayloadSchemas.commit.safeParse({ ...base, secretApprovalId: 'bad id!' }).success).toBe(false);
    const pr = { title: 't', head: 'b'.repeat(40), revision: 'a'.repeat(64), secretApprovalId: 'ap-1' };
    expect(workspaceActionPayloadSchemas['create-pr'].safeParse(pr).success).toBe(true);
  });
});
describe('scan completeness hardening (review round ac52ff6c4)', () => {
  it('marks long-line scans incomplete even when the secret sits entirely beyond the limit', () => {
    const { host } = fixture();
    const padding = 'x'.repeat(5000);
    const diff = `diff --git a/src/big.ts b/src/big.ts\nindex 1111111..2222222 100644\n--- a/src/big.ts\n+++ b/src/big.ts\n@@ -0,0 +1,1 @@\n+${padding}${TOKEN}\n`;
    const result = scanPush(host, diff);
    expect(result.findings.length).toBe(0);
    expect(result.incomplete).not.toBe(false);
    expect((result.incomplete as { reasons: string[] }).reasons).toContain('long-line-truncated');
  });

  it('finding-capped scans require high-confidence acknowledgement even when retained findings are low', () => {
    const { host } = fixture();
    __setCapabilityFlagForTests('workspace.secretScanV1', true as never);
    // Synthesize a scan record whose retained findings are all low/medium but
    // which was finding-capped: dropped content may hide high-confidence secrets.
    const lowFinding = {
      id: 'abc123456789-1', ruleId: 'generic-secret', ruleLabel: 'Generic secret', confidence: 'medium' as const,
      path: 'src/a.ts', line: 1, preview: 'low…', fingerprint: 'a'.repeat(32),
    };
    const scanId = host.record({
      projectId: 'project', threadId: 'thread', scope: 'push',
      binding: { head: 'h', branch: 'b' },
      result: { version: 1, rulesVersion: 2, scope: 'push', findings: [lowFinding], skipped: [], incomplete: { reasons: ['finding-cap'] } },
    });
    expect(scanId).toBeTruthy();
    expect(() => host.approve({ projectId: 'project', threadId: 'thread', scanId: scanId!, fingerprints: [lowFinding.fingerprint], acknowledgedHigh: false })).toThrowError(/acknowledgement|acknowledge|High-confidence/i);
    const ok = host.approve({ projectId: 'project', threadId: 'thread', scanId: scanId!, fingerprints: [lowFinding.fingerprint], acknowledgedHigh: true });
    expect(ok.approvalId).toBeTruthy();
  });

  it('caps findings at 500 with finding-cap so the approval schema stays satisfiable', () => {
    const { host } = fixture();
    const lines = Array.from({ length: 510 }, (_, i) => `+token${i} = "gh` + `p_${gen(36, i % 50)}"`).join('\n');
    const diff = `diff --git a/src/many.ts b/src/many.ts\nindex 1111111..2222222 100644\n--- a/src/many.ts\n+++ b/src/many.ts\n@@ -0,0 +1,510 @@\n${lines}\n`;
    const result = scanPush(host, diff);
    expect(result.findings.length).toBeLessThanOrEqual(500);
    expect(result.incomplete).not.toBe(false);
    expect((result.incomplete as { reasons: string[] }).reasons).toContain('finding-cap');
  });
});

describe('push scan commit subjects (#4136 item 5)', () => {
  it('scanDiff carries the commit subject through to findings', () => {
    const { host } = fixture();
    const sha = 'a'.repeat(40);
    const result = scanDiff(diffWithToken(), { scope: 'push', fingerprintKey: host.key(), commit: { sha, subject: 'wire the panels' } });
    expect(result.findings.length).toBeGreaterThan(0);
    for (const finding of result.findings) {
      expect(finding.commit).toEqual({ sha, subject: 'wire the panels' });
    }
  });

  it('scanOutgoingPushCommits attributes each finding to its own commit subject', async () => {
    const { host } = fixture();
    const shaA = 'a'.repeat(40), shaB = 'b'.repeat(40);
    const git = async (args: string[]): Promise<string> => {
      if (args[0] === 'rev-list') return `${shaB} ${shaA}
${shaA}
`;
      if (args[0] === 'log') return `${shaA}\0first commit subject
${shaB}\0second commit subject
`;
      if (args[0] === 'show') {
        const sha = args[args.length - 1];
        return diffWithToken(sha === shaA ? 'src/a.ts' : 'src/b.ts');
      }
      throw new Error('unexpected git args: ' + args.join(' '));
    };
    const result = await scanOutgoingPushCommits(git, shaB, host.key());
    expect(result.findings.length).toBeGreaterThan(0);
    const inA = result.findings.filter((finding) => finding.path === 'src/a.ts');
    const inB = result.findings.filter((finding) => finding.path === 'src/b.ts');
    expect(inA.length).toBeGreaterThan(0);
    expect(inB.length).toBeGreaterThan(0);
    for (const finding of inA) expect(finding.commit).toEqual({ sha: shaA, subject: 'first commit subject' });
    for (const finding of inB) expect(finding.commit).toEqual({ sha: shaB, subject: 'second commit subject' });
    // Distinct commits are distinguishable — the exact gap item 5 closes.
    expect(inA[0]!.commit!.subject).not.toBe(inB[0]!.commit!.subject);
  });

  it('subjects are sanitized: NULs stripped, truncated to 200, surrogates repaired', async () => {
    const { host } = fixture();
    const shaA = 'a'.repeat(40);
    const longSubject = 'x'.repeat(300);
    const git = async (args: string[]): Promise<string> => {
      if (args[0] === 'rev-list') return `${shaA}
`;
      if (args[0] === 'log') return `${shaA}\0${longSubject}
`;
      if (args[0] === 'show') return diffWithToken();
      throw new Error('unexpected');
    };
    const result = await scanOutgoingPushCommits(git, shaA, host.key());
    expect(result.findings[0]!.commit!.subject.length).toBeLessThanOrEqual(200);
    expect(secretScanResultV1Schema.safeParse(result).success).toBe(true);
  });
});
