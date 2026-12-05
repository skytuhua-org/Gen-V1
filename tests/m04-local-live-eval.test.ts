import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { classifyLiveCall, liteRtUsage, preflightEndpoint, stripFence, summarizeLiveCallFailures } from '../scripts/m04-local-live-eval.ts';

const pilot = JSON.parse(readFileSync('docs/implementation/v6/M04/live-local-pilot-2026-11-30.json', 'utf8')) as {
  liveCallCount: number;
  approval: { spendUsd: number; budgetCalls: number };
  rawCalls: Array<{ inputId: string; httpStatus: number | null; normalizedText: string; usageMetadata: unknown; error: string | null }>;
  auxiliaryRequestRecords: Array<{ settled: boolean; modelRequest: { usage: { cost: number | null } } }>;
  decisionTable: Array<{ adoptAssistedOutput: boolean }>;
  activation: Record<string, boolean>;
  usageCorrection: { rawRecordsUnchanged: boolean };
  gemmaPilotDiagnosis: { rawEvidence: string; hypothesis: string; timeoutChanged: boolean };
  qwenCallClassification: Record<string, number>;
};

it('treats zero or implausible LiteRT-LM counters as unknown, not measured', () => {
  expect(liteRtUsage({ promptTokenCount: 0, candidatesTokenCount: 1 }, '{"candidateIds":[]}')).toEqual({ inputTokens: null, outputTokens: null });
  expect(liteRtUsage({ promptTokenCount: 120, candidatesTokenCount: 1 }, 'a longer summary of the source prefix')).toEqual({ inputTokens: null, outputTokens: null });
  expect(liteRtUsage(undefined, 'x')).toEqual({ inputTokens: null, outputTokens: null });
  expect(liteRtUsage({ promptTokenCount: 120, candidatesTokenCount: 14 }, 'a longer summary of the source prefix')).toEqual({ inputTokens: 120, outputTokens: 14 });
});

it('strips only a whole markdown fence and discloses the normalization', () => {
  expect(stripFence('```json\n{"a":1}\n```')).toEqual({ text: '{"a":1}', normalization: 'markdown-fence-stripped' });
  expect(stripFence(' {"a":1} ')).toEqual({ text: '{"a":1}', normalization: 'none' });
  expect(stripFence('prefix ```json\n{}\n```')).toEqual({ text: 'prefix ```json\n{}\n```', normalization: 'none' });
});

it('keeps the committed free local pilot evidence advisory, accounted and zero-cost', () => {
  expect(pilot.rawCalls).toHaveLength(pilot.liveCallCount);
  expect(pilot.auxiliaryRequestRecords).toHaveLength(pilot.liveCallCount);
  expect(pilot.liveCallCount).toBeLessThanOrEqual(pilot.approval.budgetCalls);
  expect(pilot.approval.spendUsd).toBe(0);
  expect(pilot.auxiliaryRequestRecords.every(record => record.settled && record.modelRequest.usage.cost === 0)).toBe(true);
  expect(pilot.decisionTable.every(row => row.adoptAssistedOutput === false)).toBe(true);
  expect(pilot.activation).toEqual({ pruningActivated: false, nativeCompactionApplied: false, hostFlagsEnabled: false });
  expect(pilot.rawCalls.every(call => JSON.stringify(call.usageMetadata) === '{"promptTokenCount":0,"candidatesTokenCount":1,"totalTokenCount":1}')).toBe(true);
  expect(pilot.usageCorrection.rawRecordsUnchanged).toBe(true);
});

it('records the gemma3-1b failure as unrecovered negative evidence, not success', () => {
  expect(pilot.gemmaPilotDiagnosis.rawEvidence).toMatch(/^UNRECOVERABLE/);
  expect(pilot.gemmaPilotDiagnosis.hypothesis).toMatch(/^UNVERIFIED/);
  expect(pilot.gemmaPilotDiagnosis.timeoutChanged).toBe(false);
});

it('classifies each local call failure deterministically from its recorded bytes', () => {
  const base = { inputId: 'shadow:x:1', httpStatus: 200, error: null, normalizedText: '{"candidateIds":["a"],"estimatedSavingsBytes":3}' };
  expect(classifyLiveCall(base)).toBe('OK');
  expect(classifyLiveCall({ ...base, aborted: true, httpStatus: null, error: 'This operation was aborted' })).toBe('ABORTED_BY_HOST_TIMEOUT_OR_CANCEL');
  expect(classifyLiveCall({ ...base, httpStatus: null, error: 'fetch failed' })).toBe('ENDPOINT_UNREACHABLE');
  expect(classifyLiveCall({ ...base, httpStatus: 500, error: 'LiteRT-LM HTTP 500' })).toBe('HTTP_ERROR');
  expect(classifyLiveCall({ ...base, normalizedText: 'Sure! Here are the ids: a' })).toBe('OUTPUT_NOT_JSON_OBJECT');
  expect(classifyLiveCall({ ...base, normalizedText: '["a"]' })).toBe('OUTPUT_NOT_JSON_OBJECT');
  expect(classifyLiveCall({ ...base, normalizedText: '{"candidateIds":["a"],"estimatedSavingsBytes":"3"}' })).toBe('OUTPUT_SCHEMA_INVALID');
  expect(classifyLiveCall({ ...base, inputId: 'precompute:p', normalizedText: '{"summary":"kept ALPHA-17"}' })).toBe('OK');
  expect(classifyLiveCall({ ...base, inputId: 'precompute:p', normalizedText: '{"summary":"  "}' })).toBe('OUTPUT_SCHEMA_INVALID');
});

it('refuses to start a pilot when no local server answers', async () => {
  const refused = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
  await expect(preflightEndpoint('http://localhost:9/x', refused)).rejects.toThrow(/no pilot calls were made/);
  const failing = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  await expect(preflightEndpoint('http://localhost:9/x', failing)).rejects.toThrow(/HTTP 404; no pilot calls were made/);
  const ok = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
  await expect(preflightEndpoint('http://localhost:9/x', ok)).resolves.toMatchObject({ httpStatus: 200 });
});

it('reclassifies the committed qwen2.5-1.5b raw calls without changing them', () => {
  const counts = summarizeLiveCallFailures(pilot.rawCalls);
  expect(Object.values(counts).reduce((sum, value) => sum + value, 0)).toBe(pilot.liveCallCount);
  expect(counts).toEqual(pilot.qwenCallClassification);
});
