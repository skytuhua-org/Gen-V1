import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { bundleStatus, implementationEvidenceV3Schema, validateImplementationEvidence } from '../packages/contracts/implementation-evidence.ts';

const bundlePath = 'docs/implementation/v3/M04-verification.json';
const bundle = implementationEvidenceV3Schema.parse(JSON.parse(readFileSync(bundlePath, 'utf8')));

it('keeps the M04 verification bundle valid against the shared evidence schema', () => {
  expect(validateImplementationEvidence(bundle)).toEqual([]);
  expect(bundle.reviewerApproval).toBe(false);
  expect(bundleStatus(bundle.phases)).not.toBe('PASS');
});

it('keeps every M04 host flag disabled', () => {
  expect(bundle.flags).toEqual(['context.compilerV1', 'tools.deferredV1', 'context.lossAwareCompactionV1', 'context.precomputeExperimentV1'].map(key => ({ key, enabled: false })));
});

it('binds every committed bounded log to its recorded digest', () => {
  const commands = bundle.phases.flatMap(phase => phase.commands);
  expect(commands.length).toBeGreaterThan(0);
  for (const command of commands) {
    expect(existsSync(command.boundedLogRef), command.boundedLogRef).toBe(true);
    expect(createHash('sha256').update(readFileSync(command.boundedLogRef)).digest('hex'), command.boundedLogRef).toBe(command.logDigest);
  }
});

it('keeps negative live outcomes explicit after completed measurement', () => {
  const live = bundle.phases.find(phase => phase.id === 'v6.auxiliary-model-live-local-2026-11-30');
  expect(live?.status).toBe('FAIL');
  expect(live?.requiredCases.find(item => item.id === 'live-quality-adoption-decision')?.status).toBe('FAIL');
  expect(live?.requiredCases.find(item => item.id === 'gemma3-1b-pilot-failure-disclosure')?.status).toBe('NOT_RUN');
  expect(bundle.phases.find(phase => phase.id === 'v6.auxiliary-model')?.status).toBe('PASS');
  const phi = bundle.phases.find(phase => phase.id === 'v6.auxiliary-model-live-local-phi4-2026-11-30');
  expect(phi?.status).toBe('PASS');
  expect(phi?.requiredCases.find(item => item.id === 'live-quality-adoption-decision')?.status).toBe('EXPECTED_NEGATIVE');
});
