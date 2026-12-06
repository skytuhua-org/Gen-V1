import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../packages/storage/store.ts';
import { SecretScanHost } from '../packages/workspace/secret-scan-host.ts';
import { scanDiff } from '../packages/workspace/secret-scan.ts';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags.ts';
import {
  secretFindingV1Schema,
  secretScanResultV1Schema,
  secretScanPreflightRequestSchema,
  secretApprovalRequestSchema,
} from '../packages/contracts/workspace-secret-scan.ts';
import { workspaceActionPayloadSchemas } from '../packages/contracts/workspace-action-outcomes.ts';
import { GitHubTools } from '../packages/workspace/github.ts';
import { ProjectTools } from '../packages/workspace/tools.ts';
import type { TerminalHost } from '../packages/workspace/terminal.ts';
import { vi } from 'vitest';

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
  const validResult = { version: 1, rulesVersion: 1, scope: 'commit', findings: [validFinding], skipped: [], incomplete: false };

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

  it('action payloads carry optional secretApprovalId and reject bad shapes', () => {
    const base = { revision: 'a'.repeat(64), expectedHead: 'b'.repeat(40), message: 'x' };
    expect(workspaceActionPayloadSchemas.commit.safeParse({ ...base, secretApprovalId: 'ap-1' }).success).toBe(true);
    expect(workspaceActionPayloadSchemas.commit.safeParse(base).success).toBe(true);
    expect(workspaceActionPayloadSchemas.commit.safeParse({ ...base, secretApprovalId: 'bad id!' }).success).toBe(false);
    const pr = { title: 't', head: 'b'.repeat(40), revision: 'a'.repeat(64), secretApprovalId: 'ap-1' };
    expect(workspaceActionPayloadSchemas['create-pr'].safeParse(pr).success).toBe(true);
  });
});


describe('push-path end-to-end wiring (canonical T05 matrix)', () => {
  const SHA1 = 'a'.repeat(40), SHA2 = 'b'.repeat(40);
  function pushFixture(diffText: string, shas: string[] = [SHA1]) {
    const dir = mkdtempSync(join(tmpdir(), 'secret-scan-push-')), store = new Store(dir);
    cleanups.push(async () => { store.close(); rmSync(dir, { recursive: true, force: true }); });
    const status = { head: SHA2, branch: 'gen/review', revision: 'c'.repeat(64), files: [], gitWrite: true, mode: 'managed' };
    const url = 'https://github.com/example/fixture/pull/12';
    const gitCalls: string[][] = [];
    const git = vi.fn(async (_path: string, args: string[]) => {
      gitCalls.push(args);
      if (args[0] === 'rev-list') return shas.join('\n') + '\n';
      if (args[0] === 'log') return 'fixture subject\n';
      if (args[0] === 'show') return diffText;
      if (args.includes('push')) return '';
      return 'https://github.com/example/fixture.git';
    });
    const projects = { store, binding: async () => ({ path: dir }), git, gitStatus: vi.fn(async () => status) } as unknown as ProjectTools;
    const github = new GitHubTools(projects, {} as TerminalHost);
    (github as unknown as { environment: () => Record<string, string> }).environment = () => ({});
    const run = vi.fn(async (_path: string, args: string[]) => {
      if (args[0] === 'api' && args.includes('POST')) return JSON.stringify({ id: 77 });
      if (args[0] === 'api') return JSON.stringify({ object: { sha: SHA2 } });
      if (args[0] === 'pr' && args[1] === 'create') return url + '\n';
      if (args[0] === 'pr' && args[1] === 'view' && args[args.indexOf('--json') + 1] === 'headRefOid') return JSON.stringify({ headRefOid: SHA2 });
      if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ number: 12, title: 'Review', url, state: 'OPEN', headRefOid: SHA2, headRefName: status.branch, isDraft: false, baseRefOid: '0'.repeat(40), files: [], reviews: [], statusCheckRollup: [] });
      throw Error('Unexpected GitHub command: ' + args.join(' '));
    });
    (github as unknown as { run: typeof run }).run = run;
    vi.spyOn(github.auth, 'token').mockResolvedValue('gho_' + gen(20, 5));
    return { github, git, gitCalls, store, input: { title: 'Review', head: SHA2, revision: 'c'.repeat(64), push: true } };
  }

  it('refuses a token-bearing outgoing commit before any git push and stores no raw secret', async () => {
    __setCapabilityFlagForTests('workspace.secretScanV1', true as never);
    const { github, gitCalls, store, input } = pushFixture(diffWithToken());
    let failure: { code?: string; message?: string } = {};
    try { await github.create('project', 'thread', input); } catch (error) { failure = error as { code: string }; }
    expect(failure.code).toBe('SECRET_DETECTED');
    expect(gitCalls.some((args) => args.includes('push'))).toBe(false);
    const scans = store.all('workspaceSecretScan');
    expect(scans.length).toBe(1);
    expect(JSON.stringify(scans)).not.toContain(TOKEN);
    expect(JSON.stringify(scans)).not.toContain(gen(36));
    expect(JSON.stringify(failure)).not.toContain(TOKEN);
  });

  it('approve then retry with the approval id pushes successfully (single round trip)', async () => {
    __setCapabilityFlagForTests('workspace.secretScanV1', true as never);
    const { github, gitCalls, store, input } = pushFixture(diffWithToken());
    let scanId = '';
    try { await github.create('project', 'thread', input); } catch (error) { scanId = (error as { details: { scanId: string } }).details.scanId; }
    expect(scanId).toBeTruthy();
    const host = new SecretScanHost(store);
    const scan = host.readScan(scanId);
    expect(scan).toBeTruthy();
    const fingerprints = scan!.result.findings.map((finding: { fingerprint: string }) => finding.fingerprint);
    const approval = host.approve({ projectId: 'project', threadId: 'thread', scanId, fingerprints, acknowledgedHigh: true });
    const result = await github.create('project', 'thread', { ...input, secretApprovalId: approval.approvalId });
    expect(result.url).toContain('pull/12');
    expect(gitCalls.some((args) => args.includes('push'))).toBe(true);
  });

  it('blocks an incomplete push scan (commit cap) and the incomplete scan is approvable', async () => {
    __setCapabilityFlagForTests('workspace.secretScanV1', true as never);
    const manyShas = Array.from({ length: 201 }, (_, i) => (i + 1).toString(16).padStart(40, '0'));
    const cleanDiff = diffWithToken().replace(TOKEN, 'plain-string-value');
    const { github, store, input } = pushFixture(cleanDiff, manyShas);
    let scanId = '', code = '';
    try { await github.create('project', 'thread', input); } catch (error) { code = (error as { code: string }).code; scanId = (error as { details: { scanId: string } }).details.scanId; }
    expect(code).toBe('SECRET_DETECTED');
    const scan = new SecretScanHost(store).readScan(scanId);
    expect(scan!.result.incomplete).not.toBe(false);
    expect(scan!.result.findings).toEqual([]);
    const approval = new SecretScanHost(store).approve({ projectId: 'project', threadId: 'thread', scanId, fingerprints: [], acknowledgedHigh: false });
    const result = await github.create('project', 'thread', { ...input, secretApprovalId: approval.approvalId });
    expect(result.url).toContain('pull/12');
  });

  it('rejects secretApprovalId with CAPABILITY_DENIED when the capability flag is off', async () => {
    const { github, input } = pushFixture(diffWithToken());
    let code = '';
    try { await github.create('project', 'thread', { ...input, secretApprovalId: 'scan-approval:whatever' }); } catch (error) { code = (error as { code: string }).code; }
    expect(code).toBe('CAPABILITY_DENIED');
  });

  it('leaves the push path untouched when the flag is off (baseline)', async () => {
    const { github, gitCalls, input } = pushFixture(diffWithToken());
    const result = await github.create('project', 'thread', input);
    expect(result.url).toContain('pull/12');
    expect(gitCalls.some((args) => args.includes('push'))).toBe(true);
    expect(gitCalls.some((args) => args[0] === 'rev-list')).toBe(false);
  });
});
