import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertDiffPatchAllowed,
  enabledDomainTools,
  filterPorcelainStatus,
  FLAGGED_DOMAIN_TOOLS,
} from '../packages/capabilities/index.ts';
import { runProcess } from '../packages/capabilities/process.ts';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags.ts';
import { discoverCapabilities } from '../packages/core/discovery.ts';

afterEach(() => {
  __setCapabilityFlagForTests('workspace.dependencyCheckV1', undefined);
});

describe('T07 capability authority, MySQL streaming, and process transfer hardening', () => {
  it('blocks denied files across binary, rename, copy, mode-only, and quoted diff headers', () => {
    const deny = (p: string) => p === '.env' || p.startsWith('secrets/') || p === 'dir/my secret.bin';
    const ctx = { denyFilePath: deny };

    // Positive: allowed paths pass.
    expect(() => assertDiffPatchAllowed(ctx, [
      'diff --git a/src/app.ts b/src/app.ts',
      'old mode 100644',
      'new mode 100755',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1 +1 @@',
      '-const x = ".env";',
      '+const x = "secrets/key.pem";',
    ].join('\n'))).not.toThrow();

    // Negative: mode-only diff (no ---/+++ lines).
    expect(() => assertDiffPatchAllowed(ctx, [
      'diff --git a/.env b/.env',
      'old mode 100644',
      'new mode 100755',
    ].join('\n'))).toThrow(/denied by agent file policy/i);

    // Negative: pure rename diff.
    expect(() => assertDiffPatchAllowed(ctx, [
      'diff --git a/public.txt b/secrets/key.pem',
      'similarity index 100%',
      'rename from public.txt',
      'rename to secrets/key.pem',
    ].join('\n'))).toThrow(/denied by agent file policy/i);

    // Negative: pure copy diff.
    expect(() => assertDiffPatchAllowed(ctx, [
      'diff --git a/secrets/token.txt b/copied.txt',
      'similarity index 100%',
      'copy from secrets/token.txt',
      'copy to copied.txt',
    ].join('\n'))).toThrow(/denied by agent file policy/i);

    // Negative: binary diff.
    expect(() => assertDiffPatchAllowed(ctx, [
      'diff --git a/secrets/cert.p12 b/secrets/cert.p12',
      'Binary files a/secrets/cert.p12 and b/secrets/cert.p12 differ',
    ].join('\n'))).toThrow(/denied by agent file policy/i);

    // Negative: quoted path in diff --git.
    expect(() => assertDiffPatchAllowed(ctx, [
      'diff --git "a/dir/my secret.bin" "b/dir/my secret.bin"',
      'old mode 100644',
      'new mode 100755',
    ].join('\n'))).toThrow(/denied by agent file policy/i);
  });

  it('filters denied paths from porcelain v1 status output including renames and quoted paths', () => {
    const deny = (p: string) => p === '.env' || p.startsWith('secrets/') || p === 'secrets' || p === 'dir/my secret.txt';
    const raw = [
      ' M src/index.ts',
      ' M .env',
      '?? secrets/',
      'R  public.txt -> secrets/moved.txt',
      'R  secrets/old.txt -> public2.txt',
      'R  a.ts -> b.ts',
      '?? "dir/my secret.txt"',
      '?? README.md',
      '',
    ].join('\n');

    expect(filterPorcelainStatus(raw, deny)).toBe([
      ' M src/index.ts',
      'R  a.ts -> b.ts',
      '?? README.md',
      '',
    ].join('\n'));
  });

  it('hides disabled flagged domain tools from enabledDomainTools and discoverCapabilities', async () => {
    expect(FLAGGED_DOMAIN_TOOLS.dependency_check_read).toBe('workspace.dependencyCheckV1');

    // Default off: hidden from both enabledDomainTools and discovery.
    expect(enabledDomainTools().some(t => t.name === 'dependency_check_read')).toBe(false);
    const offDiscovery = await discoverCapabilities({ query: 'dependency_check_read' });
    expect(offDiscovery.domainTools.some(t => t.name === 'dependency_check_read')).toBe(false);

    // Enabled: visible in both.
    __setCapabilityFlagForTests('workspace.dependencyCheckV1', true);
    expect(enabledDomainTools().some(t => t.name === 'dependency_check_read')).toBe(true);
    const onDiscovery = await discoverCapabilities({ query: 'dependency_check_read' });
    expect(onDiscovery.domainTools.some(t => t.name === 'dependency_check_read')).toBe(true);
  });

  it('uses connection.query for empty parameter arrays in MySQL streamQuery', () => {
    const source = readFileSync(resolve('packages/capabilities/database-mysql.ts'), 'utf8');
    const streamSection = source.slice(source.indexOf('private streamQuery('), source.indexOf('async schema('));
    expect(streamSection).toContain('values.length ? session.connection.execute.bind(session.connection) : session.connection.query.bind(session.connection)');
  });

  it('prevents foreground timeout transfer when the signal aborts during decision', async () => {
    const controller = new AbortController();
    const result = await runProcess(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 10000)'],
      process.cwd(),
      controller.signal,
      () => {},
      50,
      {},
      65536,
      undefined,
      async offer => {
        controller.abort();
        expect(offer.settled()).toBe(true);
        return { action: 'continue', workId: 'should-not-transfer' };
      },
    );
    expect(result.transferred).toBeUndefined();
    expect(result.cancelled).toBe(true);
    expect(result.status).toBe('cancelled');
  });
});
