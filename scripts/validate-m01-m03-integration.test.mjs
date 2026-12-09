import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const runner = 'scripts/validate-m01-m03-integration.mjs';
const runnerBytes = readFileSync(new URL('./validate-m01-m03-integration.mjs', import.meta.url));
const manifestPath = 'docs/implementation/v3/audits/2026-11-17/heads.json';
const repository = 'skytuhua-org/Gen-V1';

function fixture(t, wrongTree = false, badPinnedHarness = false) {
  const temp = mkdtempSync(join(tmpdir(), 'm01-m03-audit-')), root = join(temp, 'repo');
  t.after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));
  const put = (path, data) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, data); };
  mkdirSync(root);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Audit fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  function commit(message) { git('add', '.'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); }
  put(join(root, '.gitattributes'), '* -text\n');
  put(join(root, 'package.json'), '{"type":"module","packageManager":"pnpm@10.30.3"}');
  put(join(root, 'scripts/browser-suites.ts'), 'export const rootBrowserSpecs = ["a.spec.ts"];');
  put(join(root, 'packages/core/file-access.ts'), 'export const integratedFileAccess = true;\n');
  put(join(root, 'packages/core/windows-path-guard.cs'), '// integrated guard fixture\n');
  put(join(root, 'packages/core/windows-path-guard.ps1'), '# integrated guard fixture\n');
  const baselineWorking = `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join, resolve } from 'node:path';
    import { pinnedHarnessMarker } from '../packages/pinned-harness.ts';
    if (pinnedHarnessMarker !== 'validation-pin') throw new Error('integrated package snapshot imported');
    export const resolvePackageManager = () => ({file:process.execPath,prefix:['fixture-pnpm']});
    export async function runRecordedCommand(file, [pnpm, task, ...rest], { cwd, environment }) {
      const fault = process.env.FIXTURE_FAULT;
      let exitCode = 0;
      const warmup = task === 'exec' && rest[0] === 'tsx';
      if (warmup) writeFileSync(process.env.M01_M03_WARMUP_MARKER, environment?.M01_M03_PATH_GUARD_SOURCE || 'missing-source');
      if (task === 'exec' && rest[0] === 'vitest') {
        const secretReport = fault === 'secret-report';
        const assertions = [secretReport
          ? {status:'failed',fullName:'password=integration-report-title-secret-20261125',failureMessages:['Authorization: Bearer integration-report-bearer-secret-20261125']}
          : {status: 'passed'}];
        const unit = {success:!secretReport, testResults:[{name:resolve(cwd,'tests/a.test.ts'),status:secretReport?'failed':'passed',assertionResults:assertions}]};
        const reportTarget = process.env.M01_M03_RAW_TEST_REPORT || join(process.env.RUNNER_TEMP,'m01-m03-1-1','targeted-tests.json');
        writeFileSync(reportTarget, JSON.stringify(unit));
        if (fault === 'unit-exit') exitCode = 7;
      }
      if (task === 'test:browser') {
        const dir = join(cwd, 'test-results/browser/new/root');
        mkdirSync(dir,{recursive:true});
        const secretBrowser = fault === 'browser-secret';
        writeFileSync(join(dir,'results.json'), JSON.stringify({
          errors:secretBrowser?[{message:'password=integration-browser-secret-20261125'}]:[],
          stats:{expected:1,unexpected:fault==='browser-report'?1:0,flaky:0,skipped:0},suites:[{file:'a.spec.ts'}]}));
      }
      const secretOutput = fault === 'secret-output';
      return {stdout:task==='--version'?'10.30.3':warmup?'M01_M03_PATH_GUARD_WARMUP={"status":"acquired","compiledCache":true,"durationMs":1}':secretOutput?'password=integration-stdout-secret-20261125':'', stderr:secretOutput?'Authorization: Bearer integration-stderr-secret-20261125':'', termination:'NONE', exitCode, argv:[file,pnpm,task]};
    }
    export const statusFromObservation = o => o.exitCode === 0 ? 'PASS' : 'FAIL';
    export const writeCommandEvidence = (o, dir, name, status) => {
      const { stdout, stderr, spawnError, truncated, pid, ...receipt } = o;
      return {...receipt,name,status};
    };
  `;
  put(join(root, 'scripts/research-baseline.ts'), `export const resolvePackageManager = () => { throw new Error('integrated harness snapshot unavailable'); };`);
  put(join(root, 'packages/pinned-harness.ts'), 'export const pinnedHarnessMarker = "integrated-pin";\n');
  const baseSha = commit('base');
  put(join(root, 'tests/a.test.ts'), 'export {};\n');
  const repair = commit('repair'), tree = git('rev-parse', 'HEAD^{tree}');
  put(join(root, 'scripts/research-baseline.ts'), badPinnedHarness ? 'throw new Error(\'pinned import fixture diagnostic must stay private\');' : baselineWorking);
  put(join(root, 'packages/pinned-harness.ts'), 'export const pinnedHarnessMarker = "validation-pin";\n');
  put(join(root, 'packages/core/file-access.ts'), 'export const warmWindowsPathGuardCache = () => true;\n');
  put(join(root, 'package.json'), '{"type":"module","packageManager":"pnpm@10.30.3","scripts":{"later-control-input":"changed"}}');
  put(join(root, 'pnpm-workspace.yaml'), 'packages: []\n');
  put(join(root, runner), runnerBytes);
  put(join(root, 'scripts/validate-m01-m03-integration.test.mjs'), '');
  put(join(root, manifestPath), JSON.stringify({ schemaVersion: 1, repository, baseSha, auditAncestorSha: baseSha,
    expectedTreeSha: wrongTree ? git('rev-parse', baseSha + '^{tree}') : tree, heads: [{ pr: 1, sha: repair }],
    tests: ['tests/a.test.ts'], browserSuite: 'root', releaseApproved: false }));
  const validationSha = commit('control checkout has the merged repair plus unrelated install input');
  const evidence = join(temp, 'm01-m03-1-1'), output = join(temp, 'outputs'), warmupMarker = join(temp, 'warmup-marker');
  const env = { ...process.env, GITHUB_ACTIONS: 'true', RUNNER_OS: 'Windows', GITHUB_REPOSITORY: repository,
    VALIDATION_SHA: validationSha, RUNNER_TEMP: temp, GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_OUTPUT: output, M01_M03_WARMUP_MARKER: warmupMarker };
  const invoke = (args, extra) => {
    const result = spawnSync(process.execPath, args, { cwd: root, env: { ...env, ...extra }, encoding: 'utf8' });
    assert.ifError(result.error);
    return result;
  };
  const assemble = () => invoke([runner, 'assemble']);
  const validate = fault => invoke([join(evidence, 'validate-m01-m03-integration.mjs'), 'validate'],
    { INTEGRATED_HEAD: readFileSync(output, 'utf8').trim().split('=')[1], FIXTURE_FAULT: fault });
  const receipt = name => JSON.parse(readFileSync(join(evidence, name + '.json')));
  return { assemble, validate, git, receipt, tree, validationSha, root, evidence, warmupMarker };
}

test('a later control checkout cannot add merged main inputs to the original snapshot', t => {
  const f = fixture(t), result = f.assemble();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(f.git('rev-parse', 'HEAD^{tree}'), f.tree);
  assert.equal(f.git('ls-files', 'pnpm-workspace.yaml'), '');
  assert.equal(JSON.parse(readFileSync(join(f.root, 'package.json'))).scripts, undefined);
  assert.equal(f.receipt('assembly').status, 'ASSEMBLED');
  const run = f.validate('');
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(f.receipt('validation').status, 'PASS');
  assert.equal(f.receipt('validation').releaseApproved, false);
  assert.equal(readFileSync(f.warmupMarker, 'utf8').includes('.m01-m03-guard-validation-src'), true);
  assert.equal(f.receipt('validation').commands.length, 8);
  assert.equal(f.receipt('validation').commands[4].name, '15-path-guard-warmup');
  const validationSource = readFileSync(join(f.evidence, 'validate-m01-m03-integration.mjs'), 'utf8');
  assert.equal(validationSource.includes('warmWindowsPathGuardCache(120000)'), true);
  assert.equal(validationSource.includes("await run('15-path-guard-warmup', ['exec', 'tsx', '-e', pathGuardWarmupScript], 180_000"), true);
  assert.equal(validationSource.includes('M01_M03_PATH_GUARD_SOURCE'), true);
  assert.equal(validationSource.includes("for (const name of ['windows-path-guard.cs', 'windows-path-guard.ps1'])"), true);
  assert.equal(validationSource.includes("gitGuard('sparse-checkout', 'set', 'packages/core', 'packages/contracts')"), true);
});

test('a pinned harness import failure is typed, closed, and free of raw diagnostics', t => {
  const f = fixture(t, false, true);
  assert.equal(f.assemble().status, 0);
  const run = f.validate('');
  assert.equal(run.status, 1);
  const receipt = f.receipt('validation');
  assert.equal(receipt.status, 'BLOCKED');
  assert.deepEqual(receipt.commands, []);
  assert.equal(receipt.issues[0].code, 'VALIDATION_SOURCE_IMPORT_FAILED');
  assert.equal(receipt.issues[0].message, 'Validation harness source import failed.');
  assert.equal((run.stdout + '\n' + run.stderr).includes('pinned import fixture diagnostic must stay private'), false);
});

test('a tree mismatch blocks setup; a changed HEAD blocks command execution', t => {
  const wrong = fixture(t, true);
  assert.equal(wrong.assemble().status, 1);
  assert.equal(wrong.receipt('assembly').issues[0].code, 'EXPECTED_TREE_MISMATCH');
  assert.equal(wrong.receipt('assembly').issues[0].message, 'Expected tree mismatch.');
  const changed = fixture(t);
  assert.equal(changed.assemble().status, 0);
  changed.git('checkout', '--detach', changed.validationSha);
  assert.equal(changed.validate('').status, 1);
  assert.equal(changed.receipt('validation').issues[0].code, 'INTEGRATED_HEAD_CHANGED');
  assert.equal(changed.receipt('validation').issues[0].message, 'Integrated HEAD changed after assembly.');
  assert.deepEqual(changed.receipt('validation').commands, []);
});

test('a failed unit command with a green report still fails and runs the browser', t => {
  const f = fixture(t);
  assert.equal(f.assemble().status, 0);
  assert.equal(f.validate('unit-exit').status, 1);
  const receipt = f.receipt('validation');
  assert.equal(receipt.commands.at(-1).name, '40-root-browser');
  assert.equal(receipt.status, 'FAIL');
});

test('a zero browser exit cannot override a failed Playwright report', t => {
  const f = fixture(t);
  assert.equal(f.assemble().status, 0);
  assert.equal(f.validate('browser-report').status, 1);
  assert.equal(f.receipt('validation').browserReport.stats.unexpected, 1);
  assert.equal(f.receipt('validation').status, 'FAIL');
});

test('the integration controller does not mirror raw confidential command output', t => {
  const f = fixture(t);
  assert.equal(f.assemble().status, 0);
  const run = f.validate('secret-output');
  const publicOutput = run.stdout + '\n' + run.stderr;
  assert.equal(run.status, 0, publicOutput);
  assert.equal(f.receipt('validation').status, 'PASS');
  assert.equal(publicOutput.includes('integration-stdout-secret-20261125'), false);
  assert.equal(publicOutput.includes('integration-stderr-secret-20261125'), false);
});

test('the integration controller publishes minimized redacted unit and browser report projections', t => {
  const f = fixture(t);
  assert.equal(f.assemble().status, 0);
  const run = f.validate('secret-report');
  const publicOutput = run.stdout + '\n' + run.stderr;
  assert.equal(run.status, 1);
  assert.equal(f.receipt('validation').status, 'FAIL');
  const projection = readFileSync(join(f.evidence, 'targeted-tests.json'), 'utf8');
  assert.equal(JSON.parse(projection).format, 'M01.RedactedTestReport.v1');
  for (const secret of ['integration-report-title-secret-20261125', 'integration-report-bearer-secret-20261125']) {
    assert.equal(projection.includes(secret), false);
    assert.equal(publicOutput.includes(secret), false);
  }
  assert.equal(projection.includes('fullName'), false);
  assert.equal(projection.includes('failureMessages'), false);
});

test('the integration controller does not publish raw browser error payloads', t => {
  const f = fixture(t);
  assert.equal(f.assemble().status, 0);
  const run = f.validate('browser-secret');
  assert.equal(run.status, 1);
  assert.equal(f.receipt('validation').status, 'FAIL');
  const projection = readFileSync(join(f.evidence, 'browser-results.json'), 'utf8');
  assert.equal(JSON.parse(projection).format, 'M01.RedactedBrowserReport.v1');
  assert.equal(projection.includes('integration-browser-secret-20261125'), false);
  assert.equal((run.stdout + '\n' + run.stderr).includes('integration-browser-secret-20261125'), false);
});
