import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  evaluateBoundaries,
  scanWorkspaceBoundaries,
  validateExemptions,
} from '../scripts/check-package-boundaries.mjs';

const tempDirs: string[] = [];

function makeFixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'gen-boundaries-'));
  tempDirs.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(root, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return root;
}

const SAMPLE_POLICY = {
  version: 1,
  leafPackages: ['packages/contracts'],
  forbidPackagesImportingApps: true,
  layers: {
    '0': ['packages/contracts'],
    '1': ['packages/platform'],
    '2': ['packages/storage'],
    '3': ['packages/core'],
    '4': ['apps/server'],
  },
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('package boundary scanner and policy harness (#3784 T02)', () => {
  it('passes on a clean acyclic multi-layer fixture and produces deterministic --json output', () => {
    const root = makeFixture({
      'packages/contracts/index.ts': 'export type Id = string;\n',
      'packages/platform/index.ts': "import type { Id } from '../contracts';\nexport const mk = (x: Id) => x;\n",
      'packages/storage/index.ts': "import { mk } from '../platform/index.ts';\nexport const save = () => mk('a');\n",
      'packages/core/index.ts': "import { save } from '../storage';\nexport const run = () => save();\n",
      'apps/server/main.ts': "import { run } from '../../packages/core/index.ts';\nrun();\n",
      'scripts/package-boundary-policy.json': JSON.stringify(SAMPLE_POLICY, null, 2),
      'scripts/package-boundary-exemptions.json': '[]',
    });

    const graph = scanWorkspaceBoundaries(root);
    const report = evaluateBoundaries({ graph, policy: SAMPLE_POLICY, exemptions: [] });
    expect(report.ok).toBe(true);
    expect(report.violations).toEqual([]);
    expect(report.cycles).toEqual([]);
    expect(report.summary.nodeCount).toBe(5);
    expect(report.summary.edgeCount).toBe(4);

    const scriptPath = resolve(process.cwd(), 'scripts/check-package-boundaries.mjs');
    const out1 = execFileSync(process.execPath, [scriptPath, '--repo', root, '--json'], {
      encoding: 'utf8',
    });
    const out2 = execFileSync(process.execPath, [scriptPath, '--repo', root, '--json'], {
      encoding: 'utf8',
    });
    expect(out1).toBe(out2);
    const parsed = JSON.parse(out1);
    expect(parsed.ok).toBe(true);
    expect(parsed.cycles).toEqual([]);
  });

  it('runs cleanly against the live repository baseline and reports raw cycles for T05 worklist', () => {
    const repoRoot = process.cwd();
    const policy = JSON.parse(
      readFileSync(resolve(repoRoot, 'scripts/package-boundary-policy.json'), 'utf8'),
    );
    const exemptions = JSON.parse(
      readFileSync(resolve(repoRoot, 'scripts/package-boundary-exemptions.json'), 'utf8'),
    );
    const graph = scanWorkspaceBoundaries(repoRoot);
    const report = evaluateBoundaries({ graph, policy, exemptions });

    expect(report.ok).toBe(true);
    expect(report.violations).toEqual([]);
    expect(report.cycles).toEqual([]);
    expect(report.summary.nodeCount).toBeGreaterThanOrEqual(24);
    expect(report.summary.activeExemptionCount).toBeGreaterThan(0);
    expect(report.rawCycles.length).toBeGreaterThanOrEqual(1);
  });

  it('rejects a two-node cycle and a three-node cycle', () => {
    const twoNodeRoot = makeFixture({
      'packages/alpha/index.ts': "import { b } from '../beta/index.ts';\nexport const a = () => b;\n",
      'packages/beta/index.ts': "import { a } from '../alpha/index.ts';\nexport const b = () => a;\n",
    });
    const twoReport = evaluateBoundaries({
      graph: scanWorkspaceBoundaries(twoNodeRoot),
      policy: { version: 1, leafPackages: [], forbidPackagesImportingApps: true, layers: {} },
    });
    expect(twoReport.ok).toBe(false);
    expect(twoReport.cycles).toEqual([['packages/alpha', 'packages/beta']]);
    expect(twoReport.violations.some((v: { kind: string }) => v.kind === 'cycle')).toBe(true);

    const threeNodeRoot = makeFixture({
      'packages/a/index.ts': "export * from '../b/index.ts';\n",
      'packages/b/index.ts': "import type { C } from '../c';\nexport type B = C;\n",
      'packages/c/index.ts': "export const load = () => import('../a/index.ts');\nexport type C = string;\n",
    });
    const threeReport = evaluateBoundaries({
      graph: scanWorkspaceBoundaries(threeNodeRoot),
      policy: { version: 1, leafPackages: [], forbidPackagesImportingApps: true, layers: {} },
    });
    expect(threeReport.ok).toBe(false);
    expect(threeReport.cycles).toEqual([['packages/a', 'packages/b', 'packages/c']]);
  });

  it('rejects forbidden upward layer edges, leaf violations, and package-to-app imports', () => {
    const root = makeFixture({
      'packages/contracts/index.ts': "import { x } from '../storage/index.ts';\nexport const c = x;\n",
      'packages/storage/index.ts': "export const x = () => import('../core/index.ts');\n",
      'packages/core/index.ts': "import { app } from '../../apps/server/main.ts';\nexport const core = app;\n",
      'apps/server/main.ts': 'export const app = 1;\n',
    });

    const report = evaluateBoundaries({
      graph: scanWorkspaceBoundaries(root),
      policy: SAMPLE_POLICY,
    });
    expect(report.ok).toBe(false);
    const kinds = report.violations.map((v: { kind: string }) => v.kind);
    expect(kinds).toContain('leaf-violation');
    expect(kinds).toContain('forbidden-upward-edge');
    expect(kinds).toContain('package-imports-app');
  });

  it('fails closed on malformed, duplicate, or unsorted exemptions', () => {
    const errors = validateExemptions([
      { from: 'packages/core', to: 'packages/storage', reason: 'short', task: 'bad' },
      { from: 'packages/a', to: 'packages/b', reason: 'valid actionable reason here', task: '#3784 T05' },
      { from: 'packages/a', to: 'packages/b', reason: 'duplicate edge exemption here', task: '#3784 T05' },
    ]);
    expect(errors.length).toBeGreaterThanOrEqual(4);
    expect(errors.join('\n')).toMatch(/actionable reason/);
    expect(errors.join('\n')).toMatch(/task ID/);
    expect(errors.join('\n')).toMatch(/sorted/);
    expect(errors.join('\n')).toMatch(/Duplicate/);

    const report = evaluateBoundaries({
      graph: { nodes: ['packages/contracts'], edges: [] },
      policy: SAMPLE_POLICY,
      exemptions: [{ from: 'bad', to: 'packages/core', reason: 'too short', task: 'nope' }],
    });
    expect(report.ok).toBe(false);
    expect(report.violations.some((v: { kind: string }) => v.kind === 'malformed-exemption')).toBe(true);
  });
});
