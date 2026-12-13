import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const REQUIRED_CUSTODY_SUITES = [
  'tests/windows-appcontainer-install-custody.native.test.ts',
  'tests/windows-appcontainer-approval-provisioning.native.test.ts',
  'tests/windows-appcontainer-host-wiring.test.ts',
] as const;

export const OPT_IN_CUSTODY_ENV_FLAGS = [
  'GEN_M03_NATIVE_CUSTODY',
  'GEN_M03_SYNTHETIC_HKLM',
  'GEN_M03_SYNTHETIC_ANCHOR_E2E',
] as const;

export interface VitestJsonReport {
  numTotalTests: number;
  numPassedTests: number;
  numFailedTests: number;
  numPendingTests: number;
  numTodoTests?: number;
  testResults: Array<{
    name: string;
    status: string;
    assertionResults?: Array<{ title: string; status: string }>;
  }>;
}

export interface CustodyReportValidation {
  ok: boolean;
  errors: string[];
  summary: {
    total: number;
    passed: number;
    failed: number;
    skipped: number;
    suites: Record<string, { passed: number; failed: number; skipped: number }>;
  };
}

const normalize = (filePath: string) => filePath.replace(/\\/g, '/');

export function validateCustodyReport(report: VitestJsonReport): CustodyReportValidation {
  const errors: string[] = [];
  const suites: Record<string, { passed: number; failed: number; skipped: number }> = {};

  if (!Number.isInteger(report.numTotalTests) || report.numTotalTests <= 0) {
    errors.push('report contains zero total tests');
  }
  if (report.numFailedTests !== 0) {
    errors.push(`report has ${report.numFailedTests} failed test(s)`);
  }
  if (report.numPendingTests !== 0) {
    errors.push(`report has ${report.numPendingTests} skipped/pending test(s); opt-in gates must execute without hidden skips`);
  }
  if ((report.numTodoTests ?? 0) !== 0) {
    errors.push(`report has ${report.numTodoTests} todo test(s)`);
  }
  if (report.numPassedTests !== report.numTotalTests || report.numPassedTests <= 0) {
    errors.push(`expected all tests to pass (${report.numPassedTests}/${report.numTotalTests})`);
  }

  for (const required of REQUIRED_CUSTODY_SUITES) {
    const match = (report.testResults ?? []).find(entry => normalize(entry.name).endsWith(required));
    if (!match) {
      errors.push(`missing required suite: ${required}`);
      continue;
    }
    const assertions = match.assertionResults ?? [];
    const passed = assertions.filter(a => a.status === 'passed').length;
    const failed = assertions.filter(a => a.status === 'failed').length;
    const skipped = assertions.filter(a => a.status === 'pending' || a.status === 'skipped' || a.status === 'todo').length;
    suites[required] = { passed, failed, skipped };
    if (passed <= 0) errors.push(`${required}: executed zero passing tests`);
    if (failed > 0) errors.push(`${required}: ${failed} failed test(s)`);
    if (skipped > 0) errors.push(`${required}: ${skipped} skipped test(s)`);
  }

  return {
    ok: errors.length === 0,
    errors,
    summary: {
      total: report.numTotalTests,
      passed: report.numPassedTests,
      failed: report.numFailedTests,
      skipped: report.numPendingTests,
      suites,
    },
  };
}

export function validateCustodyWorkflowContract(laneYaml: string, ciYaml: string): string[] {
  const errors: string[] = [];
  const nonComment = (text: string) =>
    text
      .split(/\r?\n/)
      .filter(line => !line.trimStart().startsWith('#'))
      .join('\n');

  const lane = nonComment(laneYaml);
  const ci = nonComment(ciYaml);

  if (/^\s*pull_request(?:_target)?\s*:/m.test(lane)) {
    errors.push('qualification lane must not trigger on pull_request or pull_request_target');
  }
  if (!/^\s*workflow_dispatch\s*:/m.test(lane)) {
    errors.push('qualification lane must support workflow_dispatch');
  }
  if (!/^\s*schedule\s*:/m.test(lane)) {
    errors.push('qualification lane must define a scheduled cadence');
  }
  if (!/^\s*contents\s*:\s*read\b/m.test(lane)) {
    errors.push('qualification lane must scope permissions to contents: read');
  }
  if (!/^\s*persist-credentials\s*:\s*false\b/m.test(lane)) {
    errors.push('qualification lane checkout must set persist-credentials: false');
  }
  if (!/^\s*runs-on\s*:\s*windows-2022\b/m.test(lane)) {
    errors.push('qualification lane must run on windows-2022');
  }
  if (!/pnpm\s+build:widgets\b/.test(lane)) {
    errors.push('qualification lane must build the trusted widget receiver (pnpm build:widgets) before host-wiring tests');
  }
  for (const flag of OPT_IN_CUSTODY_ENV_FLAGS) {
    if (!new RegExp(`^\\s*${flag}\\s*:\\s*['"]?1['"]?\\s*$`, 'm').test(lane)) {
      errors.push(`qualification lane must explicitly enable ${flag}=1`);
    }
    if (new RegExp(`^\\s*${flag}\\s*:`, 'm').test(ci)) {
      errors.push(`ordinary PR CI workflow must not enable opt-in gate ${flag}`);
    }
  }
  for (const suite of REQUIRED_CUSTODY_SUITES) {
    if (!lane.includes(suite)) {
      errors.push(`qualification lane must run ${suite}`);
    }
  }
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, filePath] = process.argv.slice(2);
  if (command !== 'validate-report' || !filePath) {
    console.error('Usage: node --experimental-strip-types scripts/windows-native-custody-lane.ts validate-report <vitest-json-path>');
    process.exit(2);
  }
  const report = JSON.parse(readFileSync(filePath, 'utf8')) as VitestJsonReport;
  const result = validateCustodyReport(report);
  console.log(`M03_NATIVE_CUSTODY_RESULTS=${JSON.stringify(result.summary)}`);
  if (!result.ok) {
    for (const error of result.errors) console.error(`ERROR: ${error}`);
    process.exit(1);
  }
}
