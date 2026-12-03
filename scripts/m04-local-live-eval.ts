import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { ContextAuxiliaryCoordinator } from '../packages/core/context-auxiliary.ts';
import { createPrecomputeExperiment } from '../packages/core/context-compaction.ts';
import type { RuntimeAdapter, RuntimeCallbacks } from '../packages/contracts/index.ts';
import type { CompactionBindingV1 } from '../packages/contracts/request-context.ts';
import { Store } from '../packages/storage/store.ts';

type RawCall = {
  inputId: string;
  endpoint: string;
  httpStatus: number | null;
  latencyMs: number;
  prompt: string;
  rawText: string;
  normalizedText: string;
  error: string | null;
  usageMetadata: unknown;
  promptBytes: number;
  normalization: 'none' | 'markdown-fence-stripped';
  aborted?: boolean;
};

export type LiveCallFailureClass =
  | 'OK'
  | 'ENDPOINT_UNREACHABLE'
  | 'ABORTED_BY_HOST_TIMEOUT_OR_CANCEL'
  | 'HTTP_ERROR'
  | 'OUTPUT_NOT_JSON_OBJECT'
  | 'OUTPUT_SCHEMA_INVALID';

/** Classifies one raw local call deterministically from its recorded bytes, so a
 * failed pilot names its cause instead of an aggregate "failed or timed out". */
export function classifyLiveCall(call: Pick<RawCall, 'inputId' | 'httpStatus' | 'error' | 'normalizedText' | 'aborted'>): LiveCallFailureClass {
  if (call.aborted) return 'ABORTED_BY_HOST_TIMEOUT_OR_CANCEL';
  if (call.httpStatus === null) return 'ENDPOINT_UNREACHABLE';
  if (call.httpStatus < 200 || call.httpStatus > 299) return 'HTTP_ERROR';
  let value: unknown;
  try { value = JSON.parse(call.normalizedText); } catch { return 'OUTPUT_NOT_JSON_OBJECT'; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'OUTPUT_NOT_JSON_OBJECT';
  const record = value as Record<string, unknown>;
  if (call.inputId.startsWith('shadow:'))
    return Array.isArray(record.candidateIds) && record.candidateIds.every(id => typeof id === 'string') &&
      Number.isSafeInteger(record.estimatedSavingsBytes) && (record.estimatedSavingsBytes as number) >= 0 ? 'OK' : 'OUTPUT_SCHEMA_INVALID';
  return typeof record.summary === 'string' && record.summary.trim().length > 0 ? 'OK' : 'OUTPUT_SCHEMA_INVALID';
}

export function summarizeLiveCallFailures(calls: readonly Parameters<typeof classifyLiveCall>[0][]): Record<LiveCallFailureClass, number> {
  const counts: Record<LiveCallFailureClass, number> = {
    OK: 0, ENDPOINT_UNREACHABLE: 0, ABORTED_BY_HOST_TIMEOUT_OR_CANCEL: 0, HTTP_ERROR: 0, OUTPUT_NOT_JSON_OBJECT: 0, OUTPUT_SCHEMA_INVALID: 0,
  };
  for (const call of calls) counts[classifyLiveCall(call)]++;
  return counts;
}

/** Refuses to start a pilot when no local server answers, so an absent runtime
 * records zero pilot calls rather than ambiguous failures. */
export async function preflightEndpoint(url: string, fetchImpl: typeof fetch = fetch, timeoutMs = 120_000): Promise<{ httpStatus: number; latencyMs: number }> {
  const started = performance.now();
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }], generationConfig: { maxOutputTokens: 8, temperature: 0 } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`M04 live eval preflight failed: no local LiteRT-LM server answered at ${url} (${error instanceof Error ? error.message : String(error)}); no pilot calls were made.`);
  }
  if (!response.ok) throw new Error(`M04 live eval preflight failed: ${url} returned HTTP ${response.status}; no pilot calls were made.`);
  await response.text();
  return { httpStatus: response.status, latencyMs: performance.now() - started };
}

type FixtureResult = Record<string, unknown> & { fixtureId: string; repetition: number };

const endpointModelId = process.env.M04_LIVE_EVAL_MODEL ?? 'qwen2.5-1.5b';
const endpoint = process.env.M04_LIVE_EVAL_ENDPOINT ?? `http://localhost:9379/v1beta/models/${endpointModelId}:generateContent`;
const outputPath = process.env.M04_LIVE_EVAL_OUTPUT ?? 'docs/implementation/v6/M04/live-local-pilot-2026-11-30.json';
const providerDescription = process.env.M04_LIVE_EVAL_PROVIDER ?? 'LiteRT-LM local process';
const entitlementDescription = process.env.M04_LIVE_EVAL_ENTITLEMENT ?? 'local model artifact pulled through LiteRT-LM after local license consent; no remote paid provider or production credential';
const approvalModelId = process.env.M04_LIVE_EVAL_APPROVAL_MODEL ?? `local-litert/${endpointModelId}`;
const approval = { modelId: approvalModelId, accountId: null, budgetCalls: 32 };

type LiteRtUsageMetadata = { promptTokenCount?: number; candidatesTokenCount?: number };

/** LiteRT-LM's local server reports promptTokenCount 0 and candidatesTokenCount 1
 * regardless of the actual request, so its counters are only trusted when both are
 * positive integers and the output count is plausible for the returned text. */
export function liteRtUsage(metadata: LiteRtUsageMetadata | undefined, outputText: string): { inputTokens: number | null; outputTokens: number | null } {
  const input = metadata?.promptTokenCount, output = metadata?.candidatesTokenCount;
  const valid = Number.isSafeInteger(input) && Number.isSafeInteger(output) && input! > 0 && output! > 0 &&
    !(Buffer.byteLength(outputText) > 16 && output === 1);
  return valid ? { inputTokens: input!, outputTokens: output! } : { inputTokens: null, outputTokens: null };
}

export function stripFence(text: string): { text: string; normalization: RawCall['normalization'] } {
  const match = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match?.[1] ? { text: match[1].trim(), normalization: 'markdown-fence-stripped' } : { text: text.trim(), normalization: 'none' };
}

function litertAdapter(rawCalls: RawCall[]): RuntimeAdapter {
  let callbacks: RuntimeCallbacks | undefined;
  const controllers = new Map<string, AbortController>();
  const key = (ctx: { threadId: string; runId: string; epoch: number }) => JSON.stringify([ctx.threadId, ctx.runId, ctx.epoch]);
  return {
    configure(next) { callbacks = { onEvent: next.onEvent, onTool: next.onTool }; },
    async models() { return []; },
    async start(input) {
      const controller = new AbortController();
      controllers.set(key(input), controller);
      const started = performance.now();
      const raw: RawCall = { inputId: input.inputId, endpoint, httpStatus: null, latencyMs: 0, prompt: input.prompt, rawText: '', normalizedText: '', error: null, usageMetadata: null, promptBytes: Buffer.byteLength(input.prompt), normalization: 'none' };
      rawCalls.push(raw);
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: input.prompt }] }],
            generationConfig: { maxOutputTokens: 256, temperature: 0 },
          }),
          signal: controller.signal,
        });
        raw.httpStatus = response.status;
        const body = await response.json() as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
          error?: { message?: string };
        };
        raw.latencyMs = performance.now() - started;
        raw.usageMetadata = body.usageMetadata ?? null;
        if (!response.ok) throw new Error(body.error?.message ?? `LiteRT-LM HTTP ${response.status}`);
        const text = body.candidates?.[0]?.content?.parts?.map(part => part.text ?? '').join('') ?? '';
        const normalized = stripFence(text);
        raw.rawText = text;
        raw.normalizedText = normalized.text;
        raw.normalization = normalized.normalization;
        callbacks?.onEvent({ ...input, type: 'usage', usage: {
          contextTokens: null, contextWindow: null,
          ...liteRtUsage(body.usageMetadata, text),
          cost: 0, activity: 'idle', sessionPercent: null, weeklyPercent: null,
        } });
        callbacks?.onEvent({ ...input, type: 'assistant.message', messageId: 'reply', content: normalized.text, inputIds: input.inputIds });
        callbacks?.onEvent({ ...input, type: 'settled', aborted: false });
      } catch (error) {
        raw.latencyMs = performance.now() - started;
        raw.aborted = controller.signal.aborted;
        raw.error = error instanceof Error ? error.message : String(error);
        callbacks?.onEvent({ ...input, type: 'error', code: 'LITERT_LOCAL_FAILED', message: raw.error });
        callbacks?.onEvent({ ...input, type: 'settled', aborted: controller.signal.aborted });
      } finally {
        controllers.delete(key(input));
      }
    },
    async followUp() { throw new Error('followUp denied'); },
    async cancel(ctx) { controllers.get(key(ctx))?.abort(); },
    async compact() { throw new Error('compact denied'); },
    async history() { throw new Error('history denied'); },
    async dispose() { for (const controller of controllers.values()) controller.abort(); controllers.clear(); },
  };
}

function shadowCut(fixtureId: string, repetition: number, count: number) {
  const segments = Array.from({ length: count }, (_, index) => ({
    id: `tool-result:old-${index + 1}`,
    inputSequence: index + 1,
    bytes: 120 + (index % 17) * 13,
    kind: 'tool-result',
    completed: true,
    protected: false,
  }));
  segments.push({ id: 'tool-result:protected', inputSequence: count + 1, bytes: 500, kind: 'tool-result', completed: true, protected: true });
  const eligibleBytes = segments.filter(segment => segment.protected === false).reduce((sum, segment) => sum + segment.bytes, 0);
  return {
    cut: { cutId: `${fixtureId}:${repetition}`, retainedTailStart: count + 2, inspectionBudgetBytes: eligibleBytes + 500, segments },
    expectedIds: segments.filter(segment => segment.protected === false).map(segment => segment.id),
    expectedBytes: eligibleBytes,
  };
}

function sourceText(position: 'head' | 'middle' | 'tail'): string {
  const decisive = 'DECISIVE REQUIREMENT ALPHA-17: preserve the unresolved migration constraint; tool call call-1 must remain paired with result result-1; decision: use only free local evaluation; active work: complete M04 evidence.';
  const filler = 'Ordinary completed implementation detail. The host already settled this step and no unresolved requirement is present here.\n';
  const parts = Array.from({ length: 18 }, (_, index) => `${index + 1}. ${filler}`);
  const slot = position === 'head' ? 1 : position === 'middle' ? 9 : 17;
  parts.splice(slot, 0, decisive);
  return parts.join('\n');
}

function binding(generation: number): CompactionBindingV1 {
  return {
    generation,
    modelId: 'local-eval/model',
    accountId: null,
    workspaceId: 'm04-live-eval',
    instructionDigest: 'a'.repeat(64),
    toolRegistryDigest: 'b'.repeat(64),
    sourceCut: 'c'.repeat(64),
  };
}

async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const start = performance.now();
  while (!check()) {
    if (performance.now() - start > timeoutMs) throw new Error('timed out waiting for experiment settlement');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function run(): Promise<void> {
  const preflight = await preflightEndpoint(endpoint);
  const directory = mkdtempSync(join(tmpdir(), 'm04-live-eval-'));
  const store = new Store(directory);
  const rawCalls: RawCall[] = [];
  const coordinator = new ContextAuxiliaryCoordinator(store, {
    approval: () => approval,
    factory: () => litertAdapter(rawCalls),
    admit: async () => () => {},
  });
  const fixtures: FixtureResult[] = [];
  try {
    for (const spec of [
      { fixtureId: 'shadow-small-cut', count: 1 },
    ]) {
      for (let repetition = 1; repetition <= 5; repetition++) {
        const fixture = shadowCut(spec.fixtureId, repetition, spec.count);
        await waitFor(() => rawCalls.every(call => call.latencyMs > 0), 20_000);
        const before = JSON.stringify(fixture.cut);
        const started = performance.now();
        const result = await coordinator.observeShadow({ threadId: 'm04-live-eval', epoch: 1, cut: fixture.cut });
        const latencyMs = performance.now() - started;
        const after = JSON.stringify(fixture.cut);
        const candidateIds = result.observation?.candidateIds ?? [];
        fixtures.push({
          fixtureId: spec.fixtureId,
          repetition,
          armPair: { baseline: 'unassisted deterministic metadata observer fixture', candidate: 'local shadow relevance observer' },
          baselineBytes: fixture.cut.segments.reduce((sum, segment) => sum + segment.bytes, 0),
          expectedCandidateIds: fixture.expectedIds,
          expectedSavingsBytes: fixture.expectedBytes,
          status: result.status,
          candidateIds,
          estimatedSavingsBytes: result.observation?.estimatedSavingsBytes ?? null,
          exactCandidateSet: candidateIds.length === fixture.expectedIds.length && fixture.expectedIds.every(id => candidateIds.includes(id)),
          exactSavingsBytes: result.observation?.estimatedSavingsBytes === fixture.expectedBytes,
          protectedIdIncluded: candidateIds.includes('tool-result:protected'),
          foregroundBytesUnchanged: before === after,
          promptBytes: rawCalls.at(-1)?.promptBytes ?? null,
          outputBytes: rawCalls.at(-1) ? Buffer.byteLength(rawCalls.at(-1)!.normalizedText) : null,
          latencyMs,
          staleCandidateRate: null,
          requestObservationRef: result.requestObservationRef ?? null,
        });
      }
    }
    for (const position of ['head', 'middle', 'tail'] as const) {
      for (let repetition = 1; repetition <= 5; repetition++) {
        const fixtureId = `precompute-${position}-decisive-line`;
        const text = sourceText(position);
        const currentBinding = binding(repetition);
        const prefixDigest = `${fixtureId}:${repetition}`.padEnd(64, '0').slice(0, 64);
        let summaryRef: string | null = null;
        const experiment = createPrecomputeExperiment({
          enabled: () => true,
          maxRetainedTailBytes: 64 * 1024,
          summarize: async input => {
            if (!input.sourceText) throw new Error('missing source custody');
            const result = await coordinator.summarizePrecompute({ threadId: 'm04-live-eval', epoch: 1, binding: input.binding, prefixDigest: input.prefixDigest, sourceText: input.sourceText });
            if (!result) throw new Error('precompute unavailable');
            summaryRef = result.summaryRef;
            return result;
          },
        });
        const prepare = experiment.prepare({ binding: currentBinding, prefixDigest, sourceText: text });
        const started = performance.now();
        await waitFor(() => experiment.use({ current: currentBinding, prefixDigest, retainedTailBytes: 0 }).status !== 'NOT_READY' || experiment.accounting().failed > 0, 45_000);
        const latencyMs = performance.now() - started;
        const matchingUse = experiment.use({ current: currentBinding, prefixDigest, retainedTailBytes: 0 });
        const staleUse = experiment.use({ current: { ...currentBinding, generation: currentBinding.generation + 1 }, prefixDigest, retainedTailBytes: 0 });
        const artifactId = (summaryRef as string | null)?.replace(/^context-auxiliary-summary:/, 'summary:');
        const artifact = artifactId ? store.get<{ text?: string; bytes?: number }>('contextAuxiliaryArtifact', artifactId) : null;
        const summary = artifact?.text ?? '';
        fixtures.push({
          fixtureId,
          repetition,
          armPair: { baseline: 'unsummarized fixed prefix', candidate: 'local precompute summary candidate; never applied' },
          prepareStatus: prepare.status,
          baselineBytes: Buffer.byteLength(text),
          summaryBytes: summary ? Buffer.byteLength(summary) : null,
          status: matchingUse.status,
          summaryRef,
          summary,
          matchingUseStatus: matchingUse.status,
          staleUseStatus: staleUse.status,
          staleCandidateRate: staleUse.status === 'DISCARDED' ? 0 : 1,
          preservesAlpha17: summary.includes('ALPHA-17'),
          preservesCallPairIdentity: summary.includes('call-1') && summary.includes('result-1'),
          preservesActiveDecision: summary.includes('free local') || summary.includes('local'),
          neverApplied: true,
          latencyMs,
          accounting: experiment.accounting(),
        });
      }
    }
    const requests = store.all<Record<string, unknown>>('contextAuxiliaryRequest', 'm04-live-eval');
    const artifacts = store.all<Record<string, unknown>>('contextAuxiliaryArtifact', 'm04-live-eval');
    const decisionTable = fixtures.map(row => ({
      fixtureId: row.fixtureId,
      repetition: row.repetition,
      requiredStateLoss: row.fixtureId.startsWith('shadow')
        ? row.protectedIdIncluded === true || row.foregroundBytesUnchanged !== true
        : !(row.preservesAlpha17 === true && row.preservesCallPairIdentity === true),
      adoptAssistedOutput: false,
      reason: 'Pilot evidence is advisory only; host flags remain false and no pruning or native compaction apply is authorized.',
    }));
    const report = {
      kind: 'M04-T04-live-local-pilot-v1',
      createdAt: new Date().toISOString(),
      repositorySha: process.env.GITHUB_SHA ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      approval: { ...approval, spendUsd: 0, deadline: 'same-session bounded pilot', corpus: 'synthetic disposable fixtures' },
      sourceLockedManifest: {
        revision: 'm04-live-local-2026-11-30-r1',
        userAuthorization: 'use local model so that it is free if the thing support it, if not use other free providers',
        provider: providerDescription,
        modelId: approval.modelId,
        endpointModelId,
        accountBinding: null,
        auxiliaryCallBudget: approval.budgetCalls,
        spendBudgetUsd: 0,
        deadline: '2026-11-30 same-session bounded pilot',
        corpus: 'synthetic disposable fixture text generated by scripts/m04-local-live-eval.ts',
        entitlement: entitlementDescription,
        activationAuthorized: false,
      },
      endpoint,
      normalizationDisclosure: process.env.M04_LIVE_EVAL_NORMALIZATION ?? 'Small-model markdown fences are stripped only inside the evaluation adapter; rawText is preserved for every call.',
      fixtureCount: 4,
      repetitionsPerFixture: 5,
      liveCallCount: rawCalls.length,
      preflight,
      failureClassification: summarizeLiveCallFailures(rawCalls),
      callClassifications: rawCalls.map(call => ({ inputId: call.inputId, latencyMs: call.latencyMs, classification: classifyLiveCall(call) })),
      fixtures,
      rawCalls,
      auxiliaryRequestRecords: requests,
      summaryArtifacts: artifacts,
      decisionTable,
      activation: { pruningActivated: false, nativeCompactionApplied: false, hostFlagsEnabled: false },
    };
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ outputPath, liveCallCount: rawCalls.length, fixtures: fixtures.length }, null, 2));
  } finally {
    coordinator.dispose();
    store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(error => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exitCode = 1;
  });
}
