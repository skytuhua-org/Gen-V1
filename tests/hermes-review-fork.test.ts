import { afterEach, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import type { RuntimeAdapter, StartRun } from '../packages/contracts/index.ts';
import { createHermesTaskPool } from '../packages/runtime-hermes/task-pool.ts';
import type { HermesEngine } from '../packages/runtime-hermes/index.ts';
import { hermesSourceCutDigest } from '../packages/runtime-hermes/source-cut.ts';

afterEach(() => { vi.useRealTimers(); });

function bareEngine(start: () => Promise<void>): HermesEngine {
  return {
    configure: vi.fn(),
    models: vi.fn(),
    invalidateModels: vi.fn(async () => {}),
    start: vi.fn(start),
    followUp: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    compact: vi.fn(async () => {}),
    history: vi.fn(),
    dispose: vi.fn(async () => {}),
    sourceRequest: vi.fn(),
    cancelBackground: vi.fn(async () => {}),
    sourceTool: vi.fn(),
    refreshIntegrations: vi.fn(async () => {}),
    sourceBusy: false,
    reviewBusy: false,
  } as unknown as HermesEngine;
}

it('starts the review-fork lifetime only after the first start completes', async () => {
  vi.useFakeTimers();
  const messages = [{ role: 'user', content: 'immutable source' }];
  const digest = hermesSourceCutDigest(messages);
  const sessionPath = join(process.cwd(), 'unused', 'hermes', 'sessions', 'session.json');
  let finishStart!: () => void;
  const startGate = new Promise<void>(resolve => { finishStart = resolve; });
  const canonical = bareEngine(async () => {});
  const forkEngine = bareEngine(() => startGate);
  let created = 0;
  const create = vi.fn(() => ++created === 1 ? canonical : forkEngine);
  const pool = createHermesTaskPool({ dataDir: 'unused', nativeCatalog: { dispose: vi.fn(async () => {}) } as unknown as RuntimeAdapter }, {}, create as never);
  try {
    const fork = pool.fork({ sourceCutDigest: digest, sourceCut: { sessionPath, messages }, toolList: [], auxiliaryBudget: { maxCalls: 2, maxTokens: 1000 }, parentThreadId: 'thread-parent' });
    vi.advanceTimersByTime(60_000);
    expect(forkEngine.dispose).not.toHaveBeenCalled();

    const input: StartRun = { threadId: fork.forkId, runId: 'run', epoch: 1, inputId: 'input', modelId: 'openai/model', sessionPath, prompt: 'review', resources: [] };
    const started = fork.runtime.start(input);
    vi.advanceTimersByTime(60_000);
    expect(forkEngine.dispose).not.toHaveBeenCalled();
    finishStart();
    await started;
    expect(forkEngine.dispose).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(59_999);
    expect(forkEngine.dispose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(forkEngine.dispose).toHaveBeenCalledOnce();
    expect(fork.teardownConfirmed).toBe(true);
    await expect(fork.runtime.followUp({ ...input, inputId: 'next' })).rejects.toMatchObject({ code: 'REVIEW_FORK_DEADLINE' });
  } finally {
    finishStart?.();
    await pool.dispose().catch(() => {});
  }
});

it('manual dispose before the first start wins without leaving a lifetime timer', async () => {
  vi.useFakeTimers();
  const messages = [{ role: 'user', content: 'immutable source' }];
  const digest = hermesSourceCutDigest(messages);
  const sessionPath = join(process.cwd(), 'unused', 'hermes', 'sessions', 'session.json');
  let finishStart!: () => void;
  const startGate = new Promise<void>(resolve => { finishStart = resolve; });
  const canonical = bareEngine(async () => {});
  const forkEngine = bareEngine(() => startGate);
  let created = 0;
  const create = vi.fn(() => ++created === 1 ? canonical : forkEngine);
  const pool = createHermesTaskPool({ dataDir: 'unused', nativeCatalog: { dispose: vi.fn(async () => {}) } as unknown as RuntimeAdapter }, {}, create as never);
  try {
    const fork = pool.fork({ sourceCutDigest: digest, sourceCut: { sessionPath, messages }, toolList: [], auxiliaryBudget: { maxCalls: 2, maxTokens: 1000 }, parentThreadId: 'thread-parent' });
    const input: StartRun = { threadId: fork.forkId, runId: 'run', epoch: 1, inputId: 'input', modelId: 'openai/model', sessionPath, prompt: 'review', resources: [] };
    const started = fork.runtime.start(input);
    await fork.dispose();
    expect(forkEngine.dispose).toHaveBeenCalledOnce();
    finishStart();
    await started;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(forkEngine.dispose).toHaveBeenCalledOnce();
    expect(fork.teardownConfirmed).toBe(true);
  } finally {
    finishStart?.();
    await pool.dispose().catch(() => {});
  }
});
