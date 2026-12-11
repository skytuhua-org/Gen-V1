import {vi} from 'vitest';
import type {ModelInfo, RuntimeAdapter, RuntimeCallbacks, StartRun} from '../../packages/contracts/index.ts';

export function testRuntimeAdapter(overrides: Partial<RuntimeAdapter> = {}): RuntimeAdapter {
  return {configure: () => {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {}, ...overrides};
}

export function syntheticRuntime() {
  const { runtime, starts: runs, callbacks } = recordingRuntime({ modelName: 'Synthetic model', followUpsIntoStarts: true });
  return { runtime, runs, events: callbacks };
}

export function recordingRuntime(options: {modelName?: string; models?: ModelInfo[]; followUpsIntoStarts?: boolean} = {}) {
  const starts: StartRun[] = [], followUps: StartRun[] = [];
  const models = options.models ?? [{id: 'test/model', provider: 'test', name: options.modelName ?? 'Test'}];
  let callbacks!: RuntimeCallbacks;
  const runtime = testRuntimeAdapter({
    configure: value => { callbacks = value; },
    models: async () => models,
    start: async input => { starts.push(input); },
    followUp: async input => { (options.followUpsIntoStarts ? starts : followUps).push(input); },
  });
  return {runtime, starts, followUps, callbacks: () => callbacks};
}

export function mockedRecordingRuntime(options: {modelName?: string; models?: ModelInfo[]} = {}) {
  const base = recordingRuntime(options);
  const runtime: RuntimeAdapter = {
    configure: vi.fn(base.runtime.configure), models: vi.fn(base.runtime.models),
    start: vi.fn(base.runtime.start), followUp: vi.fn(base.runtime.followUp),
    cancel: vi.fn(base.runtime.cancel), compact: vi.fn(base.runtime.compact),
    history: vi.fn(base.runtime.history), dispose: vi.fn(base.runtime.dispose),
  };
  return {...base, runtime};
}
