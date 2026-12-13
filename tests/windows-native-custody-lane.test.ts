import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  REQUIRED_CUSTODY_SUITES,
  validateCustodyReport,
  validateCustodyWorkflowContract,
  type VitestJsonReport,
} from '../scripts/windows-native-custody-lane.ts';

const laneYaml = readFileSync('.github/workflows/windows-native-custody-qualification.yml', 'utf8');
const ciYaml = readFileSync('.github/workflows/ci.yml', 'utf8');

const passingReport = (): VitestJsonReport => ({
  numTotalTests: 40,
  numPassedTests: 40,
  numFailedTests: 0,
  numPendingTests: 0,
  numTodoTests: 0,
  testResults: [
    {
      name: `C:\\repo\\${REQUIRED_CUSTODY_SUITES[0].replace(/\//g, '\\')}`,
      status: 'passed',
      assertionResults: Array.from({ length: 8 }, (_, i) => ({ title: `install-${i}`, status: 'passed' })),
    },
    {
      name: `C:\\repo\\${REQUIRED_CUSTODY_SUITES[1].replace(/\//g, '\\')}`,
      status: 'passed',
      assertionResults: Array.from({ length: 6 }, (_, i) => ({ title: `approval-${i}`, status: 'passed' })),
    },
    {
      name: `C:\\repo\\${REQUIRED_CUSTODY_SUITES[2].replace(/\//g, '\\')}`,
      status: 'passed',
      assertionResults: Array.from({ length: 26 }, (_, i) => ({ title: `wiring-${i}`, status: 'passed' })),
    },
  ],
});

it('enforces trusted-ref, read-only and PR-isolation boundaries on the Windows native custody workflow', () => {
  expect(validateCustodyWorkflowContract(laneYaml, ciYaml)).toEqual([]);
});

it.each([
  ['pull_request trigger', (y: string) => y.replace('workflow_dispatch:', 'workflow_dispatch:\n  pull_request:'), ciYaml, /must not trigger on pull_request/],
  ['pull_request_target trigger', (y: string) => y.replace('workflow_dispatch:', 'workflow_dispatch:\n  pull_request_target:'), ciYaml, /must not trigger on pull_request/],
  ['missing persist-credentials: false', (y: string) => y.replace('persist-credentials: false', 'persist-credentials: true'), ciYaml, /persist-credentials: false/],
  ['missing contents: read', (y: string) => y.replace('contents: read', 'contents: write'), ciYaml, /contents: read/],
  ['missing opt-in env flag', (y: string) => y.replace("GEN_M03_SYNTHETIC_HKLM: '1'", ''), ciYaml, /GEN_M03_SYNTHETIC_HKLM=1/],
  ['ordinary PR CI enabling native custody gate', (y: string) => y, `${ciYaml}\n      GEN_M03_NATIVE_CUSTODY: '1'\n`, /ordinary PR CI workflow must not enable/],
] as const)('rejects workflow contract violation: %s', (_label, mutateLane, candidateCi, pattern) => {
  expect(validateCustodyWorkflowContract(mutateLane(laneYaml), candidateCi).join('\n')).toMatch(pattern);
});

it('accepts a complete 3-suite native custody report with nonzero executed cases and zero skips', () => {
  const result = validateCustodyReport(passingReport());
  expect(result.ok).toBe(true);
  expect(result.errors).toEqual([]);
  expect(result.summary.passed).toBe(40);
  expect(result.summary.skipped).toBe(0);
});

it.each([
  ['all tests skipped when opt-in gates are unset', (r: VitestJsonReport) => {
    r.numPassedTests = 0;
    r.numPendingTests = 40;
    for (const suite of r.testResults) {
      suite.assertionResults = suite.assertionResults?.map(a => ({ ...a, status: 'pending' }));
    }
  }, /skipped\/pending/],
  ['partial skip in host-wiring suite', (r: VitestJsonReport) => {
    r.numPassedTests = 37;
    r.numPendingTests = 3;
    r.testResults[2]!.assertionResults![0]!.status = 'pending';
  }, /3 skipped/],
  ['failed assertion', (r: VitestJsonReport) => {
    r.numPassedTests = 39;
    r.numFailedTests = 1;
    r.testResults[0]!.assertionResults![0]!.status = 'failed';
  }, /1 failed/],
  ['missing required suite', (r: VitestJsonReport) => {
    r.testResults = r.testResults.slice(0, 2);
  }, /missing required suite: tests\/windows-appcontainer-host-wiring\.test\.ts/],
] as const)('rejects invalid custody qualification report: %s', (_label, mutate, pattern) => {
  const report = passingReport();
  mutate(report);
  const result = validateCustodyReport(report);
  expect(result.ok).toBe(false);
  expect(result.errors.join('\n')).toMatch(pattern);
});

it('rejects qualification workflow missing pnpm build:widgets step', () => {
  const withoutWidgetBuild = laneYaml.replace(/pnpm build:widgets/g, 'echo skipped');
  const errors = validateCustodyWorkflowContract(withoutWidgetBuild, ciYaml);
  expect(errors.join('\n')).toMatch(/pnpm build:widgets/);
});
