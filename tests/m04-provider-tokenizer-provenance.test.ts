import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../packages/storage/store.ts';
import { Service } from '../packages/core/service.ts';
import { buildServer } from '../apps/server/server.ts';
import { createHermesEngine } from '../packages/runtime-hermes/index.ts';
import { createInferenceBudgetLedger, evaluateNextContextBudget, type VerifiedContextBudgetProof, type VerifiedContextBudgetRequest } from '../packages/runtime-hermes/context-budget.ts';
import { calculateNextContextBudget, createContextCompiler } from '../packages/core/context-compiler.ts';
import { normalizeAttemptUsage } from '../packages/runtime/token-usage-normalization.ts';
import { __setCapabilityFlagForTests, capabilityEnabled } from '../packages/core/capability-flags.ts';
import { runtimeUsageReport, usageCount } from '../apps/web/src/usage-presentation.ts';
import { EMPTY_USAGE, type RuntimeAdapter, type RuntimeCallbacks, type RuntimeEvent, type RuntimeUsage, type Thread } from '../packages/contracts/index.ts';
import type { ModelRequestObservationV1 } from '../packages/contracts/model-request.ts';
import type { NativeContextCompilation } from '../packages/runtime-hermes/context.ts';

const servers: Server[] = [];
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  __setCapabilityFlagForTests('context.compilerV1', undefined);
  __setCapabilityFlagForTests('models.requestMetricsV1', undefined);
});

async function localOpenAiScenarioEndpoint(responses: Array<Record<string, unknown>>) {
  let index = 0;
  const requests: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: [{ id: 'model.gguf' }] }));
      return;
    }
    if (request.method === 'POST' && request.url === '/v1/chat/completions') {
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        requests.push(JSON.parse(body));
        const payload = responses[Math.min(index++, responses.length - 1)]!;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(payload));
      });
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end('{}');
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, requests };
}

async function authHeaders(app: Awaited<ReturnType<typeof buildServer>>) {
  const boot = await app.inject({ url: '/api/bootstrap', headers: { host: '127.0.0.1:4317' } });
  return { host: '127.0.0.1:4317', cookie: String(boot.headers['set-cookie']).split(';')[0] };
}

describe('M04 Q08/Q10 provider and tokenizer measurement provenance', () => {
  it.skipIf(process.platform !== 'win32')('records exact real local-openai/Hermes provider fields into the HTTP read model and App presentation, preserves null vs zero across restart, and starts no compaction on a completed turn', async () => {
    expect(capabilityEnabled('context.compilerV1')).toBe(false);
    expect(capabilityEnabled('models.requestMetricsV1')).toBe(false);
    const { baseUrl, requests } = await localOpenAiScenarioEndpoint([
      { choices: [{ message: { content: 'Turn one with reported usage and unforwarded cached_tokens.' } }], usage: { prompt_tokens: 17, completion_tokens: 5, total_tokens: 22, prompt_tokens_details: { cached_tokens: 8 } } },
      { choices: [{ message: { content: 'Turn two with omitted provider usage.' } }] },
      { choices: [{ message: { content: 'Turn three with explicit zero provider usage.' } }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } },
    ]);
    const previousUrl = process.env.GEN_LOCAL_OPENAI_BASE_URL;
    process.env.GEN_LOCAL_OPENAI_BASE_URL = baseUrl;
    __setCapabilityFlagForTests('context.compilerV1', true);
    __setCapabilityFlagForTests('models.requestMetricsV1', true);

    const directory = mkdtempSync(join(tmpdir(), 'm04-q08-q10-provenance-'));
    const compactionEvents: RuntimeEvent[] = [];
    const makeRuntime = () => {
      const engine = createHermesEngine({ dataDir: directory, systemPrompt: 'Stable host-owned policy.', hostTools: [], skillPolicy: { enabled: false } });
      const wrapped: RuntimeAdapter = {
        configure(callbacks) {
          engine.configure({
            ...callbacks,
            onEvent(event) {
              if (event.type === 'compaction.start' || event.type === 'compaction.end') compactionEvents.push(event);
              callbacks.onEvent(event);
            },
          });
        },
        models: query => engine.models(query),
        invalidateModels: query => engine.invalidateModels?.(query) ?? Promise.resolve(),
        start: input => engine.start(input),
        followUp: input => engine.followUp(input),
        cancel: ctx => engine.cancel(ctx),
        compact: (ctx, path, modelId, accountId, checkpoint, expected) => engine.compact(ctx, path, modelId, accountId, checkpoint, expected),
        history: (path, account) => engine.history(path, account),
        dispose: () => engine.dispose(),
      };
      return wrapped;
    };

    let store = new Store(directory);
    let runtime = makeRuntime();
    let service = new Service(store, runtime);
    let app = await buildServer(service, { port: 4317, dev: true });
    cleanups.push(async () => {
      if (previousUrl === undefined) delete process.env.GEN_LOCAL_OPENAI_BASE_URL;
      else process.env.GEN_LOCAL_OPENAI_BASE_URL = previousUrl;
      await app.close();
      await service.dispose();
      store.close();
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });

    await service.recover();
    let headers = await authHeaders(app);
    const thread = (await service.command({ id: crypto.randomUUID(), type: 'thread.create', payload: {} })).result as Thread;

    const sendTurn = async (id: string, content: string) => {
      await service.command({ id, threadId: thread.id, type: 'message.send', payload: { content, modelId: 'local-openai/model.gguf' } });
      await vi.waitFor(() => expect(store.get<{ status: string }>('outbox', id)?.status).toBe('handled'), { timeout: 180000, interval: 250 });
      const snap = await app.inject({ url: `/api/threads/${thread.id}/snapshot`, headers });
      expect(snap.statusCode).toBe(200);
      return snap.json() as { threads: Thread[]; usage: Record<string, RuntimeUsage>; modelRequests: Record<string, ModelRequestObservationV1[]> };
    };

    // Turn 1: provider reports prompt/completion/total and wire cached_tokens; local-openai forwards input/output/context only and leaves cache fields null.
    const snap1 = await sendTurn('q08-q10-turn-1', 'PROVENANCE_TURN_1');
    const usage1 = snap1.usage[thread.id]!;
    const reqs1 = snap1.modelRequests[thread.id]!;
    expect(reqs1).toHaveLength(1);
    expect(reqs1[0]).toMatchObject({
      binding: { providerId: 'local-openai', modelId: 'local-openai/model.gguf', accountId: null },
      measurementSource: 'hermes-broker',
      usageConvention: 'provider-reported',
      outcome: 'completed',
      usage: { inputTokens: 17, outputTokens: 5, cacheReadTokens: null, cacheWriteTokens: null },
    });
    expect(usage1).toMatchObject({ inputTokens: 17, outputTokens: 5, contextTokens: 22, cacheReadTokens: null, cacheWriteTokens: null });
    expect(usage1.inferenceBudget?.budget).toMatchObject({
      measurement: 'BYTE_ONLY',
      tokenAdmission: 'UNAVAILABLE',
      normalizedInputTokens: null,
      reservedOutputTokens: null,
      requiredTokens: null,
      shouldConsiderCompaction: null,
    });
    expect(usage1.inferenceBudget?.budget.unknown).toEqual(expect.arrayContaining(['NORMALIZED_INPUT', 'OUTPUT_RESERVE', 'TOKENIZER']));
    const report1 = runtimeUsageReport(snap1.threads[0], usage1)!;
    expect(usageCount(report1.inputTokens)).toBe('17');
    expect(usageCount(report1.outputTokens)).toBe('5');
    expect(usageCount(report1.cacheReadTokens)).toBe('Not reported');
    expect(usageCount(report1.cacheWriteTokens)).toBe('Not reported');

    // Turn 2: provider omits usage completely -> token counts stay null (no fabricated zeros); local-openai reports cost=0 on the usage event while inferenceBudget records unreported token convention on the next turn.
    const snap2 = await sendTurn('q08-q10-turn-2', 'PROVENANCE_TURN_2');
    const reqs2 = snap2.modelRequests[thread.id]!;
    expect(reqs2).toHaveLength(2);
    expect(reqs2[1]).toMatchObject({
      outcome: 'completed',
      usage: { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, cost: 0 },
    });
    expect(snap2.usage[thread.id]!.inferenceBudget?.budget).toMatchObject({
      measurement: 'BYTE_ONLY',
      sourceContinuity: 'VERIFIED',
      previousRequest: { inputTokens: 17, outputTokens: 5, cacheReadTokens: null, cacheWriteTokens: null, usageConvention: 'provider-reported' },
    });

    // Turn 3: provider reports explicit zero counts -> known zero remains 0 while unforwarded cache remains null, and Turn 3's previousRequest reflects Turn 2's unreported tokens.
    const snap3 = await sendTurn('q08-q10-turn-3', 'PROVENANCE_TURN_3');
    const reqs3 = snap3.modelRequests[thread.id]!;
    expect(reqs3).toHaveLength(3);
    expect(snap3.usage[thread.id]!.inferenceBudget?.budget.previousRequest).toMatchObject({
      inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, usageConvention: 'unreported',
    });
    expect(reqs3[2]).toMatchObject({
      usageConvention: 'provider-reported',
      outcome: 'completed',
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null },
    });
    expect(usageCount(reqs3[2]!.usage!.inputTokens)).toBe('0');
    expect(usageCount(reqs3[2]!.usage!.outputTokens)).toBe('0');
    expect(usageCount(reqs3[2]!.usage!.cacheReadTokens)).toBe('Not reported');

    // Restart Store, Service, and HTTP server: null vs zero distinctions survive intact without manufacturing totals or triggering compaction.
    await app.close();
    await service.dispose();
    store.close();
    store = new Store(directory);
    runtime = makeRuntime();
    service = new Service(store, runtime);
    app = await buildServer(service, { port: 4317, dev: true });
    await service.recover();
    headers = await authHeaders(app);

    const afterRestart = await app.inject({ url: `/api/threads/${thread.id}/snapshot`, headers });
    expect(afterRestart.statusCode).toBe(200);
    const restarted = afterRestart.json() as { usage: Record<string, RuntimeUsage>; modelRequests: Record<string, ModelRequestObservationV1[]> };
    expect(restarted.modelRequests[thread.id]).toEqual(reqs3);
    expect(restarted.modelRequests[thread.id]![1]!.usage).toMatchObject({ inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null });
    expect(restarted.modelRequests[thread.id]![2]!.usage).toMatchObject({ inputTokens: 0, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null });
    expect(requests.length).toBeGreaterThanOrEqual(3);
    expect(compactionEvents).toEqual([]);
  }, 180000);

  it('keeps missing tokenizer/provider components null, counts cached input as context, and never compacts a completed turn alone', () => {
    // Missing tokenizer -> BYTE_ONLY with null tokens; explicit tokenizer -> TOKENIZER with exact counts.
    const sources = [{ sequence: 1, id: 'sys', revision: 1, category: 'SYSTEM' as const }, { sequence: 2, id: 'msg', revision: 1, category: 'USER' as const }];
    const textById: Record<string, string> = { sys: 'Policy', msg: 'Hello world' };
    const cut = {
      owner: { threadId: 't1', workspaceId: 'w1' },
      modelBinding: { modelId: 'local/model', accountId: null },
      contextGeneration: 1,
      instructionDigest: 'a'.repeat(64),
      toolRegistryDigest: 'b'.repeat(64),
      sources,
    };
    const byteOnly = createContextCompiler({ readSource: s => textById[s.id]! }).compile(cut);
    expect(byteOnly.budget).toEqual({ utf8Bytes: Buffer.byteLength('Policy') + Buffer.byteLength('Hello world'), tokens: null, measurement: 'BYTE_ONLY' });
    expect(byteOnly.segments.every(s => s.tokens === null && s.measurement === 'BYTE_ONLY')).toBe(true);

    const tokenized = createContextCompiler({ readSource: s => textById[s.id]!, tokenize: text => text.split(/\s+/).length }).compile(cut);
    expect(tokenized.budget).toEqual({ utf8Bytes: byteOnly.budget.utf8Bytes, tokens: 3, measurement: 'TOKENIZER' });

    // Cached input remains part of observed input (never subtracted); completed turn does not trigger compaction even above context window.
    expect(calculateNextContextBudget({
      observedInputTokens: 1200, cacheReadSubsetTokens: 1000, newUnreportedToolTokens: 300, reservedOutputTokens: 250, calibratedMarginTokens: 50,
      turnNeedsAnotherRequest: true, contextWindowTokens: 1700,
    })).toEqual({ requiredTokens: 1800, shouldConsiderCompaction: true });
    expect(calculateNextContextBudget({
      observedInputTokens: 1200, cacheReadSubsetTokens: 1000, newUnreportedToolTokens: 300, reservedOutputTokens: 250, calibratedMarginTokens: 50,
      turnNeedsAnotherRequest: false, contextWindowTokens: 1700,
    })).toEqual({ requiredTokens: 1800, shouldConsiderCompaction: false });

    // Negative: missing any required measured component keeps requiredTokens null; cached > observed throws.
    expect(calculateNextContextBudget({
      observedInputTokens: 1200, cacheReadSubsetTokens: 1000, newUnreportedToolTokens: null, reservedOutputTokens: 250,
      turnNeedsAnotherRequest: true, contextWindowTokens: 1700,
    })).toEqual({ requiredTokens: null, shouldConsiderCompaction: null });
    expect(calculateNextContextBudget({
      observedInputTokens: 1200, cacheReadSubsetTokens: 1000, newUnreportedToolTokens: 300, reservedOutputTokens: null,
      turnNeedsAnotherRequest: true, contextWindowTokens: 1700,
    })).toEqual({ requiredTokens: null, shouldConsiderCompaction: null });
    expect(() => calculateNextContextBudget({
      observedInputTokens: 100, cacheReadSubsetTokens: 101, newUnreportedToolTokens: 0, reservedOutputTokens: 50,
      turnNeedsAnotherRequest: true, contextWindowTokens: 1000,
    })).toThrow(RangeError);

    // Verified budget proof returns BYTE_ONLY/UNAVAILABLE whenever tokenizer/framing/reserve is missing, and NOT_NEEDED when request is null (completed turn).
    const digest = (ch: string) => ch.repeat(64);
    const scope = {
      owner: { threadId: 't1', runId: 'r1', epoch: 1 },
      binding: { providerId: 'fixture', modelId: 'fixture/model', accountId: null, configDigest: digest('a') },
      modelRevision: 'rev-1', generation: 1, instructionDigest: digest('b'), toolSchemaDigest: digest('c'), grantDigest: digest('d'),
      tokenizer: { name: 'tok', version: '1.0', qualificationDigest: digest('e'), usageFormat: 'openai-responses' as const },
    };
    const previous = { sequence: 1, requestId: 'req-1', attemptId: 'att-1', frameDigest: digest('1') };
    const req: VerifiedContextBudgetRequest = { scope, previous, sequence: 2, frameDigest: digest('2') };
    const proof: VerifiedContextBudgetProof = {
      scope, previous,
      receipt: {
        version: 1, taskKey: 't1', owner: scope.owner, binding: scope.binding,
        requestId: previous.requestId, attemptId: previous.attemptId, parentAttemptId: null,
        phase: 'foreground', attemptScope: 'physical_attempt', dispatch: 'dispatched', outcome: 'completed',
        source: 'provider_response', format: 'openai-responses',
        raw: { input: 1000, output: 100, cacheRead: 800, cacheWrite: null, reasoning: null, reportedCost: null },
        reportedCurrency: null, pricing: null, estimate: null, measurementRef: null,
      },
      projection: { sequence: 2, previousFrameDigest: previous.frameDigest, frameDigest: req.frameDigest, continuity: 'APPEND', coverage: 'COMPLETE_PROVIDER_INPUT', frameDeltaTokens: 200 },
      contextWindowTokens: 1500, outputReserveTokens: 200, calibrationMarginTokens: 100,
    };
    expect(evaluateNextContextBudget({ request: req, proof, promptBytes: 128 })).toMatchObject({ measurement: 'VERIFIED', tokenAdmission: 'WITHIN_LIMIT', requiredTokens: 1500, shouldConsiderCompaction: false });
    expect(evaluateNextContextBudget({ request: null, proof, promptBytes: 128 })).toMatchObject({ measurement: 'BYTE_ONLY', tokenAdmission: 'NOT_NEEDED', shouldConsiderCompaction: false });
    expect(evaluateNextContextBudget({ request: req, proof: { ...proof, outputReserveTokens: null }, promptBytes: 128 })).toMatchObject({ measurement: 'BYTE_ONLY', tokenAdmission: 'UNAVAILABLE', requiredTokens: null, shouldConsiderCompaction: null });
  });

  it('distinguishes measured cache attribution, known zero, and unknown null across restart and refuses to invent vendor cache-miss causes from local prefix fingerprints', async () => {
    __setCapabilityFlagForTests('models.requestMetricsV1', true);
    const directory = mkdtempSync(join(tmpdir(), 'm04-q10-restart-'));
    let callbacks!: RuntimeCallbacks;
    const makeRuntime = (): RuntimeAdapter => ({
      configure: next => { callbacks = next; },
      models: async () => [],
      start: async () => {},
      followUp: async () => {},
      cancel: async () => {},
      compact: async () => {},
      history: async () => [],
      dispose: async () => {},
    });

    let store = new Store(directory);
    let service = new Service(store, makeRuntime());
    let app = await buildServer(service, { port: 4317, dev: true });
    cleanups.push(async () => {
      await app.close();
      await service.dispose();
      store.close();
      rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    });

    await service.recover();
    const created = (await service.command({ id: crypto.randomUUID(), type: 'thread.create', payload: {} })).result as Thread;
    const ctx = { threadId: created.id, runId: 'q10-run', epoch: created.epoch + 1 };
    const thread: Thread = { ...created, title: 'Q10 provenance', status: 'working', modelId: 'anthropic/claude-fixture', epoch: ctx.epoch, runId: ctx.runId };
    store.internal('fixture.thread', thread.id, () => store.put('thread', thread.id, thread.id, thread));

    const obs = (sequence: number, cacheReadTokens: number | null, cacheWriteTokens: number | null): ModelRequestObservationV1 => ({
      version: 1,
      requestId: `q10-req-${sequence}`,
      owner: { ...ctx, sequence, inputIds: [], phase: 'foreground' },
      binding: { providerId: 'anthropic', modelId: 'anthropic/claude-fixture', accountId: null },
      timings: { queued: 1, acquired: 2, runtimeReady: 3, requestSent: 4, firstProviderDelta: 5, firstPublicDelta: 6, settled: 7, teardownConfirmed: 8 },
      usage: { inputTokens: 300, outputTokens: 50, cacheReadTokens, cacheWriteTokens, cost: null },
      usageConvention: 'provider-reported',
      measurementSource: 'hermes-broker',
      outcome: 'completed',
    });

    callbacks.onEvent({ ...ctx, type: 'model.observation', observation: obs(1, 120, 40) });
    callbacks.onEvent({ ...ctx, type: 'model.observation', observation: obs(2, 0, 0) });
    callbacks.onEvent({ ...ctx, type: 'model.observation', observation: obs(3, null, null) });
    callbacks.onEvent({ ...ctx, type: 'usage', usage: { ...EMPTY_USAGE, inputTokens: 300, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: null } });

    // Restart Store, Service, and HTTP server and verify read model + App presentation preserve 120, 0, and null.
    await app.close();
    await service.dispose();
    store.close();
    store = new Store(directory);
    service = new Service(store, makeRuntime());
    app = await buildServer(service, { port: 4317, dev: true });
    const headers = await authHeaders(app);

    const response = await app.inject({ url: `/api/threads/${thread.id}/snapshot`, headers });
    expect(response.statusCode).toBe(200);
    const snap = response.json() as { threads: Thread[]; usage: Record<string, RuntimeUsage>; modelRequests: Record<string, ModelRequestObservationV1[]> };
    expect(snap.modelRequests[thread.id]!.map(r => [r.usage?.cacheReadTokens, r.usage?.cacheWriteTokens])).toEqual([[120, 40], [0, 0], [null, null]]);

    const appReport = runtimeUsageReport(snap.threads[0], snap.usage[thread.id])!;
    expect(usageCount(appReport.cacheReadTokens)).toBe('0');
    expect(usageCount(appReport.cacheWriteTokens)).toBe('Not reported');

    // Normalization preserves known zero vs unknown null for Anthropic exclusive and OpenAI inclusive formats.
    const baseAttempt = {
      version: 1 as const, taskKey: thread.id, owner: ctx,
      binding: { providerId: 'anthropic', modelId: 'anthropic/claude-fixture', accountId: null, configDigest: 'a'.repeat(64) },
      requestId: 'q10-norm-1', attemptId: 'att-1', parentAttemptId: null,
      phase: 'foreground' as const, attemptScope: 'physical_attempt' as const, dispatch: 'dispatched' as const, outcome: 'completed' as const,
      source: 'provider_response' as const, format: 'anthropic-messages' as const,
      reportedCurrency: null, pricing: null, estimate: null, measurementRef: null,
    };
    const knownZero = normalizeAttemptUsage({ ...baseAttempt, raw: { input: 300, output: 50, cacheRead: 0, cacheWrite: 0, reasoning: 0, reportedCost: null } });
    expect(knownZero.normalized).toMatchObject({ logicalInput: 300, uncachedInput: 300, cacheReadInput: 0, cacheWriteInput: 0 });
    expect(knownZero.usageComplete).toBe(true);
    const unknownCache = normalizeAttemptUsage({ ...baseAttempt, raw: { input: 300, output: 50, cacheRead: null, cacheWrite: null, reasoning: null, reportedCost: null } });
    expect(unknownCache.normalized).toMatchObject({ logicalInput: null, uncachedInput: 300, cacheReadInput: null, cacheWriteInput: null });
    expect(unknownCache.usageComplete).toBe(false);

    // Local prefix fingerprint mismatch marks local source continuity unavailable without inventing any vendor cache-miss cause.
    const ctxComp = (digest: string, previousDigest: string | null, bytes: number): NativeContextCompilation => ({
      receipt: null, unavailableReason: null, previousDigest,
      projection: {
        source: 'ORIGINAL_ACP_MESSAGES', measurement: 'BYTE_ONLY', generation: 1, revisionDigest: digest.repeat(64),
        change: previousDigest ? 'APPEND' : 'RESET', sourceCount: 2, sourceBytes: bytes, reusedSources: 0, compiledSources: 2,
        inspectedSources: 2, newToolResults: 0, newToolResultBytes: 0, sources: [], omittedSources: 0,
      },
    });
    const ledger = createInferenceBudgetLedger('q10-owner');
    ledger.record({ sequence: 1, inputIds: ['i1'], phase: 'foreground', nativeContext: ctxComp('a', null, 100) }, 'req-1', { ...EMPTY_USAGE, inputTokens: 300, cacheReadTokens: 120 }, 'completed');
    const changedPrefix = ledger.preview({ sequence: 2, inputIds: ['i2'], phase: 'foreground', nativeContext: ctxComp('b', 'c'.repeat(64), 140) }, 160);
    expect(changedPrefix).toMatchObject({
      measurement: 'BYTE_ONLY',
      sourceContinuity: 'UNAVAILABLE',
      normalizedInputTokens: null,
      requiredTokens: null,
      previousRequest: { cacheReadTokens: 120, usageConvention: 'provider-reported' },
    });
    expect(changedPrefix.unknown).toContain('SOURCE_CONTINUITY');
    expect(JSON.stringify(changedPrefix)).not.toMatch(/cache.?miss|vendor/i);
  });
});
