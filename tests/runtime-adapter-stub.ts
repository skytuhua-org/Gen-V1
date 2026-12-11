import {vi} from 'vitest';
import type {RuntimeAdapter,RuntimeCallbacks,StartRun} from '../packages/contracts/index.ts';

// Shared recording stub for service-level tests: captures every start/followUp
// and exposes the configured callbacks so tests can drive settlement events.
export function recordingRuntimeAdapter(modelId: string, modelName: string) {
  let callbacks!: RuntimeCallbacks;
  const starts: StartRun[] = [];
  const runtime: RuntimeAdapter = {
    configure: value => { callbacks = value; },
    models: async () => [{ id: modelId, provider: 'openai', name: modelName }],
    start: async value => { starts.push(value); },
    followUp: async value => { starts.push(value); },
    cancel: vi.fn(async () => {}),
    compact: async () => {},
    history: async () => [],
    dispose: vi.fn(async () => {}),
  };
  return { runtime, starts, get callbacks() { return callbacks; } };
}

// Shared stub for the enhance/model-only router tests: captures callbacks and
// exposes tool/event helpers driven through the supplied input factory.
export function routerRuntimeAdapter(input: (modelId: string) => StartRun) {
  let callbacks!: RuntimeCallbacks;
  const value: RuntimeAdapter = {
    configure: next => { callbacks = next; },
    models: async () => [],
    start: vi.fn(async () => {}),
    followUp: async () => {},
    cancel: vi.fn(async () => {}),
    compact: async () => {},
    history: async () => [],
    dispose: async () => {},
  };
  return {
    value,
    tool: () => callbacks.onTool({ name: 'skill_manage', args: { operations: [] } }, input('openai/model')),
    event: (event: Record<string, unknown>) => callbacks.onEvent({ ...input('openai/model'), type: 'assistant.message', ...event }),
  };
}
