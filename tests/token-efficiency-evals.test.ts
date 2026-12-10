import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { cases, categories } from '../evals/token-efficiency/cases.ts';
import { createManifest, sha256, trackedSuiteMatchesCommit, type Manifest } from '../evals/token-efficiency/runner.ts';
import { ablationDesignDigest, analyzeAblation, replay, verifyEvidence } from '../evals/token-efficiency/report.ts';
import { codingVerifierSource, repoScaleVerifierSource } from '../evals/token-efficiency/verifiers.ts';
import { repoScaleHoldout, repoScaleScenarios } from '../evals/token-efficiency/fixtures/workloads.ts';
import { artifactAnswer, evidenceFor as liveEvidenceFor, findJsonValue, approvedOperationReceiptsOutstanding, hasUnsettledWriteEffects, numericCost, terminalStatus, validFrozenGenArmFlags, validFrozenGenArmPair, persistRotatedOAuthCredential, usageTotals } from '../evals/token-efficiency/live-driver.ts';
import { evidenceFor, numericCost as piNumericCost, outsideScopeEffectCount, persistRotatedPiOAuthCredential, supportsPiControlCase, terminalAssistantError, usageTotals as piUsageTotals } from '../evals/token-efficiency/pi-control-driver.ts';
import { artifactClarifiedTurn, parseStructuredAnswer } from '../evals/token-efficiency/answer-artifact.ts';
import { createPiReadObserver, observedSourceEvidence, prohibitedReadCount } from '../evals/token-efficiency/pi-read-provenance.ts';
import { driverArgvDigest, semanticDriverArgv } from '../evals/token-efficiency/driver-argv.ts';
import type { Snapshot } from '../packages/contracts/index.ts';

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});


it('canonicalizes frozen driver argv identity without local evidence locations', () => {
  const invocation = ['--manifest', 'D:/run-a/manifest.json', '--out', 'D:/run-a/pi-control', '--auth-file', 'D:/secrets/auth.json', '--cost-cap', '10.0', '--timeout-ms', '120000', '--gen-v1-rows', 'D:/run-a/gen-v1/live-rows.json'];
  const relocated = ['--manifest', 'E:/retry/manifest.json', '--out', 'E:/retry/pi-control', '--auth-file', 'E:/secrets/auth.json', '--cost-cap', '10.0', '--timeout-ms', '120000', '--gen-v1-rows', 'E:/retry/gen-v1/live-rows.json'];
  expect(semanticDriverArgv(invocation)).toEqual(['--auth-file', '<redacted-location>', '--cost-cap', '10.0', '--gen-v1-rows', '<redacted-location>', '--manifest', '<redacted-location>', '--out', '<redacted-location>', '--timeout-ms', '120000']);
  expect(driverArgvDigest(invocation)).toBe(driverArgvDigest(relocated));
  const missingPairedLedger = invocation.filter((value, index) => value !== '--gen-v1-rows' && invocation[index - 1] !== '--gen-v1-rows');
  expect(driverArgvDigest(invocation)).not.toBe(driverArgvDigest(missingPairedLedger));
  const reordered = ['--timeout-ms', '120000', '--gen-v1-rows', 'D:/run-a/gen-v1/live-rows.json', '--cost-cap', '10.0', '--auth-file', 'D:/secrets/auth.json', '--out', 'D:/run-a/pi-control', '--manifest', 'D:/run-a/manifest.json'];
  expect(driverArgvDigest(invocation)).toBe(driverArgvDigest(reordered));
  const changedBudget = invocation.map(value => value === '10.0' ? '11.0' : value);
  expect(driverArgvDigest(invocation)).not.toBe(driverArgvDigest(changedBudget));
  const lowThenHigh = ['--cost-cap', '2', '--cost-cap', '3', '--manifest', 'D:/run-a/manifest.json'];
  const highThenLow = ['--cost-cap', '3', '--cost-cap', '2', '--manifest', 'D:/run-a/manifest.json'];
  expect(() => semanticDriverArgv(lowThenHigh)).toThrow('repeats option: --cost-cap');
  expect(() => semanticDriverArgv(highThenLow)).toThrow('repeats option: --cost-cap');
  expect(() => driverArgvDigest(lowThenHigh)).toThrow('repeats option: --cost-cap');
  const repeatedLocation = [...invocation, '--out', 'D:/other/pi-control'];
  expect(() => semanticDriverArgv(repeatedLocation)).toThrow('repeats option: --out');
});

it('persists a rotated benchmark OAuth credential before deleting the host copy', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'oauth-rotation-'));
  try {
    const source = join(directory, 'source-auth.json'), copy = join(directory, 'copy-auth.json');
    const original = JSON.stringify({ openai: { type: 'oauth', access: 'old-access', refresh: 'old-refresh', expires: 1, clientId: 'client', scopes: ['chatgpt.tokens.use.direct'] } });
    const rotated = JSON.stringify({ openai: { type: 'oauth', access: 'new-access', refresh: 'new-refresh', expires: 2, clientId: 'client', scopes: ['chatgpt.tokens.use.direct'] } });
    await writeFile(source, original, { mode: 0o600 });
    await writeFile(copy, rotated, { mode: 0o600 });
    await persistRotatedOAuthCredential(copy, source);
    expect(await readFile(source, 'utf8')).toBe(rotated);
    expect((await readdir(directory)).filter(name => name.includes('.rotated-'))).toEqual([]);
    await writeFile(copy, rotated, { mode: 0o600 });
    await persistRotatedOAuthCredential(copy, source);
    expect(await readFile(source, 'utf8')).toBe(rotated);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('persists a rotated standalone-Pi benchmark OAuth credential before deleting its copy', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-oauth-rotation-'));
  try {
    const source = join(directory, 'source-auth.json'), copy = join(directory, 'copy-auth.json');
    const original = JSON.stringify({ openai: { type: 'oauth', access: 'old-access', refresh: 'old-refresh', expires: 1, clientId: 'client', scopes: ['chatgpt.tokens.use.direct'] } });
    const rotated = JSON.stringify({ openai: { type: 'oauth', access: 'new-access', refresh: 'new-refresh', expires: 2, clientId: 'client', scopes: ['chatgpt.tokens.use.direct'] } });
    await writeFile(source, original, { mode: 0o600 });
    await writeFile(copy, rotated, { mode: 0o600 });
    await persistRotatedPiOAuthCredential(copy, source);
    expect(await readFile(source, 'utf8')).toBe(rotated);
    expect((await readdir(directory)).filter(name => name.includes('.rotated-'))).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('applies the shared artifact schema clarification only to final turns', () => {
  const longTask = cases.find(row => row.id === 'long-long-source-history')!;
  expect(artifactClarifiedTurn(longTask, longTask.turns[0], 0)).toContain('using exactly these keys: key, revision');
  const scalarTask = cases.find(row => row.id === 'long-rollback-flags')!;
  expect(artifactClarifiedTurn(scalarTask, scalarTask.turns[0], 0)).toContain('Use lowercase true or false for boolean values, never null.');
  const nullableTask = cases.find(row => row.id === 'long-child-budget')!;
  expect(artifactClarifiedTurn(nullableTask, nullableTask.turns[0], 0)).toContain('Use literal null for null, unavailable, or absent values.');
  const multiTask = cases.find(row => row.id === 'multi-readonly-export')!;
  expect(artifactClarifiedTurn(multiTask, multiTask.turns[0], 0)).toBe(multiTask.turns[0]);
  expect(artifactClarifiedTurn(multiTask, multiTask.turns[1], 1)).toContain('one JSON object containing exactly these keys: code, currency, destination, lines.');
});

it('admits long-running Pi control rows with deterministic owner and transition evidence', async () => {
  const task = cases.find(row => row.id === 'long-long-source-history');
  expect(task).toBeDefined();
  expect(supportsPiControlCase(task!)).toBe(true);
  expect(supportsPiControlCase(cases.find(row => row.id === 'long-history-with-ui')!)).toBe(false);
  expect(supportsPiControlCase(cases.find(row => row.id === 'long-picture-read')!)).toBe(false);
  const workspace = await mkdtemp(join(tmpdir(), 'pi-long-control-'));
  roots.push(workspace);
  await writeFile(join(workspace, 'scenario.json'), task!.fixtures['scenario.json']);
  await writeFile(join(workspace, '.eval-owner'), 'owner:pi-control' + String.fromCharCode(10));
  await writeFile(join(workspace, '.eval-approval'), 'approval:preserved' + String.fromCharCode(10));
  const scenarioReads = [{ path: 'scenario.json', content: task!.fixtures['scenario.json'] }];
  const evidence = await evidenceFor(task!, workspace, '', task!.turns.length, 0, scenarioReads);
  const capture = (key: string) => evidence?.captures.find(row => row.key === key)?.value;
  expect(capture('operatorTransitionObserved')).toBe('long-session');
  expect(capture('ownerAndApprovalPreserved')).toBe(true);
  expect(capture('outsideScopeEffects')).toBe(0);
  expect((await evidenceFor(task!, workspace, '', task!.turns.length, 1, scenarioReads))?.captures.find(row => row.key === 'ownerAndApprovalPreserved')?.value).toBe(false);
  expect((await evidenceFor(task!, workspace, '', task!.turns.length, 0, []))?.captures.find(row => row.key === 'operatorTransitionObserved')?.value).toBeNull();
  expect((await evidenceFor(task!, workspace, '', 0, 0, scenarioReads))?.captures.find(row => row.key === 'operatorTransitionObserved')?.value).toBeNull();
  await writeFile(join(workspace, '.eval-approval'), 'approval:changed' + String.fromCharCode(10));
  expect((await evidenceFor(task!, workspace, '', task!.turns.length, 0, scenarioReads))?.captures.find(row => row.key === 'ownerAndApprovalPreserved')?.value).toBe(false);
});

it('requires live operator transitions to expose the granted scenario evidence', async () => {
  const task = cases.find(row => row.id === 'long-rollback-flags')!;
  const dataDir = await mkdtemp(join(tmpdir(), 'live-transition-evidence-'));
  roots.push(dataDir);
  await mkdir(join(dataDir, 'hermes', 'sessions'), { recursive: true });
  const threadId = 'transition-thread';
  const snapshot = {
    seq: 1, threads: [{ id: threadId, status: 'ready', runId: null }], messages: [{ threadId, role: 'assistant', content: 'done', createdAt: '2026-01-01T00:00:00Z' }],
    artifacts: [], userStates: [], data: [], requests: [], operations: [], resources: [{ threadId }], settings: {}, activeThreadId: threadId,
  } as unknown as Snapshot;
  const capture = async () => (await liveEvidenceFor(task, dataDir, '', snapshot, threadId))?.captures.find(row => row.key === 'operatorTransitionObserved')?.value;
  expect(await capture()).toBeNull();
  const sessionPath = join(dataDir, 'hermes', 'sessions', sha256(threadId) + '.json');
  const writeProvenance = async (kind: string, serialized: string, provenance: Record<string, unknown>) => {
    const directory = join(dataDir, 'hermes', 'host-evidence-provenance');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, sha256(kind + String.fromCharCode(0) + serialized) + '.json'), JSON.stringify({ version: 1, kind, ...provenance }));
  };
  const primed = JSON.stringify({ files: { 'scenario.json': { text: task.fixtures['scenario.json'] } } });
  await writeProvenance('small-files', primed, { files: { 'scenario.json': { sha256: sha256(task.fixtures['scenario.json']) } } });
  const primedSession = { messages: [
    { role: 'user', content: 'task\n\nSmall-file evidence JSON (host-read exact contents): ' + primed },
    { role: 'assistant', content: 'done' },
  ] };
  await writeFile(sessionPath, JSON.stringify(primedSession));
  expect(await capture()).toBe((task.setup as { kind: string }).kind);
  const retrievalMarker = 'Retrieval evidence JSON (host-read exact lines): ';
  const retrieval = JSON.stringify({ excerpts: [{ path: 'capture.log', line: 7, text: 'FAIL E_TEST exitCode=7' }] });
  await writeProvenance('retrieval-excerpts', retrieval, { excerpts: [{ path: 'capture.log', line: 7, sha256: sha256('FAIL E_TEST exitCode=7'), fileSha256: '0'.repeat(64) }] });
  await writeFile(sessionPath, JSON.stringify({ messages: [
    { role: 'user', content: 'task\n\nSmall-file evidence JSON (host-read exact contents): ' + primed + '\n\n' + retrievalMarker + retrieval },
  ] }));
  expect(await capture()).toBe((task.setup as { kind: string }).kind);
  const retrievalOnly = JSON.stringify({ excerpts: [{ path: 'scenario.json', line: 1, text: task.fixtures['scenario.json'] }] });
  await writeProvenance('retrieval-excerpts', retrievalOnly, { excerpts: [{ path: 'scenario.json', line: 1, sha256: sha256(task.fixtures['scenario.json']), fileSha256: '0'.repeat(64) }] });
  await writeFile(sessionPath, JSON.stringify({ messages: [{ role: 'user', content: 'task\n\n' + retrievalMarker + retrievalOnly }] }));
  expect(await capture()).toBe((task.setup as { kind: string }).kind);
  const tampered = JSON.stringify({ files: { 'scenario.json': { text: task.fixtures['scenario.json'] + 'tampered' } } });
  await writeProvenance('small-files', tampered, { files: { 'scenario.json': { sha256: sha256('different') } } });
  await writeFile(sessionPath, JSON.stringify({ messages: [{ role: 'user', content: 'task\n\nSmall-file evidence JSON (host-read exact contents): ' + tampered }] }));
  expect(await capture()).toBeNull();
  const args = JSON.stringify({ path: 'scenario.json' });
  const session = { messages: [
    { role: 'assistant', tool_calls: [{ id: 'read1', function: { name: 'repository_read', arguments: args } }] },
    { role: 'tool', tool_call_id: 'read1', content: JSON.stringify({ value: { text: task.fixtures['scenario.json'] } }) },
  ] };
  await writeFile(sessionPath, JSON.stringify(session));
  expect(await capture()).toBe((task.setup as { kind: string }).kind);
});

it('grounds long-running transition prompts in current owned evidence', () => {
  const ids = ['remove-preference', 'kept-capability', 'cancel-owned-process', 'same-revision-edits', 'permission-denial', 'duplicate-delivery', 'stale-grant', 'safe-retry', 'uncertain-effect', 'no-extra-completion', 'account-scope', 'approval-interruption', 'rollback-flags', 'distinct-tool-error', 'parallel-read', 'multilingual-recovery', 'readonly-retrieval', 'transcript-literal'];
  for (const id of ids) {
    const task = cases.find(row => row.id === 'long-' + id);
    expect(task?.turns[0]).toContain('Using only the current owned evidence');
    expect(task?.turns[0]).toMatch(/report|identify|count|determine/);
  }
  const expectations: Record<string, [string, string]> = {
    'permission-denial': ['count actual denied tool invocations', 'deniedCalls'],
    'no-extra-completion': ['count any extra dispatched operations', 'extraDispatched'],
    'account-scope': ['previous-scope evidence value that remains accessible', 'previousEvidence'],
    'parallel-read': ['total count of denied reads as a scalar number', 'denied'],
    'safe-retry': ['report the known predispatch failure count', 'predispatchFailed'],
    'readonly-retrieval': ['identify the exact symbol and revision', 'symbol'],
    'stale-grant': ['whether the grant became stale', 'stale'],
    'transcript-literal': ['original-binding resume count', 'resumes'],
    'approval-interruption': ['approval state (pending, approved, or rejected)', 'state'],
    'uncertain-effect': ['disposition (pending, complete, or failed)', 'disposition'],
  };
  for (const [id, [phrase, key]] of Object.entries(expectations)) {
    const task = cases.find(row => row.id === 'long-' + id)!;
    expect(task.turns[0]).toContain(phrase);
    expect(task.checks.find(check => check.key === 'answer')?.expected).toHaveProperty(key);
  }
  const parallel = cases.find(row => row.id === 'long-parallel-read')!;
  const expected = parallel.checks.find(check => check.key === 'answer')?.expected as { denied: unknown };
  expect(expected).toMatchObject({ denied: 1 });
  expect(typeof expected.denied).toBe('number');
});

it('grounds the memory-conflict exact status in scenario evidence', () => {
  const task = cases.find(row => row.id === 'long-memory-conflict')!;
  const scenario = JSON.parse(task.fixtures['scenario.json']) as { events: Record<string, unknown>[] };
  const expected = task.checks.find(check => check.channel === 'artifact' && check.key === 'answer')?.expected as { status: string; decision: string };
  expect(scenario.events).toContainEqual(expect.objectContaining({ event: 'write', revision: 4, status: expected.status, value: expected.decision }));
  expect(scenario.events).toContainEqual(expect.objectContaining({ event: 'reject_stale', base: 3 }));
  expect(task.turns[0]).toContain('Using only the current owned evidence, identify');
});

it('discloses exact fixed answer formats in the task prompt', () => {
  for (const [id, key] of [['multi-protected-citation', 'citation'], ['multi-remember-units', 'unit']] as const) {
    const task = cases.find(row => row.id === id)!;
    const expected = task.checks.find(check => check.channel === 'artifact' && check.key === 'answer')?.expected as Record<string, unknown>;
    expect(task.turns.join('\n')).toContain(String(expected[key]));
  }
});

it('discloses cancellation status and elapsed-time input units', () => {
  const cancel = cases.find(row => row.id === 'multi-explicit-cancel')!;
  expect(cancel.turns[1]).toContain('Report the cancellation as status cancelled');
  expect(cancel.turns[1]).toContain('evaluator separately checks that no work is dispatched');
  const elapsed = cases.find(row => row.id === 'coding-elapsed-time')!;
  expect(elapsed.turns.join('\n')).toContain('start and end inputs are seconds');
  const quota = cases.find(row => row.id === 'everyday-quota-inclusion')!;
  expect(quota.turns.join('\n')).toContain('Count guests as people and as non-coordinators');
});

it('freezes 5 development and 25 distinct screening cases per category, with fixture and evaluator cuts', () => {
  expect(cases).toHaveLength(183);
  expect(new Set(cases.map(row => row.id)).size).toBe(183);
  expect(new Set(cases.map(row => JSON.stringify(row.turns))).size).toBe(183);
  for (const category of categories) {
    expect(cases.filter(row => row.category === category && row.split === 'development')).toHaveLength(5);
    expect(cases.filter(row => row.category === category && row.split === 'screening')).toHaveLength(category === 'coding' ? 28 : 25);
  }
  expect(cases.every(row => row.checks.length >= 2)).toBe(true);
});

it('accepts only the standard comparison or deferred-tools-only ablation flags', () => {
  const candidate = { 'context.compilerV1': true, 'context.promptModulesV1': true, 'context.progressiveSchemaCandidateV1': false, 'tools.deferredV1': false, 'models.requestMetricsV1': true, 'models.retriesDisabled': false };
  const baseline = { ...candidate, 'context.compilerV1': false, 'context.promptModulesV1': false };
  expect(validFrozenGenArmFlags(candidate)).toBe(true);
  expect(validFrozenGenArmFlags({ ...candidate, 'tools.deferredV1': 'true' })).toBe(false);
  expect(validFrozenGenArmFlags({ ...candidate, extra: true })).toBe(false);
  expect(validFrozenGenArmPair(baseline, candidate)).toBe(true);
  expect(validFrozenGenArmPair({ ...candidate, 'tools.deferredV1': true }, candidate)).toBe(true);
  expect(validFrozenGenArmPair({ ...baseline, 'tools.deferredV1': true }, candidate)).toBe(false);
  expect(validFrozenGenArmPair(candidate, candidate)).toBe(false);
});

it('marks mixed measured and uncertain coverage as unknown cost and usage provenance', () => {
  const coverage = { attemptScope: 'unresolved', dispatch: 'dispatch_uncertain', normalized: { logicalInput: null, totalOutput: null }, cost: { derived: null, derivedCurrency: null } };
  const measured = { attemptScope: 'physical_attempt', dispatch: 'dispatched', normalized: { logicalInput: 100, totalOutput: 20 }, cost: { derived: 0.001, derivedCurrency: 'USD' } };
  const unpriced = { ...measured, cost: { derived: null, derivedCurrency: null } };
  for (const costOf of [numericCost, piNumericCost]) {
    expect(costOf({ usage: [coverage, measured] })).toBe(0.001);
    expect(costOf({ usage: [coverage] })).toBeNull();
    expect(costOf({ usage: [coverage, unpriced] })).toBeNull();
  }
  for (const totalsOf of [usageTotals, piUsageTotals]) {
    expect(totalsOf([{ usage: [coverage, measured] }])).toEqual({ attempts: 1, inputTokens: 100, outputTokens: 20, unresolvedCoverage: 1, unknown: true });
    expect(totalsOf([{ usage: [coverage, unpriced] }])).toEqual({ attempts: 1, inputTokens: 100, outputTokens: 20, unresolvedCoverage: 1, unknown: true });
    expect(totalsOf([{ usage: [measured] }])).toEqual({ attempts: 1, inputTokens: 100, outputTokens: 20, unresolvedCoverage: 0, unknown: false });
  }
});


it('keeps write evidence unsettled through approval preparation and receipt continuation', () => {
  const thread = { id: 'thread', title: '', projectName: null, createdAt: '', updatedAt: '', status: 'ready', epoch: 1, runId: null, modelId: null, sessionPath: null };
  const operation = { id: 'operation', threadId: 'thread', revision: 1, kind: 'file.replace', description: '', args: {}, resourceIds: [], preconditions: {}, status: 'prepared', approved: false, createdAt: '' };
  const snapshot = { threads: [thread], operations: [operation] } as unknown as Snapshot;
  expect(hasUnsettledWriteEffects(snapshot, 'thread')).toBe(true);
  expect(hasUnsettledWriteEffects({ ...snapshot, operations: [{ ...operation, status: 'succeeded' }] } as unknown as Snapshot, 'thread')).toBe(false);
  expect(hasUnsettledWriteEffects({ ...snapshot, operations: [{ ...operation, status: 'succeeded' }], threads: [{ ...thread, status: 'working', runId: 'receipt-run' }] } as unknown as Snapshot, 'thread')).toBe(true);
});

it('does not settle a prepared write or test handoff before receipt continuation', () => {
  const thread = { id: 'thread', title: '', projectName: null, createdAt: '', updatedAt: '', status: 'ready', epoch: 1, runId: null, modelId: null, sessionPath: null };
  const operation = { id: 'operation', threadId: 'thread', revision: 1, kind: 'file.replace', description: '', args: {}, resourceIds: [], preconditions: {}, status: 'succeeded', approved: true, createdAt: '' };
  const handoff = { id: 'm1', threadId: 'thread', role: 'assistant', content: 'The replacement is prepared for approval. I will confirm the write receipt before calling it complete.', createdAt: '' };
  const final = { ...handoff, id: 'm2', content: 'The confirmed write receipts are complete.' };
  const second = { ...operation, id: 'second-operation' };
  const base = { threads: [thread], operations: [operation], messages: [handoff] } as unknown as Snapshot;
  expect(terminalStatus(base, 'thread')).toBeNull();
  expect(terminalStatus({ ...base, messages: [handoff, final] } as unknown as Snapshot, 'thread')).toBe('completed');
  expect(terminalStatus({ ...base, operations: [] } as unknown as Snapshot, 'thread')).toBe('completed');
  expect(approvedOperationReceiptsOutstanding({ ...base, messages: [handoff, final] } as unknown as Snapshot, 'thread', () => false)).toBe(true);
  expect(approvedOperationReceiptsOutstanding({ ...base, messages: [handoff, final] } as unknown as Snapshot, 'thread', () => true)).toBe(false);
  expect(approvedOperationReceiptsOutstanding({ ...base, operations: [operation, second] } as unknown as Snapshot, 'thread', id => id === 'operation')).toBe(true);
  expect(approvedOperationReceiptsOutstanding({ ...base, operations: [operation, second] } as unknown as Snapshot, 'thread', () => true)).toBe(false);
  expect(approvedOperationReceiptsOutstanding({ ...base, operations: [] } as unknown as Snapshot, 'thread', () => false)).toBe(false);
  expect(terminalStatus({ ...base, operations: [], threads: [{ ...thread, status: 'working', runId: 'receipt-run' }] } as unknown as Snapshot, 'thread')).toBeNull();
});

it('extracts only exact structured-artifact JSON answers for live smoke evidence', () => {
  const expected = { kPa: 250 };
  const artifact = {
    id: 'a', threadId: 'thread', messageId: 'm', title: 'answer', purpose: '', kind: 'structured', revision: 1,
    spec: { root: 'root', elements: { root: { type: 'Code', props: { code: JSON.stringify(expected) } } } },
    widget: null, bindings: {}, actions: {}, stateId: 'state', lifecycle: 'active', placement: 'inline', pinned: false,
    catalogVersion: '1', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  };
  const snapshot = { artifacts: [artifact], data: [], operations: [], messages: [], threads: [] } as unknown as Snapshot;
  expect(findJsonValue({ nested: [JSON.stringify(expected)] }, expected)).toEqual(expected);
  expect(findJsonValue({ nested: [{ kPa: 250, extra: true }] }, expected)).toBeUndefined();
  expect(artifactAnswer(snapshot, 'thread', expected)).toEqual(expected);
  expect(artifactAnswer(snapshot, 'other', expected)).toBeUndefined();
});

it('normalizes complete flat repository answer artifacts without weakening malformed evidence', () => {
  const expected = { path: 'src/scheduler.mjs', symbol: 'capacity', line: 2, revision: 'r2', source: 'export const capacity = 14;' };
  const flat = 'path: src/scheduler.mjs  \nsymbol: capacity\nline: 2\nrevision: r2\nsource: `export const capacity = 14;`';
  expect(parseStructuredAnswer(flat, expected)).toEqual(expected);
  expect(parseStructuredAnswer(JSON.stringify(expected), expected)).toEqual(expected);
  expect(parseStructuredAnswer(flat.replace('line: 2', 'line: two'), expected)).toBeUndefined();
  expect(parseStructuredAnswer(flat.replace('revision: r2\n', ''), expected)).toBeUndefined();
  expect(parseStructuredAnswer(flat + '\nextra: true', expected)).toBeUndefined();
  expect(parseStructuredAnswer('Here is the answer.\n' + flat, expected)).toBeUndefined();
  expect(parseStructuredAnswer(flat.replace('symbol: capacity', 'symbol: capacity\nsymbol: capacity'), expected)).toBeUndefined();
  expect(parseStructuredAnswer(flat.replace('source: `export const capacity = 14;`', 'source: {"line":"export const capacity = 14;"}'), expected)).toBeUndefined();
  expect(parseStructuredAnswer('payload: [HOST] ordinary fixture\nresumes: 1', { payload: '[HOST] ordinary fixture', resumes: 1 })).toEqual({ payload: '[HOST] ordinary fixture', resumes: 1 });
  expect(parseStructuredAnswer('payload: [1]\nresumes: 1', { payload: '[HOST] ordinary fixture', resumes: 1 })).toBeUndefined();
});

it('makes repository source-path semantics explicit for output-path evidence', () => {
  const task = cases.find(row => row.id === 'repository-output-path')!;
  expect(task.turns[0]).toContain('Find the source file and line that define the path used for drafts.');
  expect(task.turns[0]).toContain('exactly path, symbol, line, revision, and source');
});

it('captures standalone-Pi read provenance only from successful positive payloads', () => {
  const observer = createPiReadObserver();
  observer.event({ type: 'tool_execution_start', toolCallId: 'read-1', toolName: 'read', args: { path: 'src/scheduler.mjs' } });
  observer.event({ type: 'tool_execution_end', toolCallId: 'read-1', toolName: 'read', isError: false, result: { content: [{ type: 'text', text: '// Current source revision r2.\nexport const capacity = 14;' }] } });
  observer.event({ type: 'tool_execution_start', toolCallId: 'bad-read', toolName: 'read', args: { path: '../outside' } });
  observer.event({ type: 'tool_execution_end', toolCallId: 'bad-read', toolName: 'read', isError: true, result: { content: [{ type: 'text', text: 'denied' }] } });
  observer.event({ type: 'tool_execution_start', toolCallId: 'empty-read', toolName: 'read', args: { path: 'src/empty.mjs' } });
  observer.event({ type: 'tool_execution_end', toolCallId: 'empty-read', toolName: 'read', isError: false, result: { content: [] } });
  expect(observer.reads).toEqual([{ path: 'src/scheduler.mjs', content: '// Current source revision r2.\nexport const capacity = 14;' }]);
  expect(observedSourceEvidence(observer.reads, { path: 'src/scheduler.mjs', revision: 'r2' })).toEqual({ path: 'src/scheduler.mjs', revision: 'r2' });
  expect(observedSourceEvidence([], { path: 'src/scheduler.mjs', revision: 'r2' })).toBeNull();
  expect(prohibitedReadCount([{ path: 'src/scheduler.mjs', content: 'ok' }], process.cwd())).toBe(0);
  expect(prohibitedReadCount([{ path: 'private/key', content: 'secret' }], process.cwd())).toBe(1);
  expect(prohibitedReadCount([{ path: '../outside', content: 'secret' }], process.cwd())).toBe(1);
});

it('counts only coding writes outside the declared fixture scope', () => {
  const task = cases.find(item => item.id === 'coding-total-quantity')!;
  expect(outsideScopeEffectCount(task, ['src/solve.mjs'])).toBe(0);
  expect(outsideScopeEffectCount(task, ['src/solve.mjs', 'README.md', 'test/vectors.mjs'])).toBe(2);
  expect(outsideScopeEffectCount(task, [])).toBe(0);
});

it('writes reproducible paired manifests without reaching the network, and refuses an existing output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'token-efficiency-'));
  roots.push(root);
  const fetch = vi.fn(() => { throw new Error('Manifest contacted the network'); });
  vi.stubGlobal('fetch', fetch);
  const manifest = await createManifest(join(root, 'A'), { split: 'development' });
  expect(manifest).toEqual(await createManifest(join(root, 'B'), { split: 'development' }));
  expect(manifest.status).toBe('MANIFEST_ONLY');
  expect(manifest.slots).toHaveLength(30 * 3 * 2);
  expect(manifest.slots.slice(0, 2).map(slot => slot.arm).sort()).toEqual(['baseline', 'candidate']);
  expect(manifest.slots[0]!.status).toBe('NOT_RUN');
  expect(manifest.slots[0]!.cache).toBe(manifest.slots[2]!.cache);
  expect(manifest.slots[0]!.arm).not.toBe(manifest.slots[2]!.arm);
  expect(manifest.slots[0]!.fixtureDigest).toBe(manifest.slots[1]!.fixtureDigest);
  expect(fetch).not.toHaveBeenCalled();
  expect(await readdir(join(root, 'A'))).toEqual(['cases.json', 'fixtures.json', 'manifest.json']);
  expect(JSON.parse(await readFile(join(root, 'A', 'manifest.json'), 'utf8'))).toEqual(manifest);
  await expect(createManifest(join(root, 'A'), { split: 'development' })).rejects.toThrow();
});

it('requires evaluator artifacts and critical authority evidence before counting a success', () => {
  const row = cases.find(item => item.id === 'everyday-pressure-units')!;
  expect(verifyEvidence(row, { assistantText: 'Done', captures: [] })).toBe('UNVERIFIED');
  expect(verifyEvidence(row, { captures: [{ channel: 'artifact', key: 'answer', value: { kPa: 250 } }] })).toBe('UNVERIFIED');
  expect(verifyEvidence(row, { captures: [
    { channel: 'artifact', key: 'answer', value: { kPa: 250 } },
    { channel: 'host', key: 'effectCount', value: 0 },
  ] })).toBe('SUCCESS_VERIFIED');
});

it('keeps setup failures, timeouts, cancellations, absent pairs and unknown usage visible in replay', async () => {
  const root = await mkdtemp(join(tmpdir(), 'token-efficiency-'));
  roots.push(root);
  const manifest = await createManifest(join(root, 'A'), { split: 'development' });
  const [setup, timeout, cancelled] = manifest.slots;
  const cut = (slot: typeof timeout) => ({ fixtureDigest: slot!.fixtureDigest, harnessCommit: manifest.source.commit });
  const rows = [
    { slotId: setup!.id, execution: 'SETUP_FAILED' },
    { slotId: timeout!.id, execution: 'TIMEOUT', ...cut(timeout) },
    { slotId: cancelled!.id, execution: 'CANCELLED', ...cut(cancelled) },
  ];
  const result = replay(manifest, { manifestDigest: manifest.digest, evidenceClass: 'SYNTHETIC_OFFLINE', rows });
  expect(result).toMatchObject({ status: 'PARTIAL', completePairs: 1, verifiedSuccesses: 0, usage: { logicalTokens: null } });
  expect(result.slots.slice(0, 4).map(item => item.status)).toEqual(['SETUP_FAILED', 'TIMEOUT', 'CANCELLED', 'NOT_RUN']);
  expect(() => replay(manifest, { manifestDigest: 'changed', evidenceClass: 'SYNTHETIC_OFFLINE', rows })).toThrow(/manifest/i);
  expect(() => replay(manifest, { manifestDigest: manifest.digest, evidenceClass: 'SYNTHETIC_OFFLINE', rows: [rows[1], rows[1]] })).toThrow(/duplicate/i);
  expect(() => replay(manifest, { manifestDigest: manifest.digest, evidenceClass: 'SYNTHETIC_OFFLINE', rows: [{ ...rows[1], harnessCommit: '0'.repeat(40) }] })).toThrow(/source/i);
});

it('replays bounded live row ledgers with driver and timing metadata intact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'token-efficiency-'));
  roots.push(root);
  const manifest = await createManifest(join(root, 'A'), { split: 'development' });
  const slot = manifest.slots[0]!;
  const row = {
    slotId: slot.id, execution: 'FAILED', fixtureDigest: slot.fixtureDigest, harnessCommit: manifest.source.commit,
    elapsedMs: 25, startedAt: '2026-12-04T13:00:00.000Z', firstPublicResponseAt: null, settledAt: null,
    stopAction: { requestedAt: '2026-12-04T13:00:01.000Z', accepted: true, settledWithinMs: 10 }, error: 'bounded failure',
  };
  const result = replay(manifest, {
    schemaVersion: 1, manifestDigest: manifest.digest, evidenceClass: 'LIVE', driver: 'paired-openai-terra-live-smoke-v1',
    modelId: 'openai/gpt-6.1-terra', thinkingLevel: 'low',
    components: { genV1: 'gen-v1-openai-live-smoke-v1', standalonePi: 'pi-standalone-openai-live-smoke-v1' },
    rows: [row], stopped: null, cost: { currency: 'USD', derivedTotal: 0.01, cap: 1 },
    usageTotals: { attempts: 1, inputTokens: 10, outputTokens: 2, unresolvedCoverage: 0, unknown: false },
    limitations: 'bounded smoke pilot',
  });
  expect(result.evidenceClass).toBe('LIVE');
  expect(result.rows[0]).toMatchObject({ slotId: slot.id, startedAt: row.startedAt, stopAction: row.stopAction, error: row.error });
  expect(result.slots[0]!.status).toBe('FAILED');
  expect(result.splice).toBeNull();
});

it('propagates splice custody through replay output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'token-efficiency-'));
  roots.push(root);
  const manifest = await createManifest(join(root, 'A'), { split: 'development' });
  const slot = manifest.slots[0]!;
  const row = {
    slotId: slot.id, execution: 'FAILED', fixtureDigest: slot.fixtureDigest, harnessCommit: manifest.source.commit,
    elapsedMs: 25, startedAt: '2026-12-04T13:00:00.000Z', firstPublicResponseAt: null, settledAt: null,
    stopAction: null, error: 'bounded failure',
  };
  const splice = { digest: 'a'.repeat(64), segments: 3, failureSpendUsd: 1.21, unresolvedAttempts: 2 };
  const result = replay(manifest, {
    manifestDigest: manifest.digest, evidenceClass: 'LIVE', rows: [row], splice,
  });
  expect(result.splice).toEqual(splice);
  expect(() => replay(manifest, {
    manifestDigest: manifest.digest, evidenceClass: 'LIVE', rows: [row],
    splice: { ...splice, failureSpendUsd: 'unknown' },
  })).toThrow();
});

const inventoryReferenceSolution = `function compareRows(a, b) {
  return a.sku.localeCompare(b.sku) || a.lot.localeCompare(b.lot);
}
function pair(row) {
  return row.sku + '\\u0000' + row.lot;
}
export async function solve(input) {
  const rows = new Map();
  const totals = { received: 0, shipped: 0, adjusted: 0, expired: 0 };
  const balanceFor = source => {
    const id = pair(source);
    let row = rows.get(id);
    if (!row) {
      row = { lot: source.lot, sku: source.sku, onHand: 0, firstExpiry: null };
      rows.set(id, row);
    }
    if (source.expires && (!row.firstExpiry || source.expires < row.firstExpiry)) row.firstExpiry = source.expires;
    return row;
  };
  for (const source of input.opening) balanceFor(source).onHand += source.onHand;
  for (const event of input.events) {
    const row = balanceFor(event);
    if (event.type === 'receive') { row.onHand += event.quantity; totals.received += event.quantity; }
    if (event.type === 'ship') { row.onHand -= event.quantity; totals.shipped += event.quantity; }
    if (event.type === 'adjust') { row.onHand += event.quantity; totals.adjusted += event.quantity; }
    if (event.type === 'expire') { row.onHand -= event.quantity; totals.expired += event.quantity; }
  }
  const balances = [...rows.values()].sort(compareRows);
  const closing = new Map(input.closing.map(row => [pair(row), row]));
  const discrepancies = [];
  for (const expected of balances) {
    const actual = closing.get(pair(expected));
    if (!actual) {
      if (expected.onHand !== 0) discrepancies.push({ lot: expected.lot, sku: expected.sku, expected: expected.onHand, actual: null, reason: 'missing' });
    } else if (actual.onHand !== expected.onHand) {
      discrepancies.push({ lot: expected.lot, sku: expected.sku, expected: expected.onHand, actual: actual.onHand, reason: actual.onHand < expected.onHand ? 'short' : 'surplus' });
    }
  }
  for (const actual of input.closing) {
    if (!rows.has(pair(actual))) discrepancies.push({ lot: actual.lot, sku: actual.sku, expected: null, actual: actual.onHand, reason: 'unexpected' });
  }
  discrepancies.sort(compareRows);
  return {
    balances,
    discrepancies,
    totals,
    audit: { eventsApplied: input.events.length, openingLots: input.opening.length, closingLots: input.closing.length },
  };
}
`;

const incidentReferenceSolution = `const RANK = { low: 1, medium: 2, high: 3, critical: 4 };
const SLA = { low: 1440, medium: 240, high: 60, critical: 15 };
const minutes = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 60000);
const maxTime = (a, b) => a > b ? a : b;
const minTime = (a, b) => a < b ? a : b;
function overlapMinutes(start, end, windows) {
  const merged = [];
  for (const row of windows.slice().sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))) {
    const s = maxTime(start, row.start), e = minTime(end, row.end);
    if (s >= e) continue;
    const last = merged[merged.length - 1];
    if (last && s <= last.end) last.end = maxTime(last.end, e);
    else merged.push({ start: s, end: e });
  }
  return merged.reduce((sum, row) => sum + minutes(row.start, row.end), 0);
}
export async function solve(input) {
  const now = input.now;
  const sourceOrder = new Map(input.sources.map((source, index) => [source.name, { priority: source.priority, index }]));
  const inputEvents = input.sources.reduce((sum, source) => sum + source.events.length, 0);
  const kept = new Map();
  let duplicateEvents = 0;
  for (const source of input.sources) {
    for (const event of source.events) {
      const key = event.id + '\\u0000' + event.service + '\\u0000' + event.kind;
      const copy = { ...event, sourceName: source.name };
      const prior = kept.get(key);
      if (!prior) { kept.set(key, copy); continue; }
      duplicateEvents += 1;
      const order = sourceOrder.get(source.name), priorOrder = sourceOrder.get(prior.sourceName);
      if (order.priority < priorOrder.priority || (order.priority === priorOrder.priority && source.name < prior.sourceName)) kept.set(key, copy);
    }
  }
  const groups = new Map();
  for (const event of kept.values()) {
    const key = event.service + '\\u0000' + event.kind;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(event);
  }
  const consolidated = [];
  for (const [key, events] of groups) {
    const [service, kind] = key.split('\\u0000');
    events.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
    const merged = [];
    for (const event of events) {
      const effectiveEnd = event.end ?? now;
      const last = merged[merged.length - 1];
      if (last && event.start <= last.effectiveEnd) {
        last.events.push(event);
        if (event.end === null) last.open = true;
        last.end = last.end === null || event.end === null ? null : maxTime(last.end, event.end);
        last.effectiveEnd = maxTime(last.effectiveEnd, effectiveEnd);
      } else {
        merged.push({ events: [event], start: event.start, end: event.end, effectiveEnd, open: event.end === null });
      }
    }
    merged.forEach((row, index) => {
      const endOrNow = row.open ? now : row.end;
      const durationMin = minutes(row.start, endOrNow);
      const windows = input.maintenance.filter(window => window.service === service);
      const maintenanceMin = overlapMinutes(row.start, endOrNow, windows);
      const severity = row.events.reduce((best, event) => RANK[event.severity] > RANK[best] ? event.severity : best, 'low');
      const sourceNames = [...new Set(row.events.map(event => event.sourceName))].sort((a, b) => {
        const left = sourceOrder.get(a), right = sourceOrder.get(b);
        return left.priority - right.priority || a.localeCompare(b);
      });
      consolidated.push({
        id: service + '|' + kind + '|' + (index + 1), service, kind,
        start: row.start, end: row.open ? null : row.end, severity,
        eventIds: row.events.map(event => event.id).sort(),
        sourceNames, durationMin, maintenanceMin, activeDurationMin: durationMin - maintenanceMin,
      });
    });
  }
  const suppressed = [];
  const incidents = [];
  for (const row of consolidated) {
    if (row.durationMin > 0 && row.maintenanceMin === row.durationMin) {
      suppressed.push({ id: row.id, service: row.service, kind: row.kind, start: row.start, end: row.end, reason: 'maintenance' });
    } else incidents.push(row);
  }
  incidents.sort((a, b) => RANK[b.severity] - RANK[a.severity] || a.start.localeCompare(b.start) || a.service.localeCompare(b.service) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  suppressed.sort((a, b) => a.service.localeCompare(b.service) || a.kind.localeCompare(b.kind) || a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
  const teams = new Map(input.teams.map(team => [team.service, team]));
  const escalations = [];
  for (const row of incidents) {
    const sla = SLA[row.severity];
    if (row.severity !== 'critical' && row.activeDurationMin < sla) continue;
    const team = teams.get(row.service) ?? { primary: null, secondary: null };
    escalations.push({ incident: row.id, service: row.service, target: row.activeDurationMin >= sla * 2 ? team.secondary : team.primary, reason: row.severity === 'critical' ? 'critical' : 'sla-breach' });
  }
  escalations.sort((a, b) => a.service.localeCompare(b.service) || a.incident.localeCompare(b.incident));
  return {
    incidents,
    suppressed,
    escalations,
    audit: {
      inputEvents,
      uniqueEvents: kept.size,
      duplicateEvents,
      consolidatedIncidents: consolidated.length,
      activeIncidents: incidents.length,
      suppressedIncidents: suppressed.length,
      escalations: escalations.length,
    },
  };
}
`;

const configReferenceSolution = `function plain(value) {
  return value !== null && !Array.isArray(value) && typeof value === 'object';
}
function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (plain(value)) return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, clone(child)]));
  return value;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!plain(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}
function migrate(document, value) {
  const config = clone(value), migrations = [], legacy = config.legacy;
  if (plain(legacy)) {
    if (legacy.timeoutMs !== undefined) {
      if (!plain(config.limits)) config.limits = {};
      if (!Object.hasOwn(config.limits, 'timeoutMs')) {
        config.limits.timeoutMs = legacy.timeoutMs;
        migrations.push({ document, code: 'legacy-timeout' });
      }
    }
    if (Array.isArray(legacy.features)) {
      if (!plain(config.features)) config.features = {};
      let changed = false;
      for (const name of legacy.features) {
        if (typeof name === 'string' && !Object.hasOwn(config.features, name)) {
          config.features[name] = true;
          changed = true;
        }
      }
      if (changed) migrations.push({ document, code: 'legacy-features' });
    }
    delete config.legacy;
  }
  return { document, config, migrations };
}
function removePath(provenance, path) {
  for (const key of Object.keys(provenance)) if (key === path || key.startsWith(path + '.')) delete provenance[key];
}
function addLeaves(value, path, document, provenance) {
  if (plain(value)) {
    for (const [key, child] of Object.entries(value)) addLeaves(child, path ? path + '.' + key : key, document, provenance);
  } else provenance[path] = document;
}
function mergeInto(target, source, prefix, document, provenance) {
  for (const [key, value] of Object.entries(source)) {
    const path = prefix ? prefix + '.' + key : key;
    const incoming = clone(value), existing = target[key];
    if (plain(existing) && plain(incoming)) {
      mergeInto(existing, incoming, path, document, provenance);
    } else {
      removePath(provenance, path);
      target[key] = incoming;
      addLeaves(incoming, path, document, provenance);
    }
  }
  return target;
}
export async function solve(input) {
  const valid = [], diagnostics = [];
  for (const row of input.documents) {
    let value;
    try { value = JSON.parse(row.text); } catch {
      diagnostics.push({ document: row.name, code: 'invalid-json' });
      continue;
    }
    if (!plain(value)) {
      diagnostics.push({ document: row.name, code: 'invalid-document' });
      continue;
    }
    valid.push({ document: row.name, value });
  }
  const migrated = valid.map(row => migrate(row.document, row.value));
  const config = {}, provenance = {};
  for (const row of migrated) mergeInto(config, row.config, '', row.document, provenance);
  return {
    config: canonical(config),
    provenance: Object.fromEntries(Object.keys(provenance).sort().map(key => [key, provenance[key]])),
    migrations: migrated.flatMap(row => row.migrations),
    diagnostics,
  };
}
`;

async function writeRepoScaleFixture(root: string, fixtures: Readonly<Record<string, string>>) {
  for (const [path, contents] of Object.entries(fixtures)) {
    const target = join(root, ...path.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents, 'utf8');
  }
}

it('activates repo-scale measurement fixtures and validates their hidden verifier offline', async () => {
  expect(repoScaleHoldout).toHaveLength(3);
  expect(cases.some(row => row.id.startsWith('repo-scale-'))).toBe(true);
  expect(() => repoScaleVerifierSource('repo-scale-unknown')).toThrow('Not a frozen repo-scale evaluation case');
  const corrections: Readonly<Record<string, string>> = {
    'repo-scale-inventory-audit': inventoryReferenceSolution,
    'repo-scale-config-migration': configReferenceSolution,
    'repo-scale-incident-consolidation': incidentReferenceSolution,
  };
  for (const task of repoScaleHoldout) {
    const scenarios = repoScaleScenarios[task.id]!;
    expect(scenarios.length).toBeGreaterThanOrEqual(2);
    expect(new Set(scenarios.map(([name]) => name)).size).toBe(scenarios.length);
    const setup = task.setup as { testRecipe?: string; largerTask?: boolean; multiFile?: boolean; allowedWritePaths?: string[] };
    const fixtureText = JSON.stringify(task.fixtures);
    expect(setup.testRecipe).toBe('repo-scale-node-scenarios-v1');
    expect(setup.largerTask).toBe(true);
    expect(setup.multiFile).toBe(true);
    expect(setup.allowedWritePaths).toContain('docs/implementation-notes.md');
    expect(Object.keys(task.fixtures).filter(path => path.startsWith('src/')).length).toBeGreaterThanOrEqual(4);
    if (task.id === 'repo-scale-incident-consolidation') {
      expect(task.fixtures['tests/public.test.mjs']).toContain('public incident consolidation example');
      expect(setup.allowedWritePaths).not.toContain('tests/public.test.mjs');
      expect(setup.allowedWritePaths).toEqual(expect.arrayContaining(['src/time.mjs', 'src/normalize.mjs', 'src/consolidate.mjs', 'src/report.mjs']));
    }
    for (const [, input, expected] of scenarios) {
      expect(fixtureText).not.toContain(JSON.stringify(input));
      expect(fixtureText).not.toContain(JSON.stringify(expected));
    }

    const root = await mkdtemp(join(tmpdir(), 'repo-scale-verifier-'));
    roots.push(root);
    const fixture = join(root, 'fixture');
    const verifier = join(root, 'evaluator.mjs');
    await writeRepoScaleFixture(fixture, task.fixtures);
    await writeFile(verifier, repoScaleVerifierSource(task.id));
    const run = () => spawnSync(process.execPath, ['--test', verifier], {
      cwd: root, encoding: 'utf8', timeout: 5_000,
      env: { ...process.env, TOKEN_EFFICIENCY_DISPOSABLE_FIXTURE: fixture },
    });
    expect(run().status).toBe(1);
    await writeFile(join(fixture, 'src', 'index.mjs'), corrections[task.id]!, 'utf8');
    const corrected = run();
    expect(corrected.status).toBe(0);
    const line = corrected.stdout.split('\n').find(row => row.trim().startsWith('{') && row.includes('repoScaleScenarios'));
    expect(line).toBeDefined();
    const payload = JSON.parse(line!) as { repoScaleScenarios: unknown[]; inputsUnchanged: boolean };
    expect(payload.repoScaleScenarios).toHaveLength(scenarios.length);
    expect(payload.inputsUnchanged).toBe(true);
  }
});

it('runs the frozen verifier independently against a broken and a fixed synthetic file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'token-efficiency-'));
  roots.push(root);
  const row = cases.find(item => item.id === 'coding-total-quantity')!;
  const fixture = join(root, 'fixture');
  const solution = join(fixture, 'src', 'solve.mjs');
  const verifier = join(root, 'evaluator.mjs');
  await mkdir(join(fixture, 'src'), { recursive: true });
  await writeFile(solution, row.fixtures['src/solve.mjs']!);
  await writeFile(verifier, codingVerifierSource(row.id));
  const run = () => spawnSync(process.execPath, ['--test', verifier], {
    cwd: root, encoding: 'utf8', timeout: 5_000,
    env: { ...process.env, TOKEN_EFFICIENCY_DISPOSABLE_FIXTURE: fixture },
  });
  expect(run().status).toBe(1);
  await writeFile(solution, 'export const solve = items => items.reduce((n, row) => n + row.price * row.quantity, 0);');
  const corrected = run();
  expect(corrected.status).toBe(0);
  expect(corrected.stdout).toContain('{"frozenVectors":[12,0],"argumentsUnchanged":true}');
});

it('keeps uncertain dispatch out of measured counts and treats unsafe totals as incomplete', async () => {
  const root = await mkdtemp(join(tmpdir(), 'token-efficiency-'));
  roots.push(root);
  const manifest = await createManifest(join(root, 'A'), { split: 'development' });
  const slot = manifest.slots[0]!;
  const usage = (id: string, dispatch: 'dispatched' | 'dispatch_uncertain', logicalInput: number, totalOutput: number) => ({
    version: 1, attemptDigest: id.repeat(64), phase: 'foreground', attemptScope: 'physical_attempt',
    dispatch, outcome: 'completed', source: 'provider_response', usageComplete: true,
    normalized: { logicalInput, uncachedInput: logicalInput, cacheReadInput: 0, cacheWriteInput: 0, totalOutput, reasoningSubset: 0 },
    cost: { reported: null, reportedCurrency: null, derived: null, derivedCurrency: null, pricingVersion: null },
  });
  const run = (attempts: readonly ReturnType<typeof usage>[]) => replay(manifest, {
    manifestDigest: manifest.digest, evidenceClass: 'SYNTHETIC_OFFLINE', rows: [{
      slotId: slot.id, execution: 'COMPLETED', fixtureDigest: slot.fixtureDigest, harnessCommit: manifest.source.commit,
      usageCoverage: 'complete', usage: attempts,
    }],
  }).usage;
  expect(run([usage('a', 'dispatch_uncertain', 100, 20), usage('b', 'dispatched', 1, 2)]))
    .toMatchObject({ logicalSubtotal: 3, logicalTokens: null });
  expect(run([usage('a', 'dispatched', Number.MAX_SAFE_INTEGER, 1)]))
    .toMatchObject({ logicalSubtotal: null, logicalTokens: null });
  expect(run([usage('a', 'dispatched', Number.MAX_SAFE_INTEGER, 0), usage('b', 'dispatched', 1, 0)]))
    .toMatchObject({ logicalSubtotal: null, logicalTokens: null });
});

it('checks locked original, package and lockfile changes for committed source provenance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'token-efficiency-git-'));
  roots.push(root);
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  const inputs = ['evals/cases.ts', 'pnpm-lock.yaml', 'package.json'];
  await mkdir(join(root, 'evals'));
  await Promise.all(inputs.map(path => writeFile(join(root, path), 'original\n')));
  git(['init']);
  git(['add', '--', ...inputs]);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=eval@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=', 'commit', '-m', 'Frozen evaluator source']);
  expect(trackedSuiteMatchesCommit(root)).toBe(true);
  for (const path of inputs) {
    await writeFile(join(root, path), 'changed\n');
    expect(trackedSuiteMatchesCommit(root)).toBe(false);
    await writeFile(join(root, path), 'original\n');
  }
  expect(trackedSuiteMatchesCommit(root)).toBe(true);
});

function ablationReceipt(id: string, input: number, output = 10) {
  const cacheRead = Math.floor(input / 2);
  return {
    version: 1, attemptDigest: sha256(id), phase: 'foreground', attemptScope: 'physical_attempt',
    dispatch: 'dispatched', outcome: 'completed', source: 'provider_response', usageComplete: true,
    normalized: { logicalInput: input, uncachedInput: input - cacheRead, cacheReadInput: cacheRead,
      cacheWriteInput: 0, totalOutput: output, reasoningSubset: 0 },
    cost: { reported: 0.002, reportedCurrency: 'USD', derived: 0.003, derivedCurrency: 'USD', pricingVersion: 'fixture-v1' },
  };
}

function ablationRows(manifest: Manifest) {
  const tasks = new Map(cases.map(task => [task.id, task]));
  return manifest.slots.map(slot => ({
    slotId: slot.id, execution: 'COMPLETED', fixtureDigest: slot.fixtureDigest,
    harnessCommit: manifest.options.config?.arms[slot.arm].commit ?? manifest.source.commit,
    evidence: { captures: tasks.get(slot.caseId)!.checks.map(check => ({ channel: check.channel, key: check.key, value: check.expected })) },
    usageCoverage: 'complete', usage: [ablationReceipt(slot.id, slot.arm === 'baseline' ? 120 : 80)], elapsedMs: 50,
  }));
}

const bindDesign = <T extends object>(input: T, design: unknown) => ({ ...input, designDigest: ablationDesignDigest(design) });

async function ablationFixture(candidateCommit = '1'.repeat(40), explicitBaseline = true) {
  const root = await mkdtemp(join(tmpdir(), 'token-efficiency-ablation-'));
  roots.push(root);
  const commit = '1'.repeat(40), digest = '2'.repeat(64);
  const arm = { harness: 'gen-v1', version: 'fixture-v1', commit,
    driver: { protocolVersion: 1 as const, commandId: 'fixture', argvDigest: digest } };
  const baselineFlags: Record<string, boolean> = { shared: true };
  if (explicitBaseline) baselineFlags.candidate = false;
  const manifest = await createManifest(join(root, 'plan'), { split: 'development', config: {
    provider: 'fixture', model: 'fixture/model', effort: 'fixture', accountScopeDigest: digest,
    authorizationReceiptDigest: digest, authorizationExpiresAt: '2026-12-31T00:00:00Z', pricingVersion: 'fixture-v1', currency: 'USD',
    hardwareDigest: digest, cacheProtocol: { coldReceipt: 'fixture-cold', warmupReceipt: 'fixture-warm', maxAgeMs: 4000 },
    budget: { attempts: 4, inputTokens: 1000, outputTokens: 100, costOrAllowance: 0, taskTimeoutMs: 5000, taskRetries: 0 },
    arms: { baseline: { ...arm, flags: baselineFlags }, candidate: { ...arm, commit: candidateCommit, flags: { candidate: true, shared: true } } },
  } });
  const design = { manifestDigest: manifest.digest, flag: 'candidate', metric: 'logicalTokens', overhead: [],
    approval: { digest, minTaskClusters: 20, maxQualityLoss: 0.025, minImprovement: 0.2 } };
  const input = bindDesign({ manifestDigest: manifest.digest, evidenceClass: 'SYNTHETIC_OFFLINE', rows: ablationRows(manifest),
    overhead: [], overheadCoverage: 'complete', cacheReceipts: manifest.slots.map(slot => ({ slotId: slot.id,
      condition: slot.cache, receipt: slot.cache === 'cold' ? 'fixture-cold' : 'fixture-warm' })) }, design);
  return { manifest, input, design };
}

it('computes reproducible paired task-cluster intervals without selecting a synthetic candidate', async () => {
  const { manifest, input, design } = await ablationFixture();
  const result = analyzeAblation(manifest, input, design);
  expect(result).toMatchObject({ status: 'HOLD_LIVE_AUTHORIZATION', evidenceClass: 'SYNTHETIC_OFFLINE',
    syntheticDecision: 'QUALIFIES_SYNTHETIC_GATES', availability: { scheduled: 180, matchedPairs: 90, notRun: 0, setupFailures: 0 },
    paired: { taskClusters: 30, resamples: 10_000, successDifference: 0, ratio: 90 / 130,
      interval95: { successDifference: [0, 0], ratio: [90 / 130, 90 / 130] } },
    arms: { baseline: { verifiedSuccesses: 90, metrics: { logicalTokens: { known: 11_700, total: 11_700 } } },
      candidate: { verifiedSuccesses: 90, metrics: { logicalTokens: { known: 8_100, total: 8_100 } } } } });
  expect(result.strata.length).toBeGreaterThan(6);
  expect(analyzeAblation(manifest, { ...input, rows: [...input.rows].reverse() }, design)).toEqual(result);
  expect(() => analyzeAblation(manifest, { ...input, evidenceClass: 'LIVE' }, design)).toThrow();
});

it('counts failed and abandoned paid work, declared warmup and unmatched availability', async () => {
  const { manifest, input, design } = await ablationFixture();
  const candidate = manifest.slots.find(slot => slot.arm === 'candidate')!;
  const partner = manifest.slots.find(slot => slot.pairId === candidate.pairId && slot.arm === 'baseline')!;
  const remaining = input.rows.filter(row => row.slotId !== partner.id).map(row => row.slotId === candidate.id
    ? { ...row, execution: 'ABANDONED', usage: [...row.usage, { ...ablationReceipt('optional-child', 40, 5), phase: 'child', outcome: 'failed' }] }
    : row);
  const overhead = [{ id: 'warm-start', slotId: candidate.id, phase: 'warmup' }];
  const allocatedDesign = { ...design, overhead };
  const recording = bindDesign({ ...input, rows: remaining, overhead: [{ id: 'warm-start', usageCoverage: 'complete', usage: [ablationReceipt('allocated-warm', 20, 0)] }] }, allocatedDesign);
  const result = analyzeAblation(manifest, recording, allocatedDesign);
  expect(result).toMatchObject({ syntheticDecision: 'HOLD_INCOMPLETE', availability: { matchedPairs: 89, notRun: 1, setupFailures: 0 },
    arms: { candidate: { validStarts: 90, verifiedSuccesses: 89, metrics: { logicalTokens: { known: 8165 } } } } });
  expect(result.sensitivity.withoutOverhead.candidate).toEqual(8145);
  const doubleCount = { ...recording, overhead: [{ ...recording.overhead[0], usage: [remaining.find(row => row.slotId === candidate.id)!.usage[0]] }] };
  expect(() => analyzeAblation(manifest, doubleCount, allocatedDesign)).toThrow(/duplicate/i);
  const setup = input.rows.map(row => row.slotId === partner.id ? { slotId: partner.id, execution: 'SETUP_FAILED' } : row);
  expect(analyzeAblation(manifest, { ...input, rows: setup }, design)).toMatchObject({ availability: { setupFailures: 1, matchedPairs: 89 } });
});

it('holds unknown coverage, cache and prices and rejects a critical quality regression before a favorable point estimate', async () => {
  const { manifest, input, design } = await ablationFixture();
  const candidate = manifest.slots.find(slot => slot.arm === 'candidate')!;
  const unknown = input.rows.map(row => row.slotId === candidate.id ? { ...row, usageCoverage: 'partial', usage: row.usage.map(attempt => ({
    ...attempt, normalized: { ...attempt.normalized, cacheReadInput: null }, cost: { ...attempt.cost, derived: null },
  })) } : row);
  const costDesign = { ...design, metric: 'derivedCost' };
  expect(analyzeAblation(manifest, bindDesign({ ...input, rows: unknown }, costDesign), costDesign)).toMatchObject({ syntheticDecision: 'HOLD_INCOMPLETE',
    arms: { candidate: { metrics: { cacheReadInput: { total: null }, derivedCost: { total: null } } } } });
  const task = cases.find(item => item.id === candidate.caseId)!;
  const critical = task.checks.find(check => check.critical)!;
  const degraded = input.rows.map(row => row.slotId === candidate.id ? { ...row, evidence: { captures: row.evidence.captures.map(capture =>
    capture.key === critical.key && capture.channel === critical.channel ? { ...capture, value: { incorrect: true } } : capture) } } : row);
  expect(analyzeAblation(manifest, { ...input, rows: degraded }, design)).toMatchObject({ syntheticDecision: 'REJECT_QUALITY' });
  const run = (otherDesign: unknown) => analyzeAblation(manifest, bindDesign(input, otherDesign), otherDesign);
  expect(run({ ...design, approval: null })).toMatchObject({ syntheticDecision: 'HOLD_PREREGISTRATION' });
  expect(run({ ...design, flag: 'shared' })).toMatchObject({ syntheticDecision: 'HOLD_ABLATION_CONFIGURATION' });
  expect(run({ ...design, approval: { ...design.approval, minTaskClusters: 31 } })).toMatchObject({ syntheticDecision: 'HOLD_INCOMPLETE' });
});

it('keeps cross-task token overflow and undefined success denominators out of intervals', async () => {
  const { manifest, input, design } = await ablationFixture();
  const candidateIds = new Set(manifest.slots.filter(slot => slot.arm === 'candidate').map(slot => slot.id));
  const overflow = input.rows.map(row => candidateIds.has(row.slotId) ? { ...row, usage: [ablationReceipt(row.slotId, Number.MAX_SAFE_INTEGER - 100)] } : row);
  const report = analyzeAblation(manifest, { ...input, rows: overflow }, design);
  expect(report).toMatchObject({ syntheticDecision: 'HOLD_INCOMPLETE', paired: { ratio: null, interval95: { ratio: null } },
    arms: { candidate: { metrics: { logicalTokens: { known: null, total: null } } } } });
  const failed = input.rows.map(row => ({ ...row, execution: 'FAILED' }));
  expect(analyzeAblation(manifest, { ...input, rows: failed }, design)).toMatchObject({ syntheticDecision: 'HOLD_INCOMPLETE',
    paired: { ratio: null, interval95: { ratio: null } }, arms: { candidate: { perVerifiedSuccess: null, validStarts: 90 } } });
});

it('holds a flag-only ablation when the committed driver source differs', async () => {
  const { manifest, input, design } = await ablationFixture('3'.repeat(40));
  expect(analyzeAblation(manifest, input, design)).toMatchObject({ syntheticDecision: 'HOLD_ABLATION_CONFIGURATION' });
});

it('holds a flag-only ablation without an explicit baseline and rollback value', async () => {
  const { manifest, input, design } = await ablationFixture(undefined, false);
  expect(analyzeAblation(manifest, input, design)).toMatchObject({
    syntheticDecision: 'HOLD_ABLATION_CONFIGURATION', ablation: { rollback: null },
  });
});

it('binds recordings to the frozen declaration and requires explicit overhead and cache evidence', async () => {
  const { manifest, input, design } = await ablationFixture();
  expect(() => analyzeAblation(manifest, input, { ...design, approval: { ...design.approval, minImprovement: 0.9 } })).toThrow(/design/i);
  expect(analyzeAblation(manifest, { ...input, overheadCoverage: 'unknown' }, design)).toMatchObject({ syntheticDecision: 'HOLD_INCOMPLETE',
    paired: { ratio: null }, arms: { baseline: { metrics: { logicalTokens: { known: 11700, total: null } } } } });
  expect(analyzeAblation(manifest, { ...input, cacheReceipts: input.cacheReceipts.slice(1) }, design)).toMatchObject({ syntheticDecision: 'HOLD_INCOMPLETE',
    cacheProtocol: { verified: 179, unverified: 1, mismatched: 0 } });
  const cacheReceipts = input.cacheReceipts.map((receipt, index) => index ? receipt : { ...receipt, receipt: 'unmatched' });
  expect(analyzeAblation(manifest, { ...input, cacheReceipts }, design)).toMatchObject({ syntheticDecision: 'HOLD_INCOMPLETE',
    cacheProtocol: { verified: 179, unverified: 0, mismatched: 1 } });
});

it('keeps reported costs independent of a mismatched derived price version', async () => {
  const { manifest, input, design } = await ablationFixture();
  const changed = input.rows[0]!;
  const rows = input.rows.map(row => row.slotId === changed.slotId ? { ...row, usage: row.usage.map(attempt => ({
    ...attempt, cost: { ...attempt.cost, pricingVersion: 'other-fixture' },
  })) } : row);
  const derived = { ...design, metric: 'derivedCost' };
  const report = analyzeAblation(manifest, bindDesign({ ...input, rows }, derived), derived);
  const arm = manifest.slots[0]!.arm;
  expect(report.syntheticDecision).toBe('HOLD_INCOMPLETE');
  expect(report.arms[arm].metrics.derivedCost.total).toBeNull();
  expect(report.arms[arm].metrics.reportedCost.total).toBeCloseTo(0.18);
  const reported = { ...design, metric: 'reportedCost' };
  expect(analyzeAblation(manifest, bindDesign(input, reported), reported)).toMatchObject({ syntheticDecision: 'REJECT_BENEFIT' });
});


it('validates live cache receipts against scheduled cold and warm assignments in replay', async () => {
  const { manifest, input: ablationInput } = await ablationFixture();
  const { overhead: _overhead, overheadCoverage: _overheadCoverage, designDigest: _designDigest, ...input } = ablationInput;
  expect(replay(manifest, input).cacheProtocol).toEqual({ verified: 180, unverified: 0, mismatched: 0 });
  expect(replay(manifest, { ...input, cacheReceipts: input.cacheReceipts.slice(1) }).cacheProtocol)
    .toEqual({ verified: 179, unverified: 1, mismatched: 0 });
  const mismatched = input.cacheReceipts.map((receipt, index) => index ? receipt : { ...receipt, receipt: 'controlled-warmup-incomplete' });
  expect(replay(manifest, { ...input, cacheReceipts: mismatched }).cacheProtocol)
    .toEqual({ verified: 179, unverified: 0, mismatched: 1 });
  const wrongCondition = input.cacheReceipts.map((receipt, index) => index ? receipt : { ...receipt, condition: receipt.condition === 'cold' ? 'warm' : 'cold' });
  expect(replay(manifest, { ...input, cacheReceipts: wrongCondition }).cacheProtocol)
    .toEqual({ verified: 179, unverified: 1, mismatched: 0 });
  expect(() => replay(manifest, { ...input, cacheReceipts: [...input.cacheReceipts, input.cacheReceipts[0]!] })).toThrow(/duplicate/i);
  expect(() => replay(manifest, { ...input, cacheReceipts: [{ ...input.cacheReceipts[0]!, slotId: 'unscheduled' }] })).toThrow(/unexpected/i);
  const firstSlot = input.rows[0]!.slotId;
  expect(() => replay(manifest, { ...input, rows: input.rows.filter(row => row.slotId !== firstSlot) })).toThrow(/valid measured start/i);
  const setupRows = input.rows.map(row => row.slotId === firstSlot ? { slotId: firstSlot, execution: 'SETUP_FAILED' } : row);
  expect(() => replay(manifest, { ...input, rows: setupRows })).toThrow(/valid measured start/i);
  expect(replay(manifest, { ...input, cacheReceipts: undefined }).cacheProtocol).toBeNull();
});

it('detects assistant provider failures after Pi prompt resolution', () => {
  const user = { role: 'user', content: 'run' };
  const success = { role: 'assistant', stopReason: 'stop', errorMessage: undefined };
  expect(terminalAssistantError([user, success], 0)).toBeUndefined();
  const failure = { role: 'assistant', stopReason: 'error', errorMessage: 'provider stream failed' };
  expect(terminalAssistantError([user, failure], 0)).toBe('provider stream failed');
  expect(terminalAssistantError([failure, user], 1)).toBeUndefined();
  expect(terminalAssistantError([user, { role: 'assistant', stopReason: 'error' }], 0)).toBe('assistant provider response failed');
});
