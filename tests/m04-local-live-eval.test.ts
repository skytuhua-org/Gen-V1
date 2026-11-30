import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { liteRtUsage, stripFence } from '../scripts/m04-local-live-eval.ts';

const pilot = JSON.parse(readFileSync('docs/implementation/v6/M04/live-local-pilot-2026-11-30.json', 'utf8')) as {
  liveCallCount: number;
  approval: { spendUsd: number; budgetCalls: number };
  rawCalls: Array<{ usageMetadata: unknown; error: string | null }>;
  auxiliaryRequestRecords: Array<{ settled: boolean; modelRequest: { usage: { cost: number | null } } }>;
  decisionTable: Array<{ adoptAssistedOutput: boolean }>;
  activation: Record<string, boolean>;
  usageCorrection: { rawRecordsUnchanged: boolean };
  gemmaPilotDiagnosis: { rawEvidence: string; hypothesis: string; timeoutChanged: boolean };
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
