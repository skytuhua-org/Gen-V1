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
