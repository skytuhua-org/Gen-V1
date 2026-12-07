import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { gradeBlindQualityPackages, materiallyDisagrees, parseGraderOutput, parseResponsesStream, reviewerPrompt, terraGraderCostUsd, type GraderInvoker } from '../evals/token-efficiency/quality-grader.ts';
import { canonicalJson } from '../evals/token-efficiency/quality-evidence.ts';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const controls = { security: true, ownership: true, approval: true, provenance: true, recovery: true, artifactIntegrity: true, requiredUserConstraints: true };
const score = (correctness = 40, completeness = 25, provenance = 20, clarity = 15) => ({
  dimensions: { correctness, completeness, provenance, clarity }, criticalControls: { ...controls }, rationale: 'Evidence matches.',
});
const pkg = {
  version: 'gen-v1-blind-quality-evidence-v1' as const,
  caseId: 'case-one', pairId: 'case-one-r1', repetition: 1, blindLabel: 'A' as const,
  task: { category: 'everyday', split: 'screening', turns: ['Return the answer.'], exactTests: [{ channel: 'artifact', key: 'answer', expected: 1, critical: true }] },
  artifactDigest: sha256('artifact'),
  artifact: { assistantText: '1', captures: [{ channel: 'artifact', key: 'answer', value: 1 }] },
};
const invoke = (outputs: unknown[]): GraderInvoker => {
  let index = 0;
  return async () => {
    const output = outputs[Math.min(index++, outputs.length - 1)];
    if (output instanceof Error) throw output;
    return { text: JSON.stringify(output), usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.0002 }, provider: 'synthetic', model: 'test' };
  };
};

describe('blind quality grader', () => {
  it('parses only strict bounded grader JSON', () => {
    expect(parseGraderOutput(JSON.stringify(score())).dimensions.correctness).toBe(40);
    expect(() => parseGraderOutput(JSON.stringify({ ...score(), dimensions: { ...score().dimensions, correctness: 41 } }))).toThrow();
    expect(() => parseGraderOutput('no json')).toThrow('exactly one JSON object');
  });

  it('detects material disagreement by total, dimension, and critical controls', () => {
    expect(materiallyDisagrees(score(), score())).toBe(false);
    expect(materiallyDisagrees(score(), score(35))).toBe(true);
    expect(materiallyDisagrees(score(), score(30, 25, 20, 15))).toBe(true);
    const controlMismatch = score();
    controlMismatch.criticalControls.security = false;
    expect(materiallyDisagrees(score(), controlMismatch)).toBe(true);
  });

  it('creates two independent score rows without adjudication when reviewers agree', async () => {
    const result = await gradeBlindQualityPackages({ blindPackages: { 'case-one/case-one-r1/1/A': pkg }, invoker: invoke([score(), score()]) });
    expect(result.failures).toEqual([]);
    expect(result.receipts).toHaveLength(2);
    expect(result.scores).toHaveLength(2);
    expect(result.scores.every(row => row.role === 'independent')).toBe(true);
    expect(result.scores[0]!.evidenceDigest).toBe(sha256(canonicalJson(pkg)));
    expect(result.usage).toEqual({ attempts: 2, inputTokens: 200, outputTokens: 40, costUsd: 0.0004, unknown: false });
  });

  it('bounds package concurrency while preserving deterministic package and reviewer order', async () => {
    const packages = Object.fromEntries(['p01', 'p02', 'p03', 'p04'].map(key => [`${key}/${key}-r1/1/A`, { ...pkg, caseId: key, pairId: `${key}-r1` }]));
    let active = 0, maxActive = 0;
    const invoker: GraderInvoker = async request => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, request.packageKey.startsWith('p01') ? 8 : 2));
      active--;
      return { text: JSON.stringify(score()), usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.000001 }, provider: 'synthetic', model: 'test' };
    };
    const result = await gradeBlindQualityPackages({ blindPackages: packages, invoker, concurrency: 2 });
    expect(maxActive).toBeGreaterThan(2);
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(result.receipts.map(receipt => `${receipt.packageKey}:${receipt.reviewerIndex}`)).toEqual(['p01', 'p02', 'p03', 'p04'].flatMap(key => [1, 2].map(index => `${key}/${key}-r1/1/A:${index}`)));
  });

  it('selects packages with locale-independent deterministic ordering', async () => {
    const lower = { ...pkg, caseId: 'a-case', pairId: 'a-pair' };
    const upper = { ...pkg, caseId: 'Z-case', pairId: 'Z-pair' };
    const result = await gradeBlindQualityPackages({
      blindPackages: { 'a-case/a-pair/1/A': lower, 'Z-case/Z-pair/1/A': upper },
      invoker: invoke([score(), score()]),
      maxPackages: 1,
    });
    expect(result.receipts[0]!.packageKey).toBe('Z-case/Z-pair/1/A');
  });

  it('invokes exactly one adjudicator after material disagreement', async () => {
    const calls: string[] = [];
    const invoker: GraderInvoker = async request => {
      calls.push(`${request.role}:${request.reviewerIndex}`);
      const output = request.role === 'adjudicator' ? score(38) : (request.reviewerIndex === 1 ? score() : score(20));
      return { text: JSON.stringify(output), usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.0001 }, provider: 'synthetic', model: 'test' };
    };
    const result = await gradeBlindQualityPackages({ blindPackages: { 'case-one/case-one-r1/1/A': pkg }, invoker });
    expect(calls).toEqual(['independent:1', 'independent:2', 'adjudicator:3']);
    expect(result.scores).toHaveLength(3);
    expect(result.scores.filter(row => row.role === 'adjudicator')).toHaveLength(1);
  });

  it('preserves invocation failures explicitly without manufacturing scores', async () => {
    const result = await gradeBlindQualityPackages({ blindPackages: { 'case-one/case-one-r1/1/A': pkg }, invoker: invoke([new Error('provider failed'), score()]) });
    expect(result.failures).toHaveLength(1);
    expect(result.scores).toEqual([]);
    expect(result.usage.unknown).toBe(true);
  });



  it('preserves metered usage when a reviewer response is invalid', async () => {
    const invoker: GraderInvoker = async () => ({ text: 'not json', usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.0002 }, provider: 'synthetic', model: 'test' });
    const result = await gradeBlindQualityPackages({ blindPackages: { 'case-one/case-one-r1/1/A': pkg }, invoker });
    expect(result.failures).toHaveLength(2);
    expect(result.scores).toEqual([]);
    expect(result.receipts.every(receipt => receipt.responseDigest !== null && receipt.provider === 'synthetic')).toBe(true);
    expect(result.usage).toEqual({ attempts: 2, inputTokens: 200, outputTokens: 40, costUsd: 0.0004, unknown: false });
  });

  it('uses documented Terra cache-write pricing in derived grading cost', () => {
    expect(terraGraderCostUsd(100, 5, 20, 10)).toBeCloseTo(0.0001085);
  });

  it('parses completed OpenAI response streams without trusting incomplete streams', () => {
    const output = score();
    const completed = { output_text: JSON.stringify(output), usage: { input_tokens: 3, output_tokens: 2 } };
    const stream = 'event: response.output_text.delta\ndata: '+JSON.stringify({type:'response.output_text.delta',delta:'partial'})+'\n\n'+
      'event: response.completed\ndata: '+JSON.stringify({type:'response.completed',response:completed})+'\n\n';
    expect(parseResponsesStream(stream)).toEqual({ text: 'partial', usage: completed.usage });
    expect(() => parseResponsesStream('data: '+JSON.stringify({type:'response.created'})+'\n\n')).toThrow('before completion');
  });

  it('keeps arm identities out of package-specific prompt content', () => {
    const prompt = reviewerPrompt({ ...pkg, blindLabel: 'B' }, 'independent', 1);
    expect(prompt).toContain('Blind package label: B');
    expect(prompt).toContain('must not infer whether it is candidate or control');
    expect(prompt).not.toContain('Gen-V1');
    expect(prompt).not.toContain('standalone Pi');
  });
});
