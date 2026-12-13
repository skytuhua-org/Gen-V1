import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

const ROOT = resolve(import.meta.dirname, '..');
const WORKFLOWS_DIR = join(ROOT, '.github', 'workflows');

describe('CI and tooling hygiene (#3785 T09)', () => {
  it('requires every workflow job to declare a positive timeout-minutes and avoid windows-latest', () => {
    const files = readdirSync(WORKFLOWS_DIR).filter(file => file.endsWith('.yml')).sort();
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const parsed = parseYaml(readFileSync(join(WORKFLOWS_DIR, file), 'utf8')) as {
        jobs?: Record<string, { 'timeout-minutes'?: unknown; 'runs-on'?: unknown }>;
      };
      const jobs = parsed.jobs ?? {};
      expect(Object.keys(jobs).length, `${file} must define at least one job`).toBeGreaterThan(0);
      for (const [jobName, job] of Object.entries(jobs)) {
        expect(
          typeof job['timeout-minutes'] === 'number' && job['timeout-minutes'] > 0,
          `${file} job "${jobName}" must declare a positive numeric timeout-minutes`,
        ).toBe(true);
        expect(
          JSON.stringify(job['runs-on'] ?? ''),
          `${file} job "${jobName}" must pin Windows runners instead of windows-latest`,
        ).not.toContain('windows-latest');
      }
    }
  });

  it('passes --passWithNoTests on all hk.pkl pre-push changed-test commands', () => {
    const hk = readFileSync(join(ROOT, 'hk.pkl'), 'utf8');
    const changedLines = hk.split(/\r?\n/).filter(line => line.includes('pnpm test') && line.includes('--changed'));
    expect(changedLines).toHaveLength(3);
    for (const line of changedLines) {
      expect(line).toContain('--passWithNoTests');
    }
  });

  it('keeps .oxlintrc.json free of unused jest and nextjs plugins/rules', () => {
    const cfg = JSON.parse(readFileSync(join(ROOT, '.oxlintrc.json'), 'utf8')) as {
      plugins: string[];
      rules: Record<string, unknown>;
    };
    expect(cfg.plugins).not.toContain('jest');
    expect(cfg.plugins).not.toContain('nextjs');
    expect(cfg.plugins).toEqual(expect.arrayContaining(['vitest', 'react', 'typescript', 'oxc']));
    const unusedRules = Object.keys(cfg.rules).filter(rule => rule.startsWith('jest/') || rule.startsWith('nextjs/'));
    expect(unusedRules).toEqual([]);
  });
});
