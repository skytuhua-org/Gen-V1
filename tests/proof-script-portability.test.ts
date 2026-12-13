import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isWorkerEnvironmentAllowlisted, readPackageVersion } from '../scripts/prove-isolated-container-worker.ts';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

function findPython(): string {
  for (const candidate of ['python3', 'python']) {
    const check = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
    if (check.status === 0) return candidate;
  }
  throw new Error('Neither python3 nor python is available in PATH');
}

describe('proof and evidence script portability (#3785 T06)', () => {
  it('removes hardcoded Administrator paths and drive-root canary from active proof/evidence scripts', () => {
    const files = [
      'scripts/prove-isolated-container-worker.ts',
      'scripts/run_m16_bounded.py',
      'scripts/gen_m16_evidence.py',
    ];
    for (const rel of files) {
      const content = readFileSync(join(repoRoot, rel), 'utf8');
      expect(content, rel).not.toMatch(/C:[\\/]+Users[\\/]+Administrator/i);
      expect(content, rel).not.toMatch(/C:[\\/]+m13-outside-canary\.txt/i);
    }
  });

  it('derives genVersion from package.json instead of a hardcoded version string', () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version: string };
    expect(readPackageVersion(repoRoot)).toBe(pkg.version);
  });

  it('detects synthetic non-Administrator profile leaks and host canary variables', () => {
    const hostEnv = { USERPROFILE: 'C:\\Users\\AliceDev', HOME: '/home/alicedev' };
    expect(isWorkerEnvironmentAllowlisted({ PATH: 'C:\\Windows\\System32' }, hostEnv)).toBe(true);
    expect(isWorkerEnvironmentAllowlisted({ LEAK: 'C:\\Users\\AliceDev\\secret' }, hostEnv)).toBe(false);
    expect(isWorkerEnvironmentAllowlisted({ LEAK: 'c:/users/alicedev/secret' }, hostEnv)).toBe(false);
    expect(isWorkerEnvironmentAllowlisted({ LEAK: '/home/alicedev/.ssh' }, hostEnv)).toBe(false);
    expect(isWorkerEnvironmentAllowlisted({ M13_HOST_CANARY: '1' }, hostEnv)).toBe(false);
  });

  it('resolves temp-tree roots in run_m16_bounded.py and fails clearly on nonexistent cwd', async () => {
    const python = findPython();
    const tempDir = await mkdtemp(join(tmpdir(), 'm16-portable-'));
    try {
      const logPath = join(tempDir, 'out.log');
      const ok = spawnSync(
        python,
        [join(repoRoot, 'scripts/run_m16_bounded.py'), JSON.stringify(['node', '-e', 'console.log(process.cwd())']), logPath, '--cwd', tempDir],
        { encoding: 'utf8' },
      );
      expect(ok.status, ok.stderr).toBe(0);
      const record = JSON.parse(ok.stdout.trim()) as { cwdIdentity: string; executableIdentity: string; exitCode: number };
      expect(record.exitCode).toBe(0);
      expect(record.cwdIdentity.toLowerCase()).toBe(resolve(tempDir).replaceAll('\\', '/').toLowerCase());
      expect(record.executableIdentity.toLowerCase()).toContain('node');
      const logText = await readFile(logPath, 'utf8');
      expect(logText).toContain('exitCode: 0');

      const missing = spawnSync(
        python,
        [join(repoRoot, 'scripts/run_m16_bounded.py'), JSON.stringify(['node', '-v']), logPath, '--cwd', join(tempDir, 'does-not-exist')],
        { encoding: 'utf8' },
      );
      expect(missing.status).toBe(2);
      expect(missing.stderr).toMatch(/does not exist/i);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('fails clearly in gen_m16_evidence.py when explicit --base or --root is missing/invalid', () => {
    const python = findPython();
    const script = join(repoRoot, 'scripts/gen_m16_evidence.py');
    const records = join(repoRoot, 'scripts/m16_records.json');

    const noBase = spawnSync(python, [script, records], {
      encoding: 'utf8',
      env: { ...process.env, M16_BASE_SHA: '' },
    });
    expect(noBase.status).toBe(2);
    expect(noBase.stderr).toMatch(/--base|M16_BASE_SHA/);

    const badRoot = spawnSync(python, [script, records, '--root', join(repoRoot, '__nonexistent_m16_root__'), '--base', '0'.repeat(40)], {
      encoding: 'utf8',
    });
    expect(badRoot.status).toBe(2);
    expect(badRoot.stderr).toMatch(/does not exist/i);
  });
});
